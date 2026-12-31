import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/defaults.ts
var defaultMcpUrl = "https://kody.codes/mcp";
var defaultApiUrl = "https://api.kody.codes";
var apiTokenEnvVar = "KODY_API_TOKEN";
var defaultScopes = ["openid", "profile", "email"];
var localExecuteScopes = [
  "app:execute",
  "app:read",
  "email:read",
  "email:send",
  "integration:read",
  "integration:use",
  "job:execute",
  "job:read",
  "memory:read",
  "org:execute",
  "package:execute",
  "package:read",
  "secret:use"
];
var keyringService = "kody.codes";
var loginTimeoutMs = 15 * 60 * 1e3;
var accessTokenSkewMs = 6e4;
var cliName = "@kodycodes/cli";
var oauthCallbackPort = 43742;
var cliClientIdMetadataPath = "/oauth/cli-client-metadata.json";
function cliClientMetadataUrl(mcpUrl) {
  return new URL(cliClientIdMetadataPath, mcpUrl).href;
}
function cliRedirectUrl(port = oauthCallbackPort) {
  return new URL(`http://127.0.0.1:${port}/callback`);
}
var onboardingPath = "/onboarding";
function onboardingUrl(mcpUrl) {
  return new URL(onboardingPath, mcpUrl).href;
}
var loopbackHosts = /* @__PURE__ */ new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
function tryParseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
function isWorkersDevHostname(hostname) {
  return hostname.endsWith(".workers.dev");
}
function isPairedApiUrl(apiUrl = defaultApiUrl, mcpUrl = defaultMcpUrl) {
  const api = tryParseUrl(apiUrl);
  const mcp = tryParseUrl(mcpUrl);
  if (!api || !mcp) return false;
  const apiIsLoopback = loopbackHosts.has(api.hostname.toLowerCase());
  const mcpIsLoopback = loopbackHosts.has(mcp.hostname.toLowerCase());
  if (apiIsLoopback && mcpIsLoopback) {
    return ["http:", "https:"].includes(api.protocol) && ["http:", "https:"].includes(mcp.protocol);
  }
  if (api.protocol !== "https:" || mcp.protocol !== "https:") return false;
  const apiIsWorkersDev = isWorkersDevHostname(api.hostname);
  const mcpIsWorkersDev = isWorkersDevHostname(mcp.hostname);
  if (apiIsWorkersDev || mcpIsWorkersDev) {
    if (!apiIsWorkersDev || !mcpIsWorkersDev) return false;
    const apiLabels = api.hostname.toLowerCase().split(".");
    const mcpLabels = mcp.hostname.toLowerCase().split(".");
    return apiLabels.length === mcpLabels.length && apiLabels.slice(1).join(".") === mcpLabels.slice(1).join(".") && apiLabels[0] === `${mcpLabels[0]}-api`;
  }
  return api.hostname.toLowerCase() === `api.${mcp.hostname.toLowerCase()}`;
}
function expectedPairedApiOrigin(mcpUrl) {
  const mcp = tryParseUrl(mcpUrl);
  if (!mcp) return "a paired API origin";
  if (loopbackHosts.has(mcp.hostname.toLowerCase())) {
    return "a loopback API origin";
  }
  const hostname = mcp.hostname.toLowerCase();
  if (isWorkersDevHostname(hostname)) {
    const labels = hostname.split(".");
    labels[0] = `${labels[0]}-api`;
    return `https://${labels.join(".")}`;
  }
  return `https://api.${hostname}`;
}

export {
  defaultMcpUrl,
  defaultApiUrl,
  apiTokenEnvVar,
  defaultScopes,
  localExecuteScopes,
  keyringService,
  loginTimeoutMs,
  accessTokenSkewMs,
  cliName,
  cliClientMetadataUrl,
  cliRedirectUrl,
  onboardingUrl,
  isPairedApiUrl,
  expectedPairedApiOrigin
};
