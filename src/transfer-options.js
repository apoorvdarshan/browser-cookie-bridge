/** Parse only the user-selected scope. Never read browser data or configuration. */
export function parseTransferOptions(args) {
  const valueFlags = new Set(["--domains", "--source-store", "--target-store", "--timeout", "--output"]);
  const switches = new Set(["--dry-run", "--secure-only", "--allow-cloud-upload"]);
  for (let index = 0; index < args.length; index += 1) {
    if (valueFlags.has(args[index])) {
      if (!args[index + 1] || args[index + 1].startsWith("--")) throw new Error("A sync option is missing its value. See help.");
      index += 1;
    } else if (!switches.has(args[index])) {
      throw new Error("Unknown sync option. See help for supported scope flags.");
    }
  }
  const value = (flag) => {
    const index = args.indexOf(flag);
    if (index === -1) return undefined;
    if (args.lastIndexOf(flag) !== index || !args[index + 1] || args[index + 1].startsWith("--")) {
      throw new Error(`${flag} requires exactly one value.`);
    }
    return args[index + 1];
  };
  const rawDomains = value("--domains");
  const onlyDomains = rawDomains === undefined ? [] : rawDomains.split(",").map((item) => item.trim().toLowerCase());
  if (onlyDomains.length > 50 || onlyDomains.some((host) => !validDomain(host))) {
    throw new Error("--domains requires up to 50 hostnames, without URLs, ports, wildcards, or empty entries.");
  }
  const sourceStoreId = value("--source-store");
  const targetStoreId = value("--target-store");
  for (const store of [sourceStoreId, targetStoreId]) {
    if (store !== undefined && (store.length > 128 || /[\s\u0000-\u001f\u007f]/.test(store))) {
      throw new Error("Cookie store IDs must be nonempty identifiers without whitespace.");
    }
  }
  return { onlyDomains: [...new Set(onlyDomains)], sourceStoreId, targetStoreId, dryRun: args.includes("--dry-run") };
}

function validDomain(host) {
  if (!host || host.length > 253 || /[\s/\\@?#%]/.test(host) || host.endsWith(".")) return false;
  try {
    const url = new URL(`https://${host}/`);
    return url.hostname === host && !url.port && !url.username && !url.password
      && (host.startsWith("[") || host.split(".").every((part) => /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(part) && part.length <= 63));
  } catch {
    return false;
  }
}
