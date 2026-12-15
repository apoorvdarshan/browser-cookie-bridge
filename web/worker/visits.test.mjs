import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

// The footer visitor count in ../script.js, run against fake browser globals; fetch is
// always mocked, so these tests never reach the live counter.
const source = await readFile(new URL("../script.js", import.meta.url), "utf8");
const VISITS_URL = "https://visits.apoorvdarshan.com/v1/browser-cookie-bridge";

function openPage({
  href = "https://cookiebridge.apoorvdarshan.com/",
  stored,
  storageBlocked = false,
  reply = { site: "browser-cookie-bridge", visits: 1234 },
  status = 200,
} = {}) {
  const requests = [];
  const store = new Map(stored ? [["visit-day", stored]] : []);
  const count = { textContent: "", classes: [], classList: { add: (name) => count.classes.push(name) } };
  const { protocol, hostname } = new URL(href);
  const page = {
    location: { protocol, hostname },
    document: {
      querySelector: () => null,
      querySelectorAll: (selector) => (selector === "[data-visits]" ? [count] : []),
      addEventListener() {},
    },
    scrollY: 0,
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    fetch: async (url, options) => {
      requests.push({ url, method: options.method });
      if (reply instanceof Error) throw reply;
      return { ok: status >= 200 && status < 300, json: async () => reply };
    },
    Date: class extends Date {
      constructor(...args) {
        super(...(args.length > 0 ? args : ["2026-12-15T09:30:00Z"]));
      }
    },
  };
  Object.defineProperty(page, "localStorage", {
    get() {
      if (storageBlocked) throw new Error("SecurityError: storage is disabled");
      return { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
    },
  });
  page.window = page;

  vm.runInNewContext(source, page);
  return { requests, store, count, settled: new Promise((resolve) => setImmediate(resolve)) };
}

test("the first visit of the day is counted and shows the total", async () => {
  const page = openPage({ stored: "2026-12-14" });
  await page.settled;

  assert.deepEqual(page.requests, [{ url: VISITS_URL, method: "POST" }]);
  assert.equal(page.store.get("visit-day"), "2026-12-15");
  assert.equal(page.count.textContent, "1,234 visitors");
  assert.deepEqual(page.count.classes, ["is-visible"]);
});

test("later visits that day, or with storage blocked, only read the count", async () => {
  const again = openPage({ stored: "2026-12-15", reply: { site: "browser-cookie-bridge", visits: 1 } });
  const blocked = openPage({ storageBlocked: true });
  await Promise.all([again.settled, blocked.settled]);

  assert.deepEqual(again.requests, [{ url: VISITS_URL, method: "GET" }]);
  assert.equal(again.count.textContent, "1 visitor");
  assert.deepEqual(blocked.requests, [{ url: VISITS_URL, method: "GET" }]);
  assert.equal(blocked.count.textContent, "1,234 visitors");
});

test("failed requests and local previews leave the footer empty", async () => {
  const pages = [
    openPage({ status: 404, reply: { error: "unknown site" } }),
    openPage({ reply: new Error("offline") }),
    openPage({ reply: { site: "browser-cookie-bridge", visits: 0 } }),
    openPage({ reply: { site: "browser-cookie-bridge", visits: "12" } }),
    openPage({ href: "http://localhost:3000/" }),
  ];
  await Promise.all(pages.map((page) => page.settled));

  for (const page of pages) {
    assert.equal(page.count.textContent, "");
    assert.deepEqual(page.count.classes, []);
    assert.equal(page.store.has("visit-day"), false);
  }
  assert.deepEqual(pages.at(-1).requests, []);
});