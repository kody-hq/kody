import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  notAuthenticatedMessage
} from "./chunk-BVPGVMHT.js";
import {
  SavedCredentialExpiredError,
  noteActiveLoginCredential,
  resolveCliCredential
} from "./chunk-SDKCMUIB.js";
import {
  defaultApiUrl,
  defaultMcpUrl,
  expectedPairedApiOrigin,
  isPairedApiUrl
} from "./chunk-G3ETQIRG.js";

// src/local-execute-auth.ts
function urlOriginOrValue(value) {
  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
}
async function resolveLocalExecuteBearer(input) {
  const credential = resolveCliCredential({
    tokenValues: input.tokenValues,
    env: input.env,
    apiUrl: input.apiUrl,
    mcpUrl: input.mcpUrl,
    ...input.org ? { org: input.org } : {},
    ...input.loadApiToken ? { loadApiToken: input.loadApiToken } : {},
    ...input.apiTokenBackend ? { apiTokenBackend: input.apiTokenBackend } : {},
    ...input.apiTokenResolution ? { apiTokenResolution: input.apiTokenResolution } : {},
    ...input.backend ? { loginBackend: input.backend } : {}
  });
  if (credential?.token) return credential.token;
  const apiUrl = input.apiUrl ?? defaultApiUrl;
  const mcpUrl = input.mcpUrl ?? defaultMcpUrl;
  const saved = credential?.login;
  const savedForThisApi = saved?.apiUrl !== void 0 && saved.apiUrl === urlOriginOrValue(apiUrl);
  if (saved && savedForThisApi && saved.accessToken.startsWith("kody_at_") && (saved.expiresAt === void 0 || saved.expiresAt > (input.now ?? Date.now()) + 6e4)) {
    return saved.accessToken;
  }
  if (!savedForThisApi && !isPairedApiUrl(apiUrl, mcpUrl)) {
    const apiOrigin = urlOriginOrValue(apiUrl);
    const mcpOrigin = urlOriginOrValue(mcpUrl);
    throw new Error(
      `kody login credentials for ${mcpOrigin} are only sent to ${expectedPairedApiOrigin(mcpUrl)}. For ${apiOrigin}, run \`kody auth bootstrap --code \u2026 --api-url ${apiOrigin}\` or set KODY_API_TOKEN.`
    );
  }
  const ensure = input.ensureCredentials ?? (await import("./auth-7WPISLCY.js")).ensureFreshCredentials;
  try {
    const credentials = await ensure({
      mcpUrl: input.mcpUrl,
      apiUrl: input.apiUrl,
      org: input.org,
      allowUserOwnedFallback: (input.env ?? process.env).KODY_CREDENTIAL_SOURCE !== "login",
      backend: input.backend,
      fetchFn: input.fetchFn,
      now: input.now
    });
    noteActiveLoginCredential({ login: credentials });
    return credentials.accessToken;
  } catch (error) {
    if (error instanceof SavedCredentialExpiredError || error instanceof Error && error.message.startsWith('No login stored for org "')) {
      throw error;
    }
    throw new Error(notAuthenticatedMessage(input.purpose ?? "Local execute"));
  }
}

export {
  resolveLocalExecuteBearer
};
