import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { createBroker } from "../src/broker.js";
import { transferSummary } from "../src/cli.js";

const key = Buffer.alloc(32, 17).toString("base64");
const token = "synthetic-local-test-token";
const fixture = {
  name: "fixture-session", value: "synthetic-cookie-value-never-on-the-wire", domain: "example.test",
  hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true, storeId: "source-store",
};

function worker({ browser, port, cookies = [], history = [], resultOverride = {}, workerKey = key, afterWrite = () => {}, getStores }) {
  const writes = [], queries = [], historyWrites = [], wire = [];
  const listener = { addListener() {} };
  const context = vm.createContext({
    crypto: webcrypto, TextEncoder, TextDecoder, Uint8Array, URL, atob, btoa,
    SYNC_CONFIG: undefined, SYNC_BROWSER: browser, SYNC_ROLE: "browser",
    fetch: async (...args) => {
      wire.push(JSON.stringify(args));
      return fetch(...args);
    },
    chrome: {
      runtime: { onInstalled: listener, onStartup: listener },
      alarms: { onAlarm: listener, create() {} },
      cookies: {
        getAllCookieStores: getStores ?? (async () => [{ id: "target-store" }, { id: "chosen-target" }]),
        async getAll(query) {
          queries.push(query);
          return cookies.filter((cookie) => (!query.domain || cookie.domain === query.domain || cookie.domain.endsWith(`.${query.domain}`))
            && (!query.storeId || cookie.storeId === query.storeId)
            && (query.partitionKey ? !!cookie.partitionKey : !cookie.partitionKey));
        },
        async set(details) {
          writes.push(details);
          await afterWrite();
          return {
            ...details, domain: details.domain || new URL(details.url).hostname,
            hostOnly: details.domain === undefined, session: details.expirationDate === undefined,
            storeId: details.storeId || "default-target", ...resultOverride,
          };
        },
      },
      history: { async search() { return history; }, async addUrl(item) { historyWrites.push(item); } },
    },
  });
  context.importScripts = (...names) => {
    for (const name of names) {
      if (name !== "config.js") vm.runInContext(fs.readFileSync(new URL(`../extension-template/${name}`, import.meta.url), "utf8"), context);
    }
  };
  vm.runInContext(fs.readFileSync(new URL("../extension-template/background.js", import.meta.url), "utf8"), context);
  context.SYNC_CONFIG = { token, port, channelKey: workerKey };
  return { run: () => context.runSync(), writes, queries, historyWrites, wire };
}

async function transfer(t, { cookies = [fixture], options = {}, sourceHistory = [], resultOverride, workerKey, getStores } = {}) {
  const events = [];
  const broker = createBroker({ token, port: 0, sourceBrowser: "brave", targetBrowser: "chrome",
    imports: { cookies: true, history: sourceHistory.length > 0 }, transferOptions: options, onEvent: (event) => events.push(event), timeoutMs: 5000 });
  t.after(() => broker.close());
  const port = await broker.listen();
  const source = worker({ browser: "brave", port, cookies, history: sourceHistory });
  const target = worker({ browser: "chrome", port, resultOverride, workerKey, getStores });
  await source.run();
  await target.run();
  const result = await broker.completion;
  return { result, source, target, events };
}

test("encrypted HTTP relay reaches native cookie API without payloads or keys in requests/events", async (t) => {
  const { result, source, target, events } = await transfer(t);
  assert.equal(result.imported, 1);
  assert.equal(result.verified, 1);
  assert.equal(target.writes[0].value, fixture.value);
  assert.equal(Object.hasOwn(target.writes[0], "storeId"), false);
  assert.equal(Object.hasOwn(target.writes[0], "domain"), false);
  const visible = JSON.stringify([...source.wire, ...target.wire, ...events, result]);
  assert.equal(visible.includes(fixture.value), false);
  assert.equal(visible.includes(key), false);
  assert.equal(visible.includes(fixture.name), false);
});

test("preview scopes source reads and performs zero native writes", async (t) => {
  const { result, source, target } = await transfer(t, {
    cookies: [fixture, { ...fixture, domain: "other.test" }],
    sourceHistory: [{ url: "https://example.test/page" }, { url: "https://other.test/page" }],
    options: { dryRun: true, onlyDomains: ["example.test"], sourceStoreId: "source-store", targetStoreId: "target-store" },
  });
  assert.equal(result.dryRun, true);
  assert.equal(result.planned, 1);
  assert.equal(result.historyPlanned, 1);
  assert.equal(target.writes.length, 0);
  assert.equal(target.historyWrites.length, 0);
  assert.ok(source.queries.every((query) => query.domain === "example.test" && query.storeId === "source-store"));
});

test("preview and import block unavailable destination stores before any cookie or history write", async (t) => {
  for (const dryRun of [true, false]) {
    for (const getStores of [async () => [{ id: "other" }], async () => { throw new Error("Permission denied"); }]) {
      const { result, target } = await transfer(t, {
        options: { dryRun, targetStoreId: "missing" }, getStores,
        sourceHistory: [{ url: "https://example.test/page" }],
      });
      assert.equal(result.dryRun, dryRun);
      assert.equal(result.blocked, true);
      assert.deepEqual(result.reasons, { target_store_unavailable: 1 });
      assert.match(transferSummary(result), /Destination cookie store unavailable/);
      assert.equal(target.writes.length, 0);
      assert.equal(target.historyWrites.length, 0);
    }
  }
});

test("partitioned and ordinary cookies retain distinct identities with explicit destination store", async (t) => {
  const partitionKey = { topLevelSite: "https://outer.test", hasCrossSiteAncestor: true };
  const { result, source, target } = await transfer(t, {
    cookies: [fixture, { ...fixture, partitionKey }], options: { targetStoreId: "chosen-target" },
  });
  assert.equal(result.imported, 2);
  assert.ok(source.queries.some((query) => Object.hasOwn(query, "partitionKey")));
  assert.ok(target.writes.every((details) => details.storeId === "chosen-target"));
  assert.deepEqual(JSON.parse(JSON.stringify(target.writes[1].partitionKey)), partitionKey);
});

test("unsupported attributes stop the whole batch before any write", async (t) => {
  const { result, target } = await transfer(t, { cookies: [fixture, { ...fixture, sameSite: "future-unknown" }] });
  assert.equal(result.blocked, true);
  assert.equal(result.unsupported, 1);
  assert.equal(result.reasons.invalid_same_site, 1);
  assert.equal(target.writes.length, 0);
});

test("native API attribute mismatch is reported as a failure, never a verified import", async (t) => {
  const { result } = await transfer(t, { resultOverride: { httpOnly: false } });
  assert.equal(result.imported, 0);
  assert.equal(result.verified, 0);
  assert.equal(result.failed, 1);
});

test("a mismatched configured destination key prevents all native writes", async (t) => {
  await assert.rejects(transfer(t, { workerKey: Buffer.alloc(32, 99).toString("base64") }), /could not finish the import/);
});

test("mid-batch cancellation prevents subsequent native mutations", async (t) => {
  const broker = createBroker({ token, port: 0, sourceBrowser: "brave", targetBrowser: "chrome", timeoutMs: 5000 });
  t.after(() => broker.close());
  const port = await broker.listen();
  const source = worker({ browser: "brave", port, cookies: [fixture, { ...fixture, name: "second-fixture" }] });
  const target = worker({ browser: "chrome", port, afterWrite: () => broker.cancel() });
  const completion = assert.rejects(broker.completion, /Transfer cancelled/);
  await source.run();
  await target.run();
  await completion;
  assert.equal(target.writes.length, 1);
});
