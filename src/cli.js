import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installApp } from "./app-installer.js";
import { createBroker } from "./broker.js";
import { listCapabilities, transferCapabilities } from "./capabilities.js";
import { parseTransferOptions } from "./transfer-options.js";
import {
  CODEX_RUNNING_ERROR,
  CURSOR_RUNNING_ERROR,
  directImportToEmbeddedBrowser,
  isDirectTargetRunning,
} from "./codex-direct-import.js";
import { isChromiumBrowserRunning, probeCookieDatabaseAccess, readChromiumProfile } from "./chromium-reader.js";
import { uploadBrowserlessProfile } from "./browserless.js";
import { inspectBrowserlessProfile } from "./browserless-preflight.js";
import {
  formatGrokBotResultLine,
  grokBotSummary,
  writeGrokBotBundle,
} from "./grok-bot-export.js";
import { installConfig, installRuntime, readConfig, updatePreferences, validChannelKey } from "./config.js";
import {
  braveCookiePaths,
  appLoginLaunchAgentPath,
  codexCookiePaths,
  configPath,
  cursorCookiePaths,
  installedAppPath,
  installedExtensionDir,
  launchAgentPath,
  loginSyncLaunchAgentPath,
  systemInstalledAppPath,
  userInstalledAppPath,
  APP_ID,
  APP_BUNDLE_ID,
  SOURCE_BROWSERS,
  TARGET_BROWSERS,
} from "./paths.js";
import {
  installAppLogin,
  installLoginSync,
  installSchedule,
  removeAppLogin,
  removeLoginSync,
  removeSchedule,
} from "./scheduler.js";
import { performUpdate, startDetachedUpdate } from "./updater.js";

const HELP = `browser-cookie-bridge

Local cookie and session transfer between Chromium browsers and embedded app browsers.

Commands:
  setup [--hour 9] [--minute 0] [--no-schedule]
  install-app [--no-open] [--replace-system-from-source]
  bootstrap-bundled --app-path /Applications/Browser Cookie Bridge.app
  preferences --source brave --target codex --cookies on --history off --site-storage off --menu-bar on --auto-check-updates on --auto-restart-codex off --auto-restart-both off
  sync [--timeout 300] [--allow-cloud-upload] [--output /path/GrokBot-Import.bcbx]
  secure-sync [--dry-run] [--domains example.com,app.example.com] [--source-store ID] [--target-store ID] [--timeout 300]
  capabilities [--source brave --target kimi]
  browserless-preflight
  doctor
  enable-login-sync
  disable-login-sync
  enable-app-login
  disable-app-login
  remove-schedule
  help
`;

export async function main(argv, { signal } = {}) {
  const [command = "help", ...args] = argv;
  switch (command) {
    case "setup":
      return setup(args);
    case "sync":
      return sync(args, { signal });
    case "secure-sync":
      if (args.includes("--output") || args.includes("--allow-cloud-upload")) {
        throw new Error("secure-sync supports native local browser transfers only.");
      }
      return sync([...args, "--secure-only"], { signal });
    case "capabilities": {
      const source = stringFlag(args, "--source", "");
      const target = stringFlag(args, "--target", "");
      const result = source || target ? transferCapabilities(source, target) : listCapabilities();
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    case "browserless-preflight":
      return browserlessPreflight();
    case "install-app":
      return installDesktopApp(args);
    case "bootstrap-bundled":
      return bootstrapBundledApp(args);
    case "preferences":
      return preferences(args);
    case "install-update":
      return installUpdate(args);
    case "perform-update":
      return performUpdateWorker(args);
    case "doctor":
      return doctor();
    case "enable-login-sync":
      return enableLoginSync();
    case "disable-login-sync":
      return disableLoginSync();
    case "enable-app-login":
      return setAppLogin(true);
    case "disable-app-login":
      return setAppLogin(false);
    case "remove-schedule":
      return remove();
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    default:
      throw new Error(`Unknown command: ${command}\n\n${HELP}`);
  }
}

function installUpdate(args) {
  assertMacOS();
  const result = startDetachedUpdate({
    version: stringFlag(args, "--version", ""),
    appPath: stringFlag(args, "--app-path", ""),
    appPID: integerFlag(args, "--app-pid", 0, 2, Number.MAX_SAFE_INTEGER),
  });
  console.log(`Update worker started: ${result.workerPID}`);
}

async function performUpdateWorker(args) {
  assertMacOS();
  const result = await performUpdate({
    version: stringFlag(args, "--version", ""),
    appPath: stringFlag(args, "--app-path", ""),
    appPID: integerFlag(args, "--app-pid", 0, 2, Number.MAX_SAFE_INTEGER),
  });
  console.log(`Updated and relaunched: ${result.destination}`);
}

function preferences(args) {
  const existing = readConfig();
  const config = updatePreferences({
    cookies: booleanFlag(args, "--cookies", existing.imports?.cookies !== false),
    history: booleanFlag(args, "--history"),
    siteStorage: booleanFlag(args, "--site-storage"),
    sourceBrowser: stringFlag(args, "--source", existing.sourceBrowser || "brave"),
    targetBrowser: stringFlag(args, "--target", existing.targetBrowser || "codex"),
    menuBar: booleanFlag(args, "--menu-bar", existing.ui?.menuBar === true),
    openAtLogin: booleanFlag(args, "--open-at-login", existing.ui?.openAtLogin !== false),
    autoCheckUpdates: booleanFlag(args, "--auto-check-updates", existing.ui?.autoCheckUpdates !== false),
    autoRestartCodex: booleanFlag(args, "--auto-restart-codex", existing.ui?.autoRestartCodex === true),
    autoRestartBoth: booleanFlag(args, "--auto-restart-both", existing.ui?.autoRestartBoth === true),
    browserlessProfileName: stringFlag(args, "--browserless-profile", existing.browserless?.profileName || "browser-cookie-bridge"),
    browserlessRegion: stringFlag(args, "--browserless-region", existing.browserless?.region || "sfo"),
    browserlessOnlyDomains: optionalStringFlag(args, "--browserless-domains", (existing.browserless?.onlyDomains || []).join(",")),
    grokBotOnlyDomains: optionalStringFlag(args, "--grok-bot-domains", (existing.grokBot?.onlyDomains || []).join(",")),
  });
  console.log(
    `Saved: source=${config.sourceBrowser}, target=${config.targetBrowser}, cookies=${config.imports.cookies ? "on" : "off"}, history=${config.imports.history ? "on" : "off"}, site-storage=${config.imports.siteStorage ? "on" : "off"}, menu-bar=${config.ui.menuBar ? "on" : "off"}, open-at-login=${config.ui.openAtLogin ? "on" : "off"}, auto-check-updates=${config.ui.autoCheckUpdates ? "on" : "off"}, auto-restart-codex=${config.ui.autoRestartCodex ? "on" : "off"}, auto-restart-both=${config.ui.autoRestartBoth ? "on" : "off"}`,
  );
}

function installDesktopApp(args) {
  assertMacOS();
  const firstInstall = !fs.existsSync(configPath());
  const runtime = installRuntime();
  const existing = fs.existsSync(configPath()) ? readConfig() : null;
  const config = installConfig({
    hour: existing?.schedule?.hour ?? 9,
    minute: existing?.schedule?.minute ?? 0,
  });
  console.log("Preparing the native macOS app…");
  const destination = installApp({
    open: !args.includes("--no-open"),
    preserveSystemApp: !args.includes("--replace-system-from-source"),
  });
  if (config.ui.openAtLogin) {
    installAppLogin({ appPath: destination, bootstrapNow: false });
  } else {
    removeAppLogin();
  }
  if (firstInstall) {
    const cliPath = path.join(runtime, "bin", "brave-codex-cookie-sync.js");
    installLoginSync({ cliPath });
    console.log("Daily sync is off by default; sync at login is enabled.");
  }
  console.log(`Installed: ${destination}`);
  console.log(destination.startsWith("/Applications/")
    ? "The app is available in Applications and Spotlight."
    : "The app is available in your user Applications folder and Spotlight.");
}

function bootstrapBundledApp(args) {
  assertMacOS();
  const appPath = path.resolve(stringFlag(args, "--app-path", ""));
  if (!appPath.endsWith(".app") || !fs.existsSync(appPath)) {
    throw new Error("--app-path must point to the running Browser Cookie Bridge app");
  }

  const firstInstall = !fs.existsSync(configPath());
  const runtime = installRuntime();
  const existing = firstInstall ? null : readConfig();
  const config = installConfig({
    hour: existing?.schedule?.hour ?? 9,
    minute: existing?.schedule?.minute ?? 0,
    nodePath: process.execPath,
  });

  if (config.ui.openAtLogin) {
    installAppLogin({ appPath, bootstrapNow: false });
  } else {
    removeAppLogin();
  }

  const bundledCLI = path.join(runtime, "bin", "brave-codex-cookie-sync.js");
  if (firstInstall || fs.existsSync(loginSyncLaunchAgentPath())) {
    installLoginSync({
      cliPath: bundledCLI,
      nodePath: process.execPath,
    });
  }
  if (fs.existsSync(launchAgentPath())) {
    installSchedule({
      hour: config.schedule.hour,
      minute: config.schedule.minute,
      cliPath: bundledCLI,
      nodePath: process.execPath,
    });
  }

  archiveDuplicateUserApp(appPath);

  console.log(`Bundled runtime ready: ${runtime}`);
}

function archiveDuplicateUserApp(currentAppPath) {
  if (path.resolve(currentAppPath) !== path.resolve(systemInstalledAppPath())) return;
  const duplicate = userInstalledAppPath();
  if (!fs.existsSync(duplicate)) return;
  const infoPath = path.join(duplicate, "Contents", "Info.plist");
  const info = fs.existsSync(infoPath) ? fs.readFileSync(infoPath, "utf8") : "";
  if (!info.includes(`<string>${APP_BUNDLE_ID}</string>`)) return;

  const trash = path.join(os.homedir(), ".Trash");
  fs.mkdirSync(trash, { recursive: true, mode: 0o700 });
  let archived = path.join(trash, "Browser Cookie Bridge previous installation.app");
  for (let suffix = 2; fs.existsSync(archived); suffix += 1) {
    archived = path.join(trash, `Browser Cookie Bridge previous installation ${suffix}.app`);
  }
  fs.renameSync(duplicate, archived);
  console.log(`Archived duplicate app: ${archived}`);
}

function setup(args) {
  assertMacOS();
  const hour = integerFlag(args, "--hour", 9, 0, 23);
  const minute = integerFlag(args, "--minute", 0, 0, 59);
  const noSchedule = args.includes("--no-schedule");
  const runtime = installRuntime();
  const config = installConfig({ hour, minute });
  let plist = null;

  if (!noSchedule) {
    plist = installSchedule({
      hour,
      minute,
      cliPath: path.join(runtime, "bin", "brave-codex-cookie-sync.js"),
    });
  }

  console.log("Setup complete.");
  console.log(`Pinned runtime: ${runtime}`);
  if (isDirectTarget(config.targetBrowser)) {
    const targetName = directTargetName(config.targetBrowser);
    console.log(`Source browser: ${config.sourceBrowser} (read locally; no extension required)`);
    console.log(`Target integration: direct local ${targetName} browser merge (${targetName} must be closed)`);
  } else if (config.targetBrowser === "browserless") {
    console.log(`Source browser: ${config.sourceBrowser} (captured locally by the Browserless CLI)`);
    console.log(`Cloud destination: Browserless ${config.browserless?.region || "sfo"} / ${config.browserless?.profileName || "browser-cookie-bridge"}`);
    console.log("Browserless uploads are manual-only and require --allow-cloud-upload.");
  } else if (config.targetBrowser === "grok-bot") {
    console.log(`Source browser: ${config.sourceBrowser} (read locally; no extension required)`);
    console.log("Target integration: encrypted Grok Bot transfer file (.bcbx); attach it to any Grok Bot and run the bundled importer.");
  } else {
    console.log(`Source extension (${config.sourceBrowser}): ${installedExtensionDir(undefined, config.sourceBrowser)}`);
    console.log(`Target extension (${config.targetBrowser}): ${installedExtensionDir(undefined, config.targetBrowser)}`);
    console.log("In both browsers: open Extensions → Developer mode → Load unpacked → choose the generated extension folder");
  }
  if (plist) console.log(`Daily schedule: ${pad(hour)}:${pad(minute)} (${plist})`);
  console.log(`Broker port: 127.0.0.1:${config.port}`);
  console.log(isDirectTarget(config.targetBrowser)
    ? `${directTargetName(config.targetBrowser)} is backed up and validated before its local browser data is changed.`
    : "Cookie values are transferred in memory and are not written to logs or disk.");
}

async function sync(args, { signal } = {}) {
  assertMacOS();
  const config = readConfig();
  const target = config.targetBrowser || "codex";
  const transferOptions = parseTransferOptions(args);
  const scoped = args.some((arg) => ["--secure-only", "--dry-run", "--domains", "--source-store", "--target-store"].includes(arg));
  if (scoped) requireSecureRoute(config.sourceBrowser || "brave", target);
  const seconds = integerFlag(args, "--timeout", target === "browserless" ? 900 : 300, 5, 3600);
  const directTarget = isDirectTarget(target);
  if (target === "grok-bot") {
    if (config.imports?.cookies === false) {
      throw new Error("Grok Bot export requires cookies. Turn on Cookies and try again.");
    }
    if (config.imports?.history === true || config.imports?.siteStorage === true) {
      throw new Error("Grok Bot export supports cookie sessions only.");
    }
    const outputPath = stringFlag(args, "--output", "");
    if (!outputPath) throw new Error("Grok Bot export requires --output /path/GrokBot-Import.bcbx");
    const source = config.sourceBrowser || "brave";
    const payload = readChromiumProfile({
      browser: source,
      imports: { cookies: true, history: false },
    });
    console.log(
      `Read ${payload.cookies.length} of ${payload.cookieStats.total} cookies (${payload.cookieStats.skipped} unavailable) from ${source}${payload.snapshot?.cookies ? " via the app's snapshot" : ""}.`,
    );
    console.log(`Writing Grok Bot transfer file to ${path.resolve(outputPath)}…`);
    const result = writeGrokBotBundle({
      outputPath,
      cookies: payload.cookies,
      sourceBrowser: source,
      onlyDomains: config.grokBot?.onlyDomains || [],
    });
    result.sourceCookieSkipped = payload.cookieStats.skipped;
    console.log(grokBotSummary(result));
    console.log(formatGrokBotResultLine({
      outputPath: result.outputPath,
      prompt: result.prompt,
    }));
    return result;
  }
  if (target === "browserless") {
    if (!args.includes("--allow-cloud-upload")) {
      throw new Error("Browserless cloud uploads are manual-only. Start one from the app or pass --allow-cloud-upload explicitly.");
    }
    const source = config.sourceBrowser || "brave";
    const local = readChromiumProfile({ browser: source, imports: { cookies: false, history: false } });
    emitBrowserlessProgress({ phase: "preflight", fraction: 0.03, detail: "Inspecting the local profile…" });
    const assessment = inspectBrowserlessProfile({ profilePath: local.profilePath });
    emitBrowserlessProgress({
      phase: "preflight-complete",
      fraction: 0.06,
      detail: assessment.summary,
      assessment,
    });
    console.log(`Profile preflight: ${assessment.summary}`);
    console.log(`Preparing ${source} profile ${local.profileName} for an explicit Browserless cloud upload…`);
    const result = await uploadBrowserlessProfile({
      browser: source,
      localProfile: local.profileName,
      profileName: config.browserless?.profileName || "browser-cookie-bridge",
      region: config.browserless?.region || "sfo",
      onlyDomains: config.browserless?.onlyDomains || [],
      timeoutMs: seconds * 1000,
      signal,
      onProgress: emitBrowserlessProgress,
    });
    emitBrowserlessProgress({ phase: "complete", fraction: 1, detail: result.summary });
    console.log(result.summary);
    return result;
  }
  if (directTarget) {
    if (isDirectTargetRunning({ target })) {
      throw new Error(target === "cursor" ? CURSOR_RUNNING_ERROR : CODEX_RUNNING_ERROR);
    }
    if (target === "cursor" && config.imports?.history === true) {
      throw new Error("Cursor browser does not expose a compatible history store. Turn off History URLs and try again.");
    }
    if (target === "cursor" && config.imports?.siteStorage === true) {
      throw new Error("Cursor browser full site-data import is not supported yet. Turn off Full site data and try again.");
    }
    if (target === "cursor" && config.imports?.cookies === false) {
      throw new Error("Cursor import currently supports cookies only. Turn on Cookies and try again.");
    }
    const siteStorage = config.imports?.siteStorage === true;
    const source = requireClosedDirectTargetSource({
      sourceBrowser: config.sourceBrowser,
      siteStorage,
      targetName: directTargetName(target),
    });
    const payload = readChromiumProfile({
      browser: source,
      imports: config.imports || { cookies: true, history: false },
    });
    console.log(`Read ${payload.cookies.length} of ${payload.cookieStats.total} cookies (${payload.cookieStats.skipped} unavailable) and ${payload.history.length} history URLs from ${source}.`);
    const result = directImportToEmbeddedBrowser({
      target,
      cookies: payload.cookies,
      history: payload.history,
      sourceProfilePath: payload.profilePath,
      siteStorage,
      sourceCookieSkipped: payload.cookieStats.skipped,
    });
    console.log(directTargetSummary(result));
    return result;
  }
  if (!validChannelKey(config.channelKey)) throw new Error("Run setup --no-schedule and reload both extensions to enable encrypted transfers.");
  if (signal?.aborted) throw new Error("Transfer cancelled.");
  const broker = createBroker({
    token: config.token,
    port: config.port,
    imports: nativeTransferImports(config.imports),
    sourceBrowser: config.sourceBrowser || "brave",
    targetBrowser: config.targetBrowser || "codex",
    timeoutMs: seconds * 1000,
    transferOptions,
    onEvent(event) {
      if (event.type === "listening") {
        console.log(`Waiting for ${config.sourceBrowser || "brave"} and ${config.targetBrowser || "codex"} extensions on 127.0.0.1:${event.port}…`);
      } else if (event.type === "source") {
        console.log("Received an encrypted transfer envelope in memory.");
      } else if (event.type === "complete") {
        console.log(
          `Cookies: ${event.imported} imported, ${event.skipped} skipped, ${event.failed} failed. History: ${event.historyImported} imported, ${event.historySkipped} skipped, ${event.historyFailed} failed.`,
        );
      }
    },
  });
  const cancel = () => broker.cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    await broker.listen();
    const result = await broker.completion;
    console.log(`BCB_RECEIPT ${JSON.stringify({ protocolVersion: 2, ...result })}`);
    if (result.blocked) throw new Error(transferSummary(result));
    console.log(transferSummary(result));
    return result;
  } finally {
    signal?.removeEventListener("abort", cancel);
    broker.close();
  }
}

export function requireSecureRoute(source, target) {
  const capability = transferCapabilities(source, target);
  if (capability.status !== "supported") {
    throw new Error(`Protected transfer is unavailable for this route (${capability.blockReason}). Run capabilities for supported native integrations.`);
  }
  return capability;
}

export function nativeTransferImports(imports) {
  // Full site data is a remembered Codex-only choice, hidden for browser targets.
  return { cookies: imports?.cookies !== false, history: imports?.history === true };
}

export function requireClosedCodexSource({
  sourceBrowser,
  siteStorage,
  runningCheck = isChromiumBrowserRunning,
}) {
  return requireClosedDirectTargetSource({ sourceBrowser, siteStorage, runningCheck, targetName: "Codex" });
}

export function requireClosedDirectTargetSource({
  sourceBrowser,
  siteStorage,
  targetName,
  runningCheck = isChromiumBrowserRunning,
}) {
  const source = sourceBrowser || "brave";
  if (siteStorage && runningCheck({ browser: source })) {
    throw new Error(`Quit ${source} completely before importing full site data into ${targetName}.`);
  }
  return source;
}

function browserlessPreflight() {
  assertMacOS();
  const config = readConfig();
  const source = config.sourceBrowser || "brave";
  if (source === "comet" || source === "brave-beta") {
    throw new Error(`${source === "comet" ? "Comet" : "Brave Beta"} is not supported by Browserless profile capture yet.`);
  }
  const local = readChromiumProfile({ browser: source, imports: { cookies: false, history: false } });
  const assessment = inspectBrowserlessProfile({ profilePath: local.profilePath });
  console.log(JSON.stringify({ browser: source, profileName: local.profileName, ...assessment }));
  return assessment;
}

function emitBrowserlessProgress(event) {
  console.log(`BCB_PROGRESS ${JSON.stringify(event)}`);
}

export function directCodexSummary(result) {
  return directTargetSummary({ ...result, targetName: "Codex" });
}

export function directTargetSummary(result) {
  const targetName = result.targetName || "embedded browser";
  const imported = result.imported + result.historyImported;
  const skipped = result.skipped + result.historySkipped;
  const failures = result.failed + result.historyFailed;
  const unavailable = result.sourceCookieSkipped || 0;
  const siteStorage = result.siteStorageImported > 0
    ? ` Full site data: ${result.siteStorageImported} storage area${result.siteStorageImported === 1 ? "" : "s"} replaced from the source profile.`
    : "";
  const backupWarning = result.backupCleanupWarning ? ` ${result.backupCleanupWarning}` : "";
  if (failures > 0 || unavailable > 0 || backupWarning) {
    const sourceNote = unavailable > 0 ? ` ${unavailable} source cookie${unavailable === 1 ? " was" : "s were"} unreadable or unsupported.` : "";
    return `Direct ${targetName} sync completed with warnings: ${imported} imported, ${skipped} skipped, ${failures} failed.${sourceNote}${siteStorage}${backupWarning} Backup: ${result.backupPath}`;
  }
  return `Direct ${targetName} sync complete: ${imported} imported and ${skipped} skipped.${siteStorage} Reopen ${targetName} to use the updated sessions. Backup: ${result.backupPath}`;
}

export function transferSummary(result) {
  if (result.blocked && result.reasons?.target_store_unavailable) {
    return "Destination cookie store unavailable. Check --target-store and browser permissions. No cookie or history writes were attempted.";
  }
  if (result.blocked) return `Transfer blocked before writing: ${result.unsupported} unsupported cookies. No cookie or history writes were attempted.`;
  if (result.dryRun) return `Preview complete: ${result.planned} cookies and ${result.historyPlanned} history URLs are compatible; no writes were attempted.`;
  const failures = result.failed + result.historyFailed;
  const imported = result.imported + result.historyImported;
  const skipped = result.skipped + result.historySkipped;
  return failures > 0
    ? `Partially synced: ${imported} imported, ${skipped} skipped, ${failures} failed. Reload the destination extension and try again.`
    : `Transfer complete: ${imported} imported and ${skipped} skipped.`;
}

function doctor() {
  const home = os.homedir();
  const brave = existing(braveCookiePaths(home));
  const codex = existing(codexCookiePaths(home));
  const cursor = existing(cursorCookiePaths(home));
  console.log(`Platform: ${process.platform} ${process.arch}`);
  console.log(`Node: ${process.version}`);
  console.log(`Configuration: ${status(configPath(home))}`);
  const config = fs.existsSync(configPath(home)) ? readConfig(home) : null;
  const source = config?.sourceBrowser || "brave";
  const target = config?.targetBrowser || "codex";
  console.log(`Selected source: ${source}`);
  console.log(`Selected target: ${target}`);
  console.log(`Source extension: ${status(installedExtensionDir(home, source))}`);
  console.log(
    isDirectTarget(target)
      ? `Target integration: direct local ${directTargetName(target)} browser merge (${directTargetName(target)} must be closed)`
      : target === "browserless"
        ? `Target integration: optional Browserless cloud upload (${config?.browserless?.region || "sfo"}); manual only`
        : target === "grok-bot"
          ? "Target integration: encrypted Grok Bot transfer file (.bcbx); manual only"
      : `Target extension: ${status(installedExtensionDir(home, target))}`,
  );
  console.log(`Daily schedule: ${status(launchAgentPath(home))}`);
  console.log(`Sync at login: ${status(loginSyncLaunchAgentPath(home))}`);
  console.log(`Open app at login: ${status(appLoginLaunchAgentPath(home))}`);
  console.log(`Desktop app: ${status(installedAppPath(home))}`);
  console.log(`Brave cookie stores detected: ${brave.length}`);
  console.log(`Codex cookie stores detected: ${codex.length}`);
  console.log(`Cursor browser cookie stores detected: ${cursor.length}`);
  for (const file of brave) console.log(`  Brave: ${file}`);
  for (const file of codex) console.log(`  Codex: ${file}`);
  for (const file of cursor) console.log(`  Cursor: ${file}`);
  console.log(`Source cookie store access: ${describeSourceCookieAccess(source, home)}`);
  console.log("No cookie names, domains, values, or encryption keys were read.");
}

export function describeSourceCookieAccess(source, home, probe = probeCookieDatabaseAccess) {
  let access;
  try {
    access = probe({ browser: source, home });
  } catch (error) {
    return `unknown (${error.message})`;
  }
  if (!access.exists) return "not found";
  if (access.readable) return `readable (${access.databasePath})`;
  if (access.permissionDenied) {
    return `denied by macOS (${access.reason}) — grant Full Disk Access to Browser Cookie Bridge in System Settings › Privacy & Security, then quit and reopen the app`;
  }
  return `unreadable (${access.reason})`;
}

function enableLoginSync() {
  assertMacOS();
  const runtime = installRuntime();
  if (!fs.existsSync(configPath())) installConfig({ hour: 9, minute: 0 });
  const plist = installLoginSync({
    cliPath: path.join(runtime, "bin", "brave-codex-cookie-sync.js"),
  });
  console.log(`Login sync enabled: ${plist}`);
  const config = readConfig();
  console.log(isDirectTarget(config.targetBrowser)
    ? `A sync starts when you sign in and updates ${directTargetName(config.targetBrowser)} only when it is closed.`
    : config.targetBrowser === "browserless"
      ? "Browserless uploads remain manual-only; login sync will not send data to the cloud."
      : config.targetBrowser === "grok-bot"
        ? "Grok Bot transfer files remain manual-only; login sync will not create cloud bundles."
    : "A sync starts when you sign in and waits up to five minutes for both browser extensions.");
}

function disableLoginSync() {
  console.log(removeLoginSync() ? "Login sync disabled." : "Login sync was not enabled.");
}

function setAppLogin(enabled) {
  assertMacOS();
  const existing = readConfig();
  updatePreferences({
    sourceBrowser: existing.sourceBrowser || "brave",
    targetBrowser: existing.targetBrowser || "codex",
    cookies: existing.imports?.cookies !== false,
    history: existing.imports?.history === true,
    menuBar: existing.ui?.menuBar === true,
    openAtLogin: enabled,
    autoCheckUpdates: existing.ui?.autoCheckUpdates !== false,
    autoRestartCodex: existing.ui?.autoRestartCodex === true,
    browserlessProfileName: existing.browserless?.profileName,
    browserlessRegion: existing.browserless?.region,
    browserlessOnlyDomains: existing.browserless?.onlyDomains,
    grokBotOnlyDomains: existing.grokBot?.onlyDomains,
  });
  if (enabled) {
    const appPath = installedAppPath();
    if (!fs.existsSync(appPath)) throw new Error("Desktop app is not installed. Run install-app first.");
    console.log(`App login enabled: ${installAppLogin({ appPath })}`);
  } else {
    removeAppLogin();
    console.log("App login disabled.");
  }
}

function remove() {
  console.log(removeSchedule() ? "Daily schedule removed." : "No daily schedule was installed.");
}

function isDirectTarget(target) {
  return target === "codex" || target === "cursor";
}

function directTargetName(target) {
  return target === "cursor" ? "Cursor" : "Codex";
}

function assertMacOS() {
  if (process.platform !== "darwin") throw new Error("This release supports macOS only.");
}

function integerFlag(args, name, fallback, minimum, maximum) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  const value = Number(args[index + 1]);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function booleanFlag(args, name, fallback) {
  const value = stringFlag(args, name);
  if (value === undefined) return fallback;
  if (!["on", "off"].includes(value)) throw new Error(`${name} must be on or off`);
  return value === "on";
}

function stringFlag(args, name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  if (name === "--source" && !SOURCE_BROWSERS.includes(value)) {
    throw new Error(`${name} must be one of: ${SOURCE_BROWSERS.join(", ")}`);
  }
  if (name === "--target" && !TARGET_BROWSERS.includes(value)) {
    throw new Error(`${name} must be one of: ${TARGET_BROWSERS.join(", ")}`);
  }
  return value;
}

function optionalStringFlag(args, name, fallback) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : (args[index + 1] ?? "");
}

function existing(paths) {
  return paths.filter((candidate) => fs.existsSync(candidate));
}

function status(candidate) {
  return fs.existsSync(candidate) ? candidate : "not installed";
}

function pad(value) {
  return String(value).padStart(2, "0");
}
