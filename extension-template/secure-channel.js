/* Shared by the installed extension workers. Uses the platform Web Crypto API. */
(() => {
  "use strict";
  const VERSION = 2;
  const MAX_BYTES = 32 * 1024 * 1024;
  const VERIFY_ERROR = "Encrypted transfer could not be verified. Run setup and reload both extensions.";
  const encoder = new TextEncoder();

  function encode(bytes) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 32768) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    }
    return btoa(binary);
  }

  function decode(value, maxLength) {
    if (typeof value !== "string" || value.length > maxLength || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
      throw new Error(VERIFY_ERROR);
    }
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    if (encode(bytes) !== value) throw new Error(VERIFY_ERROR);
    return bytes;
  }

  function additionalData(context) {
    const fields = [context?.runId, context?.sourceBrowser, context?.targetBrowser];
    if (!fields.every((value) => typeof value === "string" && value.length > 0 && value.length <= 128)) {
      throw new Error(VERIFY_ERROR);
    }
    return encoder.encode(JSON.stringify(["browser-cookie-bridge", VERSION, ...fields]));
  }

  async function importKey(encodedKey) {
    const bytes = decode(encodedKey, 44);
    if (bytes.length !== 32) throw new Error("Run setup and reload both extensions to configure encrypted transfer.");
    try {
      return await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    } finally {
      bytes.fill(0);
    }
  }

  async function seal(payload, encodedKey, context) {
    const key = await importKey(encodedKey);
    const bytes = encoder.encode(JSON.stringify(payload));
    if (bytes.length > MAX_BYTES) throw new Error("Transfer is too large. Select fewer domains.");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    try {
      const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: additionalData(context), tagLength: 128 }, key, bytes,
      );
      return { version: VERSION, algorithm: "AES-GCM", iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)) };
    } finally {
      bytes.fill(0);
    }
  }

  async function open(envelope, encodedKey, context) {
    try {
      if (envelope?.version !== VERSION || envelope.algorithm !== "AES-GCM") throw new Error(VERIFY_ERROR);
      const iv = decode(envelope.iv, 16);
      const ciphertext = decode(envelope.ciphertext, Math.ceil((MAX_BYTES + 16) / 3) * 4);
      if (iv.length !== 12 || ciphertext.length < 16 || ciphertext.length > MAX_BYTES + 16) throw new Error(VERIFY_ERROR);
      const key = await importKey(encodedKey);
      const plaintext = new Uint8Array(await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: additionalData(context), tagLength: 128 }, key, ciphertext,
      ));
      try {
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
      } finally {
        plaintext.fill(0);
      }
    } catch {
      // Platform exceptions may include input details. Only this fixed message leaves the worker.
      throw new Error(VERIFY_ERROR);
    }
  }

  globalThis.BCBChannel = Object.freeze({ VERSION, seal, open });
})();
