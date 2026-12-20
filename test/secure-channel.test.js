import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";

function channel() {
  const context = vm.createContext({ crypto: webcrypto, TextEncoder, TextDecoder, atob, btoa, Uint8Array });
  vm.runInContext(fs.readFileSync(new URL("../extension-template/secure-channel.js", import.meta.url), "utf8"), context);
  return context.BCBChannel;
}

const key = Buffer.alloc(32, 7).toString("base64");
const context = { runId: "synthetic-run", sourceBrowser: "brave", targetBrowser: "chrome" };
const payload = { cookies: [{ name: "fixture", value: "synthetic-value-✓", domain: "example.test" }], history: [] };

test("native WebCrypto encrypts the complete payload and preserves Unicode on receipt", async () => {
  const api = channel();
  const envelope = await api.seal(payload, key, context);
  assert.equal(envelope.version, 2);
  assert.equal(envelope.algorithm, "AES-GCM");
  assert.equal(Buffer.from(envelope.iv, "base64").length, 12);
  assert.equal(JSON.stringify(envelope).includes("synthetic-value"), false);
  assert.equal(JSON.stringify(envelope).includes("example.test"), false);
  assert.equal(JSON.stringify(envelope).includes(key), false);
  assert.deepEqual(JSON.parse(JSON.stringify(await api.open(envelope, key, context))), payload);
});

test("standard authenticated decryption requires the configured key and run context", async () => {
  const api = channel();
  const envelope = await api.seal(payload, key, context);
  await assert.rejects(api.open(envelope, Buffer.alloc(32, 8).toString("base64"), context), /could not be verified/);
  await assert.rejects(api.open(envelope, key, { ...context, runId: "another-run" }), /could not be verified/);
  await assert.rejects(api.open(envelope, key, { ...context, targetBrowser: "edge" }), /could not be verified/);
});

test("each transfer uses a fresh nonce; invalid configuration and legacy payloads fail closed", async () => {
  const api = channel();
  const first = await api.seal(payload, key, context);
  const second = await api.seal(payload, key, context);
  assert.notEqual(first.iv, second.iv);
  await assert.rejects(api.seal(payload, "", context), /setup/);
  await assert.rejects(api.open(payload, key, context), /could not be verified/);
  await assert.rejects(api.open({ ...first, version: 1 }, key, context), /could not be verified/);
});
