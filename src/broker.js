import crypto from "node:crypto";
import http from "node:http";
import { EXTENSION_ORIGIN } from "./paths.js";

const MAX_BODY_BYTES = 64 * 1024 * 1024;

export function createBroker({
  token,
  port,
  timeoutMs = 300_000,
  host = "127.0.0.1",
  imports = { cookies: true, history: false },
  sourceBrowser = "brave",
  targetBrowser = "codex",
  transferOptions = {},
  onEvent = () => {},
}) {
  const state = {
    runId: crypto.randomUUID(),
    payload: null,
    completed: false,
    result: null,
    sourceSeen: false,
    targetSeen: false,
  };

  let resolveCompletion;
  let rejectCompletion;
  const completion = new Promise((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });

  const server = http.createServer(async (request, response) => {
    try {
      setSecurityHeaders(response);

      if (request.method === "OPTIONS") {
        response.writeHead(204);
        response.end();
        return;
      }

      if (!authorized(request, token)) {
        sendJson(response, 401, { error: "unauthorized" });
        return;
      }

      const url = new URL(request.url, `http://${host}:${port}`);
      if (url.pathname.startsWith("/v1/")) {
        sendJson(response, 409, { error: "Reload both extensions after running setup; encrypted protocol v2 is required." });
        return;
      }
      if (request.method === "GET" && url.pathname === "/v2/status") {
        recordPresence(request, state, sourceBrowser, targetBrowser);
        sendJson(response, 200, {
          runId: state.runId,
          sourceNeeded: state.payload === null,
          targetNeeded: state.payload !== null && !state.completed,
          imports,
          sourceBrowser,
          targetBrowser,
          protocolVersion: 2,
          transferOptions,
        });
        return;
      }

      if (request.method === "POST" && url.pathname === "/v2/failure") {
        const body = await readJson(request);
        if (body.runId !== state.runId) throw new ClientError("failure reports must refer to the current transfer");
        const endpoint = body.endpoint === "source" ? "source" : body.endpoint === "target" ? "target" : null;
        if (!endpoint) throw new ClientError("endpoint must be source or target");
        const browser = endpoint === "source" ? sourceBrowser : targetBrowser;
        const action = endpoint === "source"
          ? `${browserName(browser)} could not read the selected data. Reload Browser Cookie Bridge on its Extensions page, allow Cookies/History access, and try again.`
          : `${browserName(browser)} could not finish the import. Reload Browser Cookie Bridge on its Extensions page, allow site access, and try again.`;
        const error = new Error(action);
        onEvent({ type: "failure", endpoint, browser, message: error.message });
        rejectCompletion(error);
        sendJson(response, 202, { accepted: true });
        return;
      }

      if (request.method === "POST" && url.pathname === "/v2/source") {
        const body = await readJson(request);
        if (body.runId !== state.runId || !validEnvelope(body.envelope)) {
          throw new ClientError("a current encrypted v2 envelope is required");
        }
        if (state.payload !== null || state.completed) throw new ClientError("the source payload has already been received");
        state.payload = { envelope: body.envelope };
        onEvent({ type: "source", encrypted: true });
        sendJson(response, 202, {
          accepted: true,
          runId: state.runId,
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/v2/payload") {
        if (state.payload === null) {
          sendJson(response, 204, null);
          return;
        }
        sendJson(response, 200, { runId: state.runId, ...state.payload });
        return;
      }

      if (request.method === "POST" && url.pathname === "/v2/complete") {
        const body = await readJson(request);
        if (body.runId !== state.runId || state.payload === null || state.completed) {
          throw new ClientError("completion requires the current encrypted transfer");
        }
        state.completed = true;
        state.result = {
          imported: positiveInteger(body.imported),
          failed: positiveInteger(body.failed),
          skipped: positiveInteger(body.skipped),
          historyImported: positiveInteger(body.historyImported),
          historyFailed: positiveInteger(body.historyFailed),
          historySkipped: positiveInteger(body.historySkipped),
          planned: positiveInteger(body.planned),
          historyPlanned: positiveInteger(body.historyPlanned),
          unsupported: positiveInteger(body.unsupported),
          verified: positiveInteger(body.verified),
          dryRun: transferOptions.dryRun === true,
          blocked: body.blocked === true,
          reasons: safeReasons(body.reasons),
        };
        state.payload = null;
        onEvent({ type: "complete", ...state.result });
        resolveCompletion(state.result);
        sendJson(response, 200, { ok: true });
        return;
      }

      sendJson(response, 404, { error: "not_found" });
    } catch (error) {
      const status = error instanceof ClientError ? 400 : 500;
      sendJson(response, status, { error: error.message });
    }
  });

  const timer = setTimeout(() => {
    const error = new Error(timeoutGuidance(state, sourceBrowser, targetBrowser));
    rejectCompletion(error);
    server.close();
  }, timeoutMs);
  timer.unref();

  completion.finally(() => {
    clearTimeout(timer);
    state.payload = null;
    server.close();
  }).catch(() => {});

  return {
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, resolve);
      });
      onEvent({ type: "listening", host, port, runId: state.runId });
      return server.address().port;
    },
    close() {
      clearTimeout(timer);
      state.payload = null;
      server.close();
    },
    cancel() {
      state.payload = null;
      rejectCompletion(new Error("Transfer cancelled."));
    },
    completion,
  };
}

function authorized(request, token) {
  const supplied = request.headers.authorization || "";
  const expected = `Bearer ${token}`;
  if (supplied.length !== expected.length) return false;
  const tokenMatches = crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
  const origin = request.headers.origin;
  return tokenMatches && (origin === undefined || origin === EXTENSION_ORIGIN);
}

function setSecurityHeaders(response) {
  response.setHeader("Access-Control-Allow-Origin", EXTENSION_ORIGIN);
  response.setHeader("Access-Control-Allow-Headers", "authorization, content-type, x-sync-browser, x-sync-role");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Security-Policy", "default-src 'none'");
  response.setHeader("X-Content-Type-Options", "nosniff");
}

function sendJson(response, status, value) {
  if (status === 204) {
    response.writeHead(status);
    response.end();
    return;
  }
  const body = JSON.stringify(value);
  response.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ClientError("request body is too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ClientError("invalid JSON");
  }
}

function positiveInteger(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

function recordPresence(request, state, sourceBrowser, targetBrowser) {
  const browser = request.headers["x-sync-browser"];
  const role = request.headers["x-sync-role"];
  if (browser === sourceBrowser && role === "browser") state.sourceSeen = true;
  const targetRole = targetBrowser === "codex" ? "target" : "browser";
  if (browser === targetBrowser && role === targetRole) state.targetSeen = true;
}

function timeoutGuidance(state, sourceBrowser, targetBrowser) {
  const source = browserName(sourceBrowser);
  const target = browserName(targetBrowser);
  if (!state.sourceSeen && !state.targetSeen) {
    return `Neither endpoint connected. Open ${source} and ${target}, then reload Browser Cookie Bridge on both Extensions pages.`;
  }
  if (!state.sourceSeen) {
    return `${source} did not connect. Open it, then reload Browser Cookie Bridge on its Extensions page.`;
  }
  if (!state.targetSeen) {
    return `${target} did not connect. Open it, then reload Browser Cookie Bridge on its Extensions page.`;
  }
  if (state.payload === null) {
    return `${source} connected but did not provide data. Reload its extension, allow Cookies/History access, and try again.`;
  }
  return `${target} connected but did not finish the import. Reload its extension, allow site access, and try again.`;
}

function browserName(browser) {
  return ({
    brave: "Brave",
    "brave-beta": "Brave Beta",
    chrome: "Chrome",
    edge: "Edge",
    arc: "Arc",
    vivaldi: "Vivaldi",
    opera: "Opera",
    comet: "Comet",
    codex: "ChatGPT Codex",
  })[browser] || browser;
}

function validEnvelope(envelope) {
  return envelope && typeof envelope === "object" && !Array.isArray(envelope)
    && Object.keys(envelope).length === 4
    && envelope.version === 2 && envelope.algorithm === "AES-GCM"
    && typeof envelope.iv === "string" && /^[A-Za-z0-9+/]{16}$/.test(envelope.iv)
    && typeof envelope.ciphertext === "string" && envelope.ciphertext.length >= 24
    && envelope.ciphertext.length <= Math.ceil((32 * 1024 * 1024 + 16) / 3) * 4
    && envelope.ciphertext.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(envelope.ciphertext);
}

function safeReasons(input) {
  const result = {};
  const allowed = ["invalid_cookie", "unknown_attribute", "invalid_domain", "invalid_flags", "invalid_path",
    "invalid_same_site", "invalid_prefix", "invalid_expiration", "expired", "domain_excluded",
    "invalid_isolation", "isolation_unsupported", "invalid_partition", "partition_unsupported", "ancestor_unsupported",
    "target_store_unavailable"];
  for (const key of allowed) {
    if (positiveInteger(input?.[key])) result[key] = input[key];
  }
  return result;
}

class ClientError extends Error {}
