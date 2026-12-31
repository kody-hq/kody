import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  openUrl
} from "./chunk-ET7TFWXH.js";
import {
  loadCredentials
} from "./chunk-XC3KBVEO.js";
import {
  defaultApiUrl,
  defaultMcpUrl
} from "./chunk-G3ETQIRG.js";

// src/desktop-auth.ts
async function requestDesktopGrant({
  challenge,
  origin = new URL(defaultMcpUrl).origin,
  fetchFn = fetch
}) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge))
    throw new Error("Invalid challenge.");
  const target = new URL(origin);
  const production = target.origin === new URL(defaultMcpUrl).origin;
  if (!production && !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname))
    throw new Error("Invalid desktop sign-in origin.");
  const mcpUrl = new URL("/mcp", target).href;
  const apiUrl = production ? defaultApiUrl : target.origin;
  const credentials = loadCredentials(mcpUrl, void 0, void 0, { apiUrl });
  if (!credentials?.accessToken.startsWith("kody_at_") || credentials.oidc || new URL(credentials.authorizationServerUrl).origin !== target.origin)
    throw new Error("Sign in interactively with the Kody CLI first.");
  const response = await fetchFn(new URL("/desktop/cli-grant", target), {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${credentials.accessToken}`
    },
    body: JSON.stringify({ challenge }),
    signal: AbortSignal.timeout(15e3)
  });
  if (!response.ok)
    throw new Error("The saved CLI login cannot sign in to Kody desktop.");
  const { code } = await response.json();
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code))
    throw new Error("Invalid desktop sign-in grant.");
  return code;
}
async function openDesktopApproval(value) {
  const origin = new URL(value).origin;
  if (origin !== new URL(defaultMcpUrl).origin) return openUrl(value);
  const link = `kody://cli-login/${Buffer.from(value).toString("base64url")}`;
  return await openUrl(link) || await openUrl(value);
}

export {
  requestDesktopGrant,
  openDesktopApproval
};
