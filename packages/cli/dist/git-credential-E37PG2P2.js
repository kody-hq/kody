import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  ensureOpenApiCredentials
} from "./chunk-U2CE3RDE.js";
import "./chunk-YMQTU32J.js";
import {
  apiTokenNeedsRefresh,
  gitCredentialHostFromMcpUrl
} from "./chunk-MMKCVH7T.js";
import "./chunk-ET7TFWXH.js";
import "./chunk-AQ2ZTVLN.js";
import "./chunk-IA54KTZS.js";
import "./chunk-AVZBNYZ7.js";
import "./chunk-5ITO4A65.js";
import {
  isScopedApiToken
} from "./chunk-BVPGVMHT.js";
import "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import "./chunk-YONLTW2W.js";
import "./chunk-XGSAJ47H.js";
import "./chunk-DMQND47D.js";
import {
  hasCredentialAccountSelection,
  loadCredentials
} from "./chunk-XC3KBVEO.js";
import {
  apiTokenEnvVar,
  defaultApiUrl,
  defaultMcpUrl
} from "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/git-credential.ts
import { createInterface } from "node:readline";
function parseGitCredentialInput(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    switch (key) {
      case "protocol":
      case "host":
      case "path":
      case "username":
      case "password":
        out[key] = value;
        break;
      default:
        break;
    }
  }
  return out;
}
function formatGitCredentialOutput(input) {
  return `username=${input.username}
password=${input.password}
`;
}
function isKodyGitHttpsHost(input) {
  if (input.protocol && input.protocol !== "https") return false;
  if (!input.host) return false;
  return input.host.toLowerCase() === input.expectedHost.toLowerCase();
}
async function ensureGitApiToken(input) {
  const envToken = (input.env ?? process.env)[apiTokenEnvVar]?.trim();
  if (envToken && !hasCredentialAccountSelection() && (input.env ?? process.env).KODY_CREDENTIAL_SOURCE !== "login")
    return { token: envToken, refreshed: false };
  const mcpUrl = input.mcpUrl || defaultMcpUrl;
  const apiUrl = input.apiUrl || defaultApiUrl;
  const saved = (input.loadLogin ?? loadCredentials)(
    mcpUrl,
    input.backend,
    input.resolution,
    { apiUrl }
  );
  if (!saved) return null;
  const nowMs = input.nowMs ?? Date.now();
  if (isScopedApiToken(saved.accessToken) && !apiTokenNeedsRefresh(
    {
      expiresAt: saved.expiresAt === void 0 ? null : new Date(saved.expiresAt).toISOString()
    },
    nowMs
  )) {
    return { token: saved.accessToken, refreshed: false };
  }
  try {
    const fresh = await (input.refresh ?? ensureOpenApiCredentials)({
      mcpUrl,
      apiUrl: input.apiUrl || defaultApiUrl,
      backend: input.backend,
      resolution: input.resolution,
      now: nowMs
    });
    return { token: fresh.accessToken, refreshed: true };
  } catch {
    return isScopedApiToken(saved.accessToken) ? { token: saved.accessToken, refreshed: false } : null;
  }
}
async function handleGitCredential(input) {
  if (input.action === "store" || input.action === "erase") {
    return "";
  }
  if (input.action !== "get") {
    throw new Error(`Unknown git-credential action "${String(input.action)}".`);
  }
  const expectedHost = gitCredentialHostFromMcpUrl(
    input.mcpUrl || defaultMcpUrl
  );
  if (!isKodyGitHttpsHost({
    protocol: input.request.protocol,
    host: input.request.host,
    expectedHost
  })) {
    return "";
  }
  const ensured = await ensureGitApiToken({
    apiUrl: input.apiUrl,
    mcpUrl: input.mcpUrl,
    backend: input.backend,
    resolution: input.resolution,
    nowMs: input.nowMs,
    ...input.env ? { env: input.env } : {},
    ...input.loadLogin ? { loadLogin: input.loadLogin } : {},
    ...input.refresh ? { refresh: input.refresh } : {}
  });
  if (!ensured?.token) {
    return "";
  }
  return formatGitCredentialOutput({
    username: "x",
    password: ensured.token
  });
}
function parseGitCredentialAction(argv) {
  const action = argv[0];
  if (action === "get" || action === "store" || action === "erase")
    return action;
  throw new Error(
    "Usage: kody git-credential <get|store|erase>\n(Git invokes this as a credential helper; see `kody auth setup-git`.)"
  );
}
async function readGitCredentialStdin(stdin = process.stdin) {
  if ("isTTY" in stdin && stdin.isTTY) return "";
  const chunks = [];
  const rl = createInterface({ input: stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    chunks.push(line);
  }
  return chunks.join("\n");
}
export {
  ensureGitApiToken,
  formatGitCredentialOutput,
  handleGitCredential,
  isKodyGitHttpsHost,
  parseGitCredentialAction,
  parseGitCredentialInput,
  readGitCredentialStdin
};
