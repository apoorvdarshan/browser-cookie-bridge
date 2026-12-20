import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const context = vm.createContext({ URL });
vm.runInContext(
  fs.readFileSync(new URL("../extension-template/cookie-plan.js", import.meta.url), "utf8"),
  context,
);
const { plan, MAX_COOKIES } = context.BCBCookies;
const nowSeconds = 1_800_000_000;
const options = { nowSeconds };
const cookie = (changes = {}) => ({
  name: "synthetic-session",
  value: "synthetic-value",
  domain: "app.example.test",
  hostOnly: true,
  path: "/account",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
  session: true,
  storeId: "source-store",
  ...changes,
});
const plain = (value) => JSON.parse(JSON.stringify(value));

test("host-only session cookies retain scope and use only the chosen destination store", () => {
  const original = cookie();
  const result = plan([original], { ...options, targetStoreId: "destination-store" });
  assert.deepEqual(plain(result.details), [{
    url: "https://app.example.test/",
    name: original.name,
    value: original.value,
    path: "/account",
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    storeId: "destination-store",
  }]);
  assert.equal(original.storeId, "source-store");
  assert.equal(result.skipped, 0);
  assert.equal(result.unsupported, 0);
  assert.equal(Object.getPrototypeOf(result.reasons), null);
  assert.equal(Object.hasOwn(plan([original], options).details[0], "storeId"), false);
});

test("domain and persistent cookies retain explicit expiry and SameSite", () => {
  const result = plan([cookie({
    domain: ".example.test",
    hostOnly: false,
    sameSite: "unspecified",
    session: false,
    expirationDate: nowSeconds + 300,
  })], options);
  assert.equal(result.details[0].domain, ".example.test");
  assert.equal(result.details[0].expirationDate, nowSeconds + 300);
  assert.equal(result.details[0].sameSite, "unspecified");
});

test("partition keys are preserved and unsupported partition semantics are never flattened", () => {
  const partitionKey = { topLevelSite: "https://example.test", hasCrossSiteAncestor: true };
  const original = cookie({ partitionKey });
  const compatible = plan([original], options);
  assert.deepEqual(plain(compatible.details[0].partitionKey), partitionKey);
  assert.notEqual(compatible.details[0].partitionKey, partitionKey);
  const noPartitions = plan([original], {
    ...options, capabilities: { partitionKey: false, crossSiteAncestor: false },
  });
  assert.equal(noPartitions.details.length, 0);
  assert.equal(noPartitions.unsupported, 1);
  assert.equal(noPartitions.reasons.partition_unsupported, 1);
  const noAncestor = plan([original], { ...options, capabilities: { crossSiteAncestor: false } });
  assert.equal(noAncestor.details.length, 0);
  assert.equal(noAncestor.reasons.ancestor_unsupported, 1);
});

test("Firefox first-party isolation requires an explicitly compatible destination", () => {
  const isolated = cookie({ firstPartyDomain: "example.test" });
  const refused = plan([isolated], options);
  assert.equal(refused.unsupported, 1);
  assert.equal(refused.reasons.isolation_unsupported, 1);
  const compatible = plan([isolated], { ...options, capabilities: { firstPartyDomain: true } });
  assert.equal(compatible.details[0].firstPartyDomain, "example.test");
  assert.equal(Object.hasOwn(plan([cookie({ firstPartyDomain: "" })], options).details[0], "firstPartyDomain"), false);
});

test("domain filters match boundaries and count excluded and expired entries separately", () => {
  const result = plan([
    cookie({ domain: ".example.test", hostOnly: false }),
    cookie({ domain: "nested.app.example.test" }),
    cookie({ domain: "notexample.test" }),
    cookie({ domain: "example.test.unrelated.test" }),
    cookie({ session: false, expirationDate: nowSeconds }),
  ], { ...options, onlyDomains: ["example.test"] });
  assert.equal(result.details.length, 2);
  assert.equal(result.skipped, 3);
  assert.equal(result.unsupported, 0);
  assert.deepEqual(plain(result.reasons), { domain_excluded: 2, expired: 1 });
});

test("invalid security metadata is refused instead of defaulted to broader semantics", () => {
  const cases = [
    cookie({ hostOnly: undefined }),
    cookie({ secure: "false" }),
    cookie({ httpOnly: null }),
    cookie({ session: undefined }),
    cookie({ path: "account" }),
    cookie({ sameSite: "future-mode" }),
    cookie({ session: false, expirationDate: undefined }),
    cookie({ session: false, expirationDate: Infinity }),
    cookie({ session: true, expirationDate: nowSeconds + 300 }),
    cookie({ sameParty: true }),
    cookie({ partitionKey: { topLevelSite: "https://example.test", futureIsolation: true } }),
    cookie({ partitionKey: { topLevelSite: "https://example.test", hasCrossSiteAncestor: "false" } }),
    cookie({ partitionKey: { topLevelSite: "https://example.test/path" } }),
  ];
  const result = plan(cases, options);
  assert.equal(result.details.length, 0);
  assert.equal(result.unsupported, cases.length);
  assert.equal(result.skipped, 0);
  assert.equal(Object.values(result.reasons).reduce((sum, count) => sum + count, 0), cases.length);
  assert.equal(JSON.stringify(result.reasons).includes("synthetic"), false);
});

test("malformed domains are rejected while canonical localhost and IP hosts remain available", () => {
  const invalid = ["", ".", "..example.test", "example.test.", "example.test/path", "user@example.test", "example.test:443", "example.test?x", "example.test#x", " example.test", "example.test\\path", "127.1"];
  const result = plan(invalid.map((domain) => cookie({ domain })), options);
  assert.equal(result.unsupported, invalid.length);
  const valid = plan(["localhost", "127.0.0.1", "[::1]"].map((domain) => cookie({ domain })), options);
  assert.deepEqual(plain(valid.details.map((item) => item.url)), ["https://localhost/", "https://127.0.0.1/", "https://[::1]/"]);
});

test("cookie prefixes retain their required host and secure boundaries", () => {
  const result = plan([
    cookie({ name: "__Host-session", path: "/" }),
    cookie({ name: "__Host-session", path: "/account" }),
    cookie({ name: "__Host-session", path: "/", hostOnly: false }),
    cookie({ name: "__Secure-session", secure: false }),
  ], options);
  assert.equal(result.details.length, 1);
  assert.equal(Object.hasOwn(result.details[0], "domain"), false);
  assert.equal(result.reasons.invalid_prefix, 3);
});

test("payload and option limits are explicit and errors never echo input", () => {
  for (const value of [null, {}, new Array(MAX_COOKIES + 1)]) {
    assert.throws(() => plan(value, options), /Invalid cookie payload/);
  }
  for (const overrides of [
    { nowSeconds: NaN },
    { nowSeconds: null },
    { onlyDomains: "private-input-marker" },
    { onlyDomains: null },
    { onlyDomains: ["https://private-input-marker.test/"] },
    { onlyDomain: ["example.test"] },
    { targetStoreId: "" },
    { capabilities: null },
    { capabilities: { partitionKey: "yes" } },
  ]) {
    assert.throws(() => plan([], { ...options, ...overrides }), (error) => {
      assert.match(error.message, /Invalid cookie transfer options/);
      assert.equal(error.message.includes("private-input-marker"), false);
      return true;
    });
  }
});

test("untrusted record properties cannot alter counters or invoke property getters", () => {
  let read = false;
  const accessor = { ...cookie() };
  Object.defineProperty(accessor, "value", { enumerable: true, get() { read = true; return "unused"; } });
  const unknown = JSON.parse(JSON.stringify(cookie()).replace(/}$/, ',"__proto__":{"polluted":true}}'));
  const result = plan([accessor, unknown, null], options);
  assert.equal(read, false);
  assert.equal(result.details.length, 0);
  assert.equal(result.unsupported, 3);
  assert.equal(Object.getPrototypeOf(result.reasons), null);
  assert.equal({}.polluted, undefined);
});
