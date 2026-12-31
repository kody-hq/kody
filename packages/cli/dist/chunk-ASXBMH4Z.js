import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/node-engine.ts
var minimumNodeVersion = [22, 19, 0];
var minimumNodeLabel = minimumNodeVersion.slice(0, 2).join(".");
function assertNodeEngine(input, version = process.versions.node, options = {}) {
  const parsed = parseNodeVersion(version);
  if (parsed && compareVersions(parsed, minimumNodeVersion) >= 0) return;
  const reported = version.trim() || "unknown";
  throw new Error(
    `${input.command} needs Node.js ${minimumNodeLabel} or newer (this process is v${reported}). ${input.reason} Upgrade Node.js and retry.${options.alternative ? ` ${options.alternative}` : ""}`
  );
}
function unsupportedNodeMessage(input) {
  const parsed = parseNodeVersion(input.version);
  if (parsed && compareVersions(parsed, minimumNodeVersion) >= 0) return null;
  return `kody ${input.cliVersion} needs Node.js ${minimumNodeLabel} or newer, but ${input.nodePath} is v${input.version.trim() || "unknown"}. Install Node.js ${minimumNodeLabel} or newer, then run: kody daemon install`;
}
var localExecuteNodeEngine = {
  command: "Local execute",
  reason: "Local execute runs your module in workerd."
};
var appCheckNodeEngine = {
  command: "kody app check",
  reason: "The check runs Lighthouse 13."
};
function parseNodeVersion(version) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}
function compareVersions(a, b) {
  for (let index = 0; index < 3; index++) {
    const diff = a[index] - b[index];
    if (diff !== 0) return diff;
  }
  return 0;
}

export {
  assertNodeEngine,
  unsupportedNodeMessage,
  localExecuteNodeEngine,
  appCheckNodeEngine
};
