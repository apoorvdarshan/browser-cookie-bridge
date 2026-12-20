// Integration declarations, not a scan of installed apps or a claim about OS storage.
// A browser-owned cookies API preserves its storage implementation; it does not
// independently establish encryption at rest on every operating system.
const chromium = [
  ["brave", "Brave"],
  ["brave-beta", "Brave Beta"],
  ["chrome", "Chrome"],
  ["edge", "Edge"],
  ["arc", "Arc"],
  ["vivaldi", "Vivaldi"],
  ["opera", "Opera"],
  ["comet", "Comet"],
].map(([id, name]) => ({
  id, name, family: "chromium", integration: "browser-extension",
  source: true, target: true, nativeApiAvailable: true, status: "integrated",
  blockReason: null,
}));

const pending = (id, name, family, nativeApiAvailable, status) => ({
  id, name, family, integration: "none", source: false, target: false,
  nativeApiAvailable, status, blockReason: status,
});

const endpoints = [
  ...chromium,
  {
    id: "codex", name: "ChatGPT Codex", family: "embedded", integration: "direct-database",
    source: false, target: true, nativeApiAvailable: false, status: "legacy",
    blockReason: "native-import-required",
  },
  {
    id: "cursor", name: "Cursor", family: "embedded", integration: "direct-database",
    source: false, target: true, nativeApiAvailable: false, status: "legacy",
    blockReason: "native-import-required",
  },
  {
    id: "grok-bot", name: "Grok Bot", family: "agent", integration: "bundle",
    source: false, target: true, nativeApiAvailable: false, status: "legacy",
    blockReason: "separate-key-required",
  },
  {
    id: "browserless", name: "Browserless Cloud", family: "cloud", integration: "official-cli",
    source: false, target: true, nativeApiAvailable: null, status: "cloud",
    blockReason: "cloud-storage-unverified",
  },
  pending("kimi", "Kimi Code Desktop", "embedded", false, "native-import-required"),
  pending("firefox", "Firefox", "firefox", true, "adapter-required"),
  pending("safari", "Safari", "webkit", null, "adapter-required"),
];

const byId = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));

/** Return declarations without probing apps, reading profiles, or exposing config. */
export function listCapabilities() {
  return endpoints.map((endpoint) => ({ ...endpoint }));
}

/** Evaluate the native-API, encrypted-transport route before reading any data. */
export function transferCapabilities(source, target) {
  const from = typeof source === "string" ? byId.get(source) : undefined;
  const to = typeof target === "string" ? byId.get(target) : undefined;
  const result = {
    source: from?.id ?? null,
    target: to?.id ?? null,
    mode: to?.integration ?? "none",
    nativeApi: false,
    secureTransport: false,
    atRestEncryption: "not-verified",
    status: "blocked",
    blockReason: null,
  };

  if (!from) result.blockReason = "unknown-source";
  else if (!to) result.blockReason = "unknown-target";
  else if (from.id === to.id) result.blockReason = "same-endpoint";
  else if (!from.source) result.blockReason = "source-not-integrated";
  else if (from.integration !== "browser-extension") result.blockReason = "native-source-required";
  else if (to.integration !== "browser-extension") result.blockReason = to.blockReason;
  else {
    result.mode = "browser-extension";
    result.nativeApi = true;
    result.secureTransport = true;
    result.atRestEncryption = "browser-managed-unverified";
    result.status = "supported";
  }
  return result;
}
