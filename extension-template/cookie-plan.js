// Pure compatibility planning. Cookie values stay inside the calling extension.
(() => {
  "use strict";

  const MAX_COOKIES = 50_000;
  const DEFAULT_CAPABILITIES = Object.freeze({
    partitionKey: true,
    crossSiteAncestor: true,
    firstPartyDomain: false,
  });
  const COOKIE_FIELDS = new Set([
    "name", "value", "domain", "hostOnly", "path", "secure", "httpOnly",
    "sameSite", "session", "expirationDate", "storeId", "partitionKey", "firstPartyDomain",
  ]);
  const SAME_SITE = new Set(["no_restriction", "lax", "strict", "unspecified"]);
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

  function plan(cookies, options = {}) {
    if (!Array.isArray(cookies) || cookies.length > MAX_COOKIES) {
      throw new Error("Invalid cookie payload: expected a bounded array.");
    }
    const settings = parseOptions(options);
    const result = { details: [], skipped: 0, unsupported: 0, reasons: Object.create(null) };
    for (const input of cookies) {
      const outcome = planCookie(input, settings);
      if (outcome.details) {
        result.details.push(outcome.details);
      } else {
        result[outcome.skipped ? "skipped" : "unsupported"] += 1;
        result.reasons[outcome.reason] = (result.reasons[outcome.reason] || 0) + 1;
      }
    }
    return result;
  }

  function parseOptions(options) {
    const settings = dataRecord(options);
    const invalid = () => { throw new Error("Invalid cookie transfer options."); };
    if (!settings || Object.keys(settings).some((key) => (
      !["nowSeconds", "onlyDomains", "targetStoreId", "capabilities"].includes(key)
    ))) return invalid();
    const nowSeconds = settings.nowSeconds === undefined ? Date.now() / 1000 : settings.nowSeconds;
    if (!Number.isFinite(nowSeconds) || nowSeconds < 0) return invalid();
    const onlyDomains = settings.onlyDomains === undefined ? [] : settings.onlyDomains;
    if (!Array.isArray(onlyDomains) || onlyDomains.length > 50) return invalid();
    const domains = onlyDomains.map(hostname);
    if (domains.some((domain) => domain === null)) return invalid();
    const targetStoreId = settings.targetStoreId;
    if (targetStoreId !== undefined && (
      typeof targetStoreId !== "string" || targetStoreId.length === 0
      || targetStoreId.length > 128 || CONTROL_CHARACTERS.test(targetStoreId)
    )) return invalid();
    const suppliedCapabilities = dataRecord(settings.capabilities === undefined ? {} : settings.capabilities);
    if (!suppliedCapabilities || Object.keys(suppliedCapabilities).some((key) => (
      !Object.hasOwn(DEFAULT_CAPABILITIES, key) || typeof suppliedCapabilities[key] !== "boolean"
    ))) return invalid();
    return {
      nowSeconds,
      domains,
      targetStoreId,
      capabilities: { ...DEFAULT_CAPABILITIES, ...suppliedCapabilities },
    };
  }

  function planCookie(input, settings) {
    const cookie = dataRecord(input);
    if (!cookie || typeof cookie.name !== "string" || typeof cookie.value !== "string"
      || cookie.name.length > 16_384 || cookie.value.length > 16_384
      || CONTROL_CHARACTERS.test(cookie.name) || CONTROL_CHARACTERS.test(cookie.value)) {
      return rejected("invalid_cookie");
    }
    if (Object.keys(cookie).some((key) => !COOKIE_FIELDS.has(key))) return rejected("unknown_attribute");
    const host = hostname(cookie.domain);
    if (host === null) return rejected("invalid_domain");
    if (!["hostOnly", "secure", "httpOnly", "session"].every((key) => typeof cookie[key] === "boolean")) {
      return rejected("invalid_flags");
    }
    if (cookie.hostOnly && cookie.domain.startsWith(".")) return rejected("invalid_domain");
    if (typeof cookie.path !== "string" || !cookie.path.startsWith("/")
      || cookie.path.length > 4096 || CONTROL_CHARACTERS.test(cookie.path)) return rejected("invalid_path");
    if (!SAME_SITE.has(cookie.sameSite)) return rejected("invalid_same_site");
    if (!validPrefix(cookie)) return rejected("invalid_prefix");
    if (!cookie.session && (!Number.isFinite(cookie.expirationDate) || cookie.expirationDate < 0)) {
      return rejected("invalid_expiration");
    }
    if (cookie.session && cookie.expirationDate !== undefined) return rejected("invalid_expiration");
    if (!cookie.session && cookie.expirationDate <= settings.nowSeconds) return rejected("expired", true);
    if (settings.domains.length && !settings.domains.some((domain) => (
      host === domain || host.endsWith(`.${domain}`)
    ))) return rejected("domain_excluded", true);

    const details = {
      url: `${cookie.secure ? "https" : "http"}://${host}/`,
      name: cookie.name,
      value: cookie.value,
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
    };
    if (!cookie.hostOnly) details.domain = cookie.domain;
    if (!cookie.session) details.expirationDate = cookie.expirationDate;
    if (settings.targetStoreId !== undefined) details.storeId = settings.targetStoreId;

    const partition = planPartition(cookie.partitionKey, settings.capabilities);
    if (partition.reason) return partition;
    if (partition.details) details.partitionKey = partition.details;

    if (cookie.firstPartyDomain !== undefined) {
      if (typeof cookie.firstPartyDomain !== "string"
        || (cookie.firstPartyDomain !== "" && hostname(cookie.firstPartyDomain) === null)) {
        return rejected("invalid_isolation");
      }
      if (cookie.firstPartyDomain && !settings.capabilities.firstPartyDomain) return rejected("isolation_unsupported");
      if (settings.capabilities.firstPartyDomain) details.firstPartyDomain = cookie.firstPartyDomain;
    }
    return { details };
  }

  function planPartition(input, capabilities) {
    if (input === undefined) return {};
    const partition = dataRecord(input);
    if (!partition || Object.keys(partition).some((key) => !["topLevelSite", "hasCrossSiteAncestor"].includes(key))
      || !siteOrigin(partition.topLevelSite)
      || (partition.hasCrossSiteAncestor !== undefined && typeof partition.hasCrossSiteAncestor !== "boolean")) {
      return rejected("invalid_partition");
    }
    if (!capabilities.partitionKey) return rejected("partition_unsupported");
    if (partition.hasCrossSiteAncestor !== undefined && !capabilities.crossSiteAncestor) {
      return rejected("ancestor_unsupported");
    }
    const details = { topLevelSite: partition.topLevelSite };
    if (partition.hasCrossSiteAncestor !== undefined) details.hasCrossSiteAncestor = partition.hasCrossSiteAncestor;
    return { details };
  }

  function hostname(input) {
    if (typeof input !== "string" || input.length === 0 || input.length > 254) return null;
    const host = input.startsWith(".") ? input.slice(1) : input;
    if (!host || /[\s/\\@?#%]/.test(host) || host.endsWith(".") || host.startsWith(".")) return null;
    try {
      const url = new URL(`http://${host}/`);
      if (url.hostname !== host.toLowerCase() || url.port || url.username || url.password) return null;
      if (!host.startsWith("[") && !host.split(".").every((label) => (
        label.length > 0 && label.length <= 63 && /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(label)
      ))) return null;
      return url.hostname;
    } catch {
      return null;
    }
  }

  function siteOrigin(value) {
    if (typeof value !== "string" || value.length > 2048 || !/^https?:\/\//.test(value)) return false;
    try {
      const url = new URL(value);
      return hostname(url.hostname) !== null && !url.username && !url.password && !url.port
        && url.pathname === "/" && !url.search && !url.hash
        && (value === url.origin || value === `${url.origin}/`);
    } catch {
      return false;
    }
  }

  function validPrefix(cookie) {
    const hostPrefix = cookie.name.startsWith("__Host-");
    const httpPrefix = cookie.name.startsWith("__Http-") || cookie.name.startsWith("__Host-Http-");
    if ((hostPrefix || httpPrefix || cookie.name.startsWith("__Secure-")) && !cookie.secure) return false;
    if (hostPrefix && (!cookie.hostOnly || cookie.path !== "/")) return false;
    return !httpPrefix || cookie.httpOnly;
  }

  function dataRecord(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    try {
      if (Object.getOwnPropertySymbols(value).length) return null;
      const result = Object.create(null);
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
        if (!Object.hasOwn(descriptor, "value")) return null;
        result[key] = descriptor.value;
      }
      return result;
    } catch {
      return null;
    }
  }

  function rejected(reason, skipped = false) {
    return { reason, skipped };
  }

  globalThis.BCBCookies = Object.freeze({ plan, MAX_COOKIES });
})();
