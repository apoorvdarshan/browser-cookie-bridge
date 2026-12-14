import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isChromiumBrowserRunning, readChromiumProfile } from "../src/chromium-reader.js";
import { installConfig, readConfig, updatePreferences } from "../src/config.js";
import { installedExtensionDir, SOURCE_BROWSERS, TARGET_BROWSERS } from "../src/paths.js";
import { uploadBrowserlessProfile } from "../src/browserless.js";

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bcb-beta-metadata-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function profileRoot(home, channel) {
  return path.join(home, "Library", "Application Support", "BraveSoftware", channel);
}

test("Brave Beta is a separate source and local browser destination", () => {
  assert(SOURCE_BROWSERS.includes("brave-beta"));
  assert(TARGET_BROWSERS.includes("brave-beta"));
  assert(SOURCE_BROWSERS.includes("brave"));
});

test("Brave stable and Beta process detection do not match each other or helpers", () => {
  const stable = "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
  const beta = "/Applications/Brave Browser Beta.app/Contents/MacOS/Brave Browser Beta --profile-directory=Default";
  assert.equal(isChromiumBrowserRunning({ browser: "brave-beta", processList: beta }), true);
  assert.equal(isChromiumBrowserRunning({ browser: "brave", processList: beta }), false);
  assert.equal(isChromiumBrowserRunning({ browser: "brave-beta", processList: stable }), false);
  assert.equal(isChromiumBrowserRunning({ browser: "brave-beta", processList: beta.replace("Contents/MacOS", "Contents/Frameworks/Helpers") }), false);
});

test("Brave Beta resolves only its own selected profile without reading session data", (t) => {
  const home = temporaryHome(t);
  const stable = profileRoot(home, "Brave-Browser");
  const beta = profileRoot(home, "Brave-Browser-Beta");
  fs.mkdirSync(path.join(stable, "Default"), { recursive: true });
  fs.mkdirSync(path.join(beta, "Default"), { recursive: true });
  fs.mkdirSync(path.join(beta, "Profile 3"));
  fs.writeFileSync(path.join(beta, "Local State"), JSON.stringify({ profile: { last_used: "Profile 3" } }));
  const result = readChromiumProfile({
    browser: "brave-beta", home, imports: { cookies: false, history: false }, snapshotDirectory: "",
  });
  assert.equal(result.profilePath, path.join(beta, "Profile 3"));
  assert.equal(result.profileName, "Profile 3");
  assert.deepEqual(result.cookies, []);
  assert.deepEqual(result.history, []);
  assert.equal(readChromiumProfile({
    browser: "brave", home, imports: { cookies: false, history: false }, snapshotDirectory: "",
  }).profilePath, path.join(stable, "Default"));
});

test("a missing Beta profile never falls back to an installed stable profile", (t) => {
  const home = temporaryHome(t);
  fs.mkdirSync(path.join(profileRoot(home, "Brave-Browser"), "Default"), { recursive: true });
  assert.throws(() => readChromiumProfile({
    browser: "brave-beta", home, imports: { cookies: false, history: false }, snapshotDirectory: "",
  }), /Brave Beta profile not found/);
});

test("Beta preferences and extension identity survive configuration refresh", (t) => {
  const home = temporaryHome(t);
  installConfig({ home });
  updatePreferences({ home, sourceBrowser: "brave-beta", targetBrowser: "brave", cookies: true });
  installConfig({ home });
  assert.equal(readConfig(home).sourceBrowser, "brave-beta");
  assert.equal(readConfig(home).targetBrowser, "brave");
  assert(fs.existsSync(path.join(installedExtensionDir(home, "brave-beta"), "manifest.json")));
});

test("Browserless refuses the unverified Beta channel before running any command", async () => {
  let calls = 0;
  await assert.rejects(uploadBrowserlessProfile({
    browser: "brave-beta",
    localProfile: "Default",
    profileName: "test",
    runner: async () => { calls += 1; },
  }), /not supported/);
  assert.equal(calls, 0);
});
