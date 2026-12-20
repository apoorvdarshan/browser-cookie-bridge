import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { installConfig, installRuntime, readConfig, updatePreferences, validChannelKey } from "../src/config.js";
import { installedExtensionDir, SOURCE_BROWSERS } from "../src/paths.js";

test("setup maintains a separate private channel key and installs the complete encrypted worker", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-secure-config-"));
  try {
    const first = installConfig({ home });
    assert.equal(validChannelKey(first.channelKey), true);
    assert.notEqual(first.channelKey, first.token);
    const extension = installedExtensionDir(home, "brave");
    for (const file of ["background.js", "secure-channel.js", "cookie-plan.js"]) {
      assert.equal(fs.existsSync(path.join(extension, file)), true);
    }
    fs.chmodSync(path.join(extension, "config.js"), 0o644);
    const again = installConfig({ home });
    assert.equal(again.channelKey, first.channelKey);
    assert.equal(fs.statSync(path.join(extension, "config.js")).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("legacy setup gains a channel key without replacing the broker identity", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-secure-migration-"));
  try {
    const first = installConfig({ home });
    const configFile = path.join(home, "Library", "Application Support", "BraveCodexCookieSync", "config.json");
    const legacy = { ...first };
    delete legacy.channelKey;
    fs.writeFileSync(configFile, JSON.stringify(legacy));
    const migrated = installConfig({ home });
    assert.equal(migrated.token, first.token);
    assert.equal(validChannelKey(migrated.channelKey), true);
    assert.equal(validChannelKey("invalid"), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("preferences default to cookies and persist source and history choices", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-codex-sync-"));
  try {
    fs.mkdirSync(installedExtensionDir(home, "atlas"), { recursive: true });
    const installed = installConfig({ home, hour: 9, minute: 15, nodePath: "/Applications/Browser Cookie Bridge.app/Contents/Resources/runtime/node/bin/node" });
    assert.equal(installed.sourceBrowser, "brave");
    assert.equal(installed.targetBrowser, "codex");
    assert.deepEqual(installed.imports, { cookies: true, passwords: false, history: false, siteStorage: false });
    assert.deepEqual(installed.ui, { menuBar: true, openAtLogin: true, autoCheckUpdates: true, autoRestartCodex: false, autoRestartBoth: false });
    assert.deepEqual(installed.browserless, { profileName: "browser-cookie-bridge", region: "sfo", onlyDomains: [] });
    assert.equal(installed.nodePath, "/Applications/Browser Cookie Bridge.app/Contents/Resources/runtime/node/bin/node");
    for (const browser of SOURCE_BROWSERS) {
      assert.equal(fs.existsSync(path.join(installedExtensionDir(home, browser), "manifest.json")), true);
    }
    assert.equal(fs.existsSync(installedExtensionDir(home, "codex")), false);
    assert.equal(fs.existsSync(installedExtensionDir(home, "atlas")), false);

    updatePreferences({
      home,
      sourceBrowser: "edge",
      targetBrowser: "chrome",
      cookies: false,
      history: true,
      siteStorage: true,
      menuBar: true,
      openAtLogin: false,
      autoCheckUpdates: false,
      autoRestartCodex: true,
      autoRestartBoth: true,
      browserlessProfileName: "work-session",
      browserlessRegion: "ams",
      browserlessOnlyDomains: "example.com, app.example.com",
    });
    const updated = readConfig(home);
    assert.equal(updated.sourceBrowser, "edge");
    assert.equal(updated.targetBrowser, "chrome");
    assert.deepEqual(updated.imports, { cookies: false, passwords: false, history: true, siteStorage: true });
    assert.deepEqual(updated.ui, { menuBar: true, openAtLogin: false, autoCheckUpdates: false, autoRestartCodex: true, autoRestartBoth: true });
    assert.deepEqual(updated.browserless, {
      profileName: "work-session",
      region: "ams",
      onlyDomains: ["example.com", "app.example.com"],
    });
    const reinstalled = installConfig({ home, hour: 10, minute: 30 });
    assert.equal(reinstalled.ui.autoRestartCodex, true);
    assert.equal(reinstalled.ui.autoRestartBoth, true);
    assert.equal(JSON.stringify(updated).includes("secret-token"), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a browser cannot import into itself", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-codex-sync-"));
  try {
    installConfig({ home, hour: 9, minute: 15 });
    assert.throws(() => updatePreferences({
      home,
      sourceBrowser: "brave",
      targetBrowser: "brave",
      cookies: true,
      history: false,
      siteStorage: false,
      menuBar: false,
      openAtLogin: true,
    }), /must be different/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Cursor is a direct destination without history or an extension", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-codex-sync-cursor-"));
  try {
    installConfig({ home, hour: 9, minute: 15 });
    updatePreferences({
      home,
      sourceBrowser: "brave",
      targetBrowser: "codex",
      cookies: true,
      history: true,
      siteStorage: true,
      menuBar: true,
      openAtLogin: true,
      autoCheckUpdates: true,
    });
    fs.mkdirSync(installedExtensionDir(home, "cursor"), { recursive: true });
    const updated = updatePreferences({
      home,
      sourceBrowser: "brave",
      targetBrowser: "cursor",
      cookies: true,
      history: true,
      siteStorage: true,
      menuBar: true,
      openAtLogin: true,
      autoCheckUpdates: true,
    });
    assert.equal(updated.targetBrowser, "cursor");
    assert.equal(updated.imports.history, false);
    assert.equal(updated.imports.siteStorage, false);
    assert.equal(updated.rememberedImports.history, true);
    assert.equal(updated.rememberedImports.siteStorage, true);

    const reinstalled = installConfig({ home, hour: 9, minute: 15 });
    assert.equal(reinstalled.targetBrowser, "cursor");
    assert.equal(reinstalled.imports.history, false);
    assert.equal(reinstalled.imports.siteStorage, false);
    assert.equal(fs.existsSync(installedExtensionDir(home, "cursor")), false);

    const restored = updatePreferences({
      home,
      sourceBrowser: "brave",
      targetBrowser: "codex",
      cookies: true,
      menuBar: true,
      openAtLogin: true,
      autoCheckUpdates: true,
    });
    assert.equal(restored.imports.history, true);
    assert.equal(restored.imports.siteStorage, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("leaving Cursor honors explicit CLI choices and restores only omitted options", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-choices-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  installConfig({ home });
  const preferences = (...args) => execFileSync(process.execPath, [
    path.resolve(import.meta.dirname, "../bin/brave-codex-cookie-sync.js"), "preferences", ...args,
  ], { env: { ...process.env, HOME: home } });
  preferences("--target", "codex", "--history", "on", "--site-storage", "on");
  preferences("--target", "cursor");
  installConfig({ home });
  preferences("--target", "chrome", "--history", "off");
  const updated = readConfig(home);
  assert.equal(updated.imports.history, false);
  assert.equal(updated.imports.siteStorage, true);
  preferences("--target", "cursor");
  preferences("--target", "codex", "--site-storage", "off");
  assert.deepEqual(readConfig(home).rememberedImports, { history: false, siteStorage: false });
});

test("a bundled runtime installs without Swift or Xcode source files", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-codex-sync-home-"));
  const source = fs.mkdtempSync(path.join(os.tmpdir(), "browser-codex-sync-bundle-"));
  try {
    for (const directory of ["bin", "src", "extension-template", "node_modules"]) {
      fs.mkdirSync(path.join(source, directory), { recursive: true });
      fs.writeFileSync(path.join(source, directory, "placeholder"), directory);
    }
    fs.writeFileSync(path.join(source, "bin", "brave-codex-cookie-sync.js"), "#!/usr/bin/env node\n");
    for (const file of ["package.json", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
      fs.writeFileSync(path.join(source, file), file);
    }

    const installed = installRuntime(home, source);
    assert.equal(fs.existsSync(path.join(installed, "bin", "brave-codex-cookie-sync.js")), true);
    assert.equal(fs.existsSync(path.join(installed, "node_modules", ".bin")), false);
    assert.equal(fs.existsSync(path.join(installed, "macos-app")), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test("every macos-app folder with Swift sources is shipped and copied into the runtime", () => {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const appRoot = path.join(repoRoot, "macos-app");
  const hasSwift = (directory) => fs.readdirSync(directory, { withFileTypes: true }).some((entry) =>
    entry.isDirectory() ? hasSwift(path.join(directory, entry.name)) : entry.name.endsWith(".swift"));
  const swiftFolders = fs.readdirSync(appRoot, { withFileTypes: true })
    // .build is SwiftPM's git-ignored build output, which can hold generated .swift files.
    .filter((entry) => entry.isDirectory() && entry.name !== ".build" && hasSwift(path.join(appRoot, entry.name)))
    .map((entry) => entry.name);
  assert.ok(swiftFolders.includes("Sources"));

  const packageFiles = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")).files;
  for (const name of swiftFolders) {
    assert.ok(packageFiles.includes(`macos-app/${name}`), `package.json "files" is missing macos-app/${name}`);
  }

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-codex-sync-home-"));
  const source = fs.mkdtempSync(path.join(os.tmpdir(), "browser-codex-sync-bundle-"));
  try {
    for (const directory of ["bin", "src", "extension-template", "node_modules", "macos-app/Resources"]) {
      fs.mkdirSync(path.join(source, directory), { recursive: true });
      fs.writeFileSync(path.join(source, directory, "placeholder"), directory);
    }
    fs.writeFileSync(path.join(source, "bin", "brave-codex-cookie-sync.js"), "#!/usr/bin/env node\n");
    for (const file of ["package.json", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "macos-app/Package.swift", "macos-app/Info.plist"]) {
      fs.writeFileSync(path.join(source, file), file);
    }
    for (const name of swiftFolders) {
      fs.mkdirSync(path.join(source, "macos-app", name, "Placeholder"), { recursive: true });
      fs.writeFileSync(path.join(source, "macos-app", name, "Placeholder", "Placeholder.swift"), "// placeholder\n");
    }

    const installed = installRuntime(home, source);
    for (const name of swiftFolders) {
      assert.equal(
        fs.existsSync(path.join(installed, "macos-app", name, "Placeholder", "Placeholder.swift")),
        true,
        `installRuntime does not copy macos-app/${name}`,
      );
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});
