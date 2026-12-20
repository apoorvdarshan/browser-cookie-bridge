import assert from "node:assert/strict";
import test from "node:test";
import { listCapabilities, transferCapabilities } from "../src/capabilities.js";
import { SOURCE_BROWSERS, TARGET_BROWSERS } from "../src/paths.js";

test("every configured endpoint has a declared integration", () => {
  const endpoints = new Map(listCapabilities().map((endpoint) => [endpoint.id, endpoint]));
  for (const id of [...SOURCE_BROWSERS, ...TARGET_BROWSERS]) {
    assert.ok(endpoints.has(id), `Missing capability record for ${id}`);
  }
});

test("distinct supported Chromium channels use native extension storage", () => {
  for (const source of SOURCE_BROWSERS) {
    for (const target of SOURCE_BROWSERS) {
      const result = transferCapabilities(source, target);
      assert.equal(result.status, source === target ? "blocked" : "supported");
      if (source === target) {
        assert.equal(result.blockReason, "same-endpoint");
      } else {
        assert.equal(result.mode, "browser-extension");
        assert.equal(result.nativeApi, true);
        assert.equal(result.secureTransport, true);
        assert.equal(result.blockReason, null);
        assert.equal(result.atRestEncryption, "browser-managed-unverified");
      }
    }
  }
});

test("legacy and cloud paths cannot satisfy secure-only requirements", () => {
  const reasons = {
    codex: "native-import-required",
    cursor: "native-import-required",
    "grok-bot": "separate-key-required",
    browserless: "cloud-storage-unverified",
  };
  for (const [target, reason] of Object.entries(reasons)) {
    const result = transferCapabilities("chrome", target);
    assert.equal(result.status, "blocked");
    assert.equal(result.secureTransport, false);
    assert.equal(result.blockReason, reason);
  }
});

test("potential browser APIs are distinguished from an installed integration", () => {
  const endpoints = new Map(listCapabilities().map((endpoint) => [endpoint.id, endpoint]));
  assert.equal(endpoints.get("kimi").integration, "none");
  assert.equal(endpoints.get("kimi").status, "native-import-required");
  assert.equal(endpoints.get("firefox").nativeApiAvailable, true);
  assert.equal(endpoints.get("firefox").integration, "none");
  assert.equal(endpoints.get("safari").nativeApiAvailable, null);
  for (const id of ["kimi", "firefox", "safari"]) {
    assert.equal(transferCapabilities("chrome", id).status, "blocked");
    assert.equal(transferCapabilities(id, "chrome").status, "blocked");
  }
});

test("unknown or invalid endpoints are rejected without echoing input", () => {
  for (const unknown of ["__proto__", "constructor", "toString", "synthetic-private-value", null, {}, 12]) {
    const source = transferCapabilities(unknown, "chrome");
    const target = transferCapabilities("chrome", unknown);
    assert.equal(source.blockReason, "unknown-source");
    assert.equal(target.blockReason, "unknown-target");
    assert.equal(source.source, null);
    assert.equal(target.target, null);
    assert.doesNotMatch(JSON.stringify([source, target]), /synthetic-private-value/);
  }
});

test("capability results cannot mutate the registry", () => {
  const endpoints = listCapabilities();
  endpoints[0].id = "changed";
  endpoints.push({ id: "injected" });
  const firstResult = transferCapabilities("chrome", "brave");
  firstResult.status = "blocked";
  assert.equal(listCapabilities().some((endpoint) => endpoint.id === "changed" || endpoint.id === "injected"), false);
  assert.equal(transferCapabilities("chrome", "brave").status, "supported");
});
