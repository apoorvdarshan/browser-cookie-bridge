import assert from "node:assert/strict";
import test from "node:test";
import { parseTransferOptions } from "../src/transfer-options.js";
import { nativeTransferImports, requireSecureRoute, transferSummary } from "../src/cli.js";

test("scope parsing preserves separate store mapping and canonical hostname allowlist", () => {
  assert.deepEqual(parseTransferOptions(["--dry-run", "--domains", "Example.Test,app.example.test,example.test", "--source-store", "0", "--target-store", "1"]), {
    onlyDomains: ["example.test", "app.example.test"], sourceStoreId: "0", targetStoreId: "1", dryRun: true,
  });
  for (const value of ["", "example.test,", "https://example.test", "*.example.test", "example.test:443", "user@example.test"]) {
    assert.throws(() => parseTransferOptions(["--domains", value]));
  }
  assert.throws(() => parseTransferOptions(["--domains"]));
  assert.throws(() => parseTransferOptions(["--target-store", "bad\nstore"]));
  assert.throws(() => parseTransferOptions(["--domans", "example.test"]), /Unknown sync option/);
  assert.throws(() => parseTransferOptions(["--target", "kimi"]), /Unknown sync option/);
});

test("secure routes reject unimplemented or legacy integrations before data access", () => {
  assert.equal(requireSecureRoute("brave", "chrome").status, "supported");
  for (const destination of ["kimi", "codex", "cursor", "grok-bot", "browserless", "safari", "firefox"]) {
    assert.throws(() => requireSecureRoute("brave", destination), /Protected transfer is unavailable/);
  }
});

test("preview and unsupported summaries never claim a completed import", () => {
  assert.match(transferSummary({ dryRun: true, planned: 2, historyPlanned: 0 }), /Preview complete: 2 cookies.*no writes/);
  assert.match(transferSummary({ blocked: true, unsupported: 1 }), /blocked before writing.*No cookie or history writes/);
});

test("remembered Codex site-data choice cannot block or expand a native-browser preview", () => {
  const remembered = { cookies: true, history: false, siteStorage: true, passwords: false };
  assert.deepEqual(nativeTransferImports(remembered), { cookies: true, history: false });
  assert.equal(remembered.siteStorage, true);
});
