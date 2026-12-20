/* global SYNC_BROWSER, SYNC_CONFIG, SYNC_ROLE, BCBChannel, BCBCookies */

importScripts("config.js", "secure-channel.js", "cookie-plan.js");

const ALARM_NAME = "brave-codex-cookie-sync";
let running = false;

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  void runSync();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  void runSync();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) void runSync();
});

void runSync();

async function runSync() {
  if (running || typeof SYNC_CONFIG === "undefined") return;
  running = true;
  let status;
  try {
    status = await request("/v2/status");
  } catch {
    // The broker normally exists only during a scheduled or manual sync.
    running = false;
    return;
  }
  try {
    if (status.protocolVersion !== BCBChannel.VERSION || !SYNC_CONFIG.channelKey) return;
    if (SYNC_ROLE === "browser" && SYNC_BROWSER === status.sourceBrowser && status.sourceNeeded) {
      try {
        await sendSourceData(status);
      } catch (error) {
        await reportFailure("source", error, status.runId);
        return;
      }
    }
    if (SYNC_BROWSER === status.targetBrowser && status.targetNeeded) {
      try {
        await importIntoTarget(status);
      } catch (error) {
        await reportFailure("target", error, status.runId);
      }
    }
  } finally {
    running = false;
  }
}

async function reportFailure(endpoint, error, runId) {
  try {
    await request("/v2/failure", {
      method: "POST",
      // Browser errors can contain credential-bearing input. Send only the role.
      body: JSON.stringify({ endpoint, runId }),
    });
  } catch {
    // The broker may already have closed after accepting the failure.
  }
}

async function sendSourceData(status) {
  const { imports } = status;
  const { onlyDomains = [], sourceStoreId } = status.transferOptions || {};
  let transferableCookies = [];
  let transferableHistory = [];
  if (imports.cookies) {
    const unique = new Map();
    for (const domain of onlyDomains.length ? onlyDomains : [undefined]) {
      const query = { ...(domain ? { domain } : {}), ...(sourceStoreId ? { storeId: sourceStoreId } : {}) };
      // Default queries omit partitioned cookies. Query both sets and deduplicate.
      for (const filter of [query, { ...query, partitionKey: {} }]) {
        for (const cookie of await chrome.cookies.getAll(filter)) {
          const partition = cookie.partitionKey;
          const id = JSON.stringify([cookie.name, cookie.domain, cookie.path, cookie.storeId,
            partition?.topLevelSite ?? null, partition?.hasCrossSiteAncestor ?? null]);
          unique.set(id, cookie);
        }
      }
    }
    transferableCookies = [...unique.values()];
  }
  if (imports.history) {
    const history = await chrome.history.search({ text: "", startTime: 0, maxResults: 50_000 });
    transferableHistory = history
      .filter((item) => typeof item.url === "string" && /^https?:\/\//.test(item.url))
      .filter((item) => selectedURL(item.url, onlyDomains))
      .map((item) => ({ url: item.url }));
  }
  const envelope = await BCBChannel.seal({ cookies: transferableCookies, history: transferableHistory }, SYNC_CONFIG.channelKey, status);
  await request("/v2/source", {
    method: "POST",
    body: JSON.stringify({ runId: status.runId, envelope }),
  });
}

async function importIntoTarget(status) {
  const transfer = await request("/v2/payload");
  if (!transfer || transfer.runId !== status.runId) return;
  const payload = await BCBChannel.open(transfer.envelope, SYNC_CONFIG.channelKey, status);
  if (!Array.isArray(payload.cookies) || !Array.isArray(payload.history) || payload.history.length > 50_000) {
    throw new Error("Invalid encrypted transfer contents.");
  }
  const { onlyDomains = [], targetStoreId, dryRun = false } = status.transferOptions || {};
  if (targetStoreId !== undefined && !(await targetStoreAvailable(targetStoreId))) {
    await complete({ runId: status.runId, blocked: true, reasons: { target_store_unavailable: 1 } });
    return;
  }
  const plan = BCBCookies.plan(payload.cookies, { onlyDomains, targetStoreId });
  const history = payload.history.filter((item) => item && selectedURL(item.url, onlyDomains));
  const summary = {
    runId: status.runId, planned: plan.details.length, historyPlanned: history.length,
    unsupported: plan.unsupported, reasons: plan.reasons, skipped: plan.skipped,
    blocked: plan.unsupported > 0, dryRun, imported: 0, failed: 0, verified: 0,
    historyImported: 0, historyFailed: 0, historySkipped: payload.history.length - history.length,
  };
  // Preflight the entire batch before the first native API mutation.
  if (dryRun || summary.blocked) {
    await complete(summary);
    return;
  }

  let imported = 0;
  let failed = 0;
  let historyImported = 0;
  let historyFailed = 0;
  let historySkipped = summary.historySkipped;
  const existingHistory = history.length
    ? await chrome.history.search({ text: "", startTime: 0, maxResults: 50_000 })
    : [];
  const existingHistoryURLs = new Set(existingHistory.map((item) => item.url));
  for (const details of plan.details) {
    await requireActiveTransfer(status);
    try {
      const result = await chrome.cookies.set(details);
      if (storedAsRequested(result, details)) imported += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }

  for (const item of history) {
    await requireActiveTransfer(status);
    try {
      if (!item || typeof item.url !== "string" || !/^https?:\/\//.test(item.url)) {
        historySkipped += 1;
        continue;
      }
      if (existingHistoryURLs.has(item.url)) {
        historySkipped += 1;
        continue;
      }
      await chrome.history.addUrl({ url: item.url });
      existingHistoryURLs.add(item.url);
      historyImported += 1;
    } catch {
      historyFailed += 1;
    }
  }

  await complete({ ...summary, imported, failed, verified: imported, historyImported, historyFailed, historySkipped });
}

async function targetStoreAvailable(id) {
  try {
    const stores = await chrome.cookies.getAllCookieStores();
    return stores.some((store) => store.id === id);
  } catch {
    // If the browser cannot confirm the store, block the whole batch, including history.
    return false;
  }
}

function complete(summary) {
  return request("/v2/complete", { method: "POST", body: JSON.stringify(summary) });
}

async function requireActiveTransfer(status) {
  const current = await request("/v2/status");
  if (current?.runId !== status.runId || !current.targetNeeded) {
    throw new Error("Transfer is no longer active.");
  }
}

function selectedURL(value, domains) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
      && (!domains.length || domains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`)));
  } catch {
    return false;
  }
}

function storedAsRequested(cookie, details) {
  if (!cookie || !["name", "value", "path", "secure", "httpOnly", "sameSite"].every((field) => cookie[field] === details[field])) return false;
  if (cookie.hostOnly !== (details.domain === undefined)) return false;
  const host = details.domain?.replace(/^\./, "").toLowerCase() || new URL(details.url).hostname;
  if (cookie.domain?.replace(/^\./, "").toLowerCase() !== host) return false;
  if (cookie.session !== (details.expirationDate === undefined)) return false;
  if (details.expirationDate !== undefined && (!Number.isFinite(cookie.expirationDate)
    || Math.abs(cookie.expirationDate - details.expirationDate) > 1)) return false;
  if (details.storeId !== undefined && cookie.storeId !== details.storeId) return false;
  if (cookie.partitionKey?.topLevelSite !== details.partitionKey?.topLevelSite) return false;
  if (details.partitionKey?.hasCrossSiteAncestor !== undefined
    && cookie.partitionKey?.hasCrossSiteAncestor !== details.partitionKey.hasCrossSiteAncestor) return false;
  return true;
}

async function request(path, options = {}) {
  const response = await fetch(`http://127.0.0.1:${SYNC_CONFIG.port}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${SYNC_CONFIG.token}`,
      "Content-Type": "application/json",
      "X-Sync-Browser": SYNC_BROWSER,
      "X-Sync-Role": SYNC_ROLE,
      ...(options.headers || {}),
    },
    cache: "no-store",
  });
  if (response.status === 204) return null;
  if (!response.ok) throw new Error(`Broker returned ${response.status}`);
  return response.json();
}
