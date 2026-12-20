import assert from "node:assert/strict";
import test from "node:test";
import { createBroker } from "../src/broker.js";

test("broker relays only an encrypted envelope and clears it after completion", async () => {
  const token = "test-token";
  const port = 43291;
  const broker = createBroker({ token, port, sourceBrowser: "brave", targetBrowser: "chrome", timeoutMs: 5_000 });
  await broker.listen();
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const status = await fetch(`http://127.0.0.1:${port}/v2/status`, { headers }).then((response) => response.json());
  assert.equal(status.sourceNeeded, true);
  assert.equal(status.sourceBrowser, "brave");
  assert.equal(status.targetBrowser, "chrome");

  const envelope = { version: 2, algorithm: "AES-GCM", iv: Buffer.alloc(12).toString("base64"), ciphertext: Buffer.alloc(32).toString("base64") };
  const sourceResponse = await fetch(`http://127.0.0.1:${port}/v2/source`, {
    method: "POST",
    headers,
    body: JSON.stringify({ runId: status.runId, envelope }),
  });
  assert.equal(sourceResponse.status, 202);

  const payload = await fetch(`http://127.0.0.1:${port}/v2/payload`, { headers }).then((response) => response.json());
  assert.deepEqual(payload.envelope, envelope);
  assert.equal(Object.hasOwn(payload, "cookies"), false);

  await fetch(`http://127.0.0.1:${port}/v2/complete`, {
    method: "POST",
    headers,
    body: JSON.stringify({ runId: status.runId, imported: 1, failed: 0, skipped: 0 }),
  });
  assert.deepEqual(await broker.completion, {
    imported: 1,
    failed: 0,
    skipped: 0,
    historyImported: 0,
    historyFailed: 0,
    historySkipped: 0,
    planned: 0, historyPlanned: 0, unsupported: 0, verified: 0, dryRun: false, blocked: false, reasons: {},
  });
});

test("broker rejects requests without its install token", async () => {
  const port = 43292;
  const broker = createBroker({ token: "correct", port, timeoutMs: 5_000 });
  await broker.listen();
  const response = await fetch(`http://127.0.0.1:${port}/v2/status`, {
    headers: { Authorization: "Bearer wrong" },
  });
  assert.equal(response.status, 401);
  broker.close();
});

test("timeout identifies the selected endpoint that did not connect", async () => {
  const token = "presence-token";
  const port = 43293;
  const broker = createBroker({ token, port, sourceBrowser: "brave", targetBrowser: "codex", timeoutMs: 100 });
  const completion = assert.rejects(broker.completion, /Brave did not connect.*Open it.*reload Browser Cookie Bridge/);
  await broker.listen();
  await fetch(`http://127.0.0.1:${port}/v2/status`, {
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Sync-Browser": "codex",
      "X-Sync-Role": "target",
    },
  });
  await completion;
});

test("extension failures return an actionable endpoint-specific error", async () => {
  const token = "failure-token";
  const port = 43294;
  const broker = createBroker({ token, port, sourceBrowser: "brave", targetBrowser: "comet", timeoutMs: 5_000 });
  const completion = assert.rejects(broker.completion, /Comet could not finish the import.*allow site access/);
  await broker.listen();
  const status = await fetch(`http://127.0.0.1:${port}/v2/status`, { headers: { Authorization: `Bearer ${token}` } }).then((response) => response.json());
  const response = await fetch(`http://127.0.0.1:${port}/v2/failure`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ runId: status.runId, endpoint: "target", message: "Permission denied\nfor cookies" }),
  });
  assert.equal(response.status, 202);
  await completion;
});

test("legacy extensions receive no request to export plaintext", async (t) => {
  const broker = createBroker({ token: "migration", port: 0, timeoutMs: 5000 });
  t.after(() => broker.close());
  const port = await broker.listen();
  const response = await fetch(`http://127.0.0.1:${port}/v1/status`, { headers: { Authorization: "Bearer migration" } });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.sourceNeeded, undefined);
  assert.match(body.error, /encrypted protocol v2/);
});

test("cancel settles an active transfer without waiting for its timeout", async () => {
  const broker = createBroker({ token: "cancel", port: 0, timeoutMs: 5000 });
  await broker.listen();
  const completion = assert.rejects(broker.completion, /^Error: Transfer cancelled\.$/);
  broker.cancel();
  await completion;
});

test("a delayed failure from a previous run does not cancel the current transfer", async (t) => {
  const broker = createBroker({ token: "retry", port: 0, timeoutMs: 5000 });
  t.after(() => broker.close());
  const port = await broker.listen();
  const headers = { Authorization: "Bearer retry", "Content-Type": "application/json" };
  const status = await fetch(`http://127.0.0.1:${port}/v2/status`, { headers }).then((response) => response.json());
  const stale = await fetch(`http://127.0.0.1:${port}/v2/failure`, {
    method: "POST", headers, body: JSON.stringify({ endpoint: "target", runId: "previous-run" }),
  });
  assert.equal(stale.status, 400);
  const current = await fetch(`http://127.0.0.1:${port}/v2/status`, { headers }).then((response) => response.json());
  assert.equal(current.runId, status.runId);
  assert.equal(current.sourceNeeded, true);
  const completion = assert.rejects(broker.completion, /Transfer cancelled/);
  broker.cancel();
  await completion;
});
