import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  storedCredentialsFromApiToken
} from "./chunk-SDKCMUIB.js";
import {
  readRateLimit
} from "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import {
  saveCredentials
} from "./chunk-XC3KBVEO.js";
import {
  defaultApiUrl,
  defaultMcpUrl
} from "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/oidc-exchange.ts
import { readFile } from "node:fs/promises";
var oidcTokenExchangeGrantType = "urn:ietf:params:oauth:grant-type:token-exchange";
var oidcJwtSubjectTokenType = "urn:ietf:params:oauth:token-type:jwt";
var githubRequestUrlEnv = "ACTIONS_ID_TOKEN_REQUEST_URL";
var githubRequestTokenEnv = "ACTIONS_ID_TOKEN_REQUEST_TOKEN";
var requestTimeoutMs = 15e3;
var OidcExchangeError = class extends Error {
  status;
  code;
  reason;
  constructor(message, options = {}) {
    super(message);
    this.name = "OidcExchangeError";
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.reason = options.reason ?? null;
  }
};
function oidcAudienceFor(input) {
  return `${new URL(input.mcpUrl ?? defaultMcpUrl).origin}/@${input.org}`;
}
function githubOidcAvailable(env = process.env) {
  return Boolean(env[githubRequestUrlEnv] && env[githubRequestTokenEnv]);
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
async function requestGithubOidcToken(input) {
  const env = input.env ?? process.env;
  const requestUrl = env[githubRequestUrlEnv];
  const requestToken = env[githubRequestTokenEnv];
  if (!requestUrl || !requestToken) {
    throw new OidcExchangeError(
      "GitHub Actions did not provide an OIDC token request. Add `permissions: id-token: write` to the workflow or job, or pass --token-env / --token-file."
    );
  }
  const url = new URL(requestUrl);
  url.searchParams.set("audience", input.audience);
  const response = await (input.fetchFn ?? fetch)(url, {
    headers: {
      Authorization: `Bearer ${requestToken}`,
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(requestTimeoutMs)
  });
  const body = await readJson(response);
  if (!response.ok || !isRecord(body) || typeof body.value !== "string") {
    throw new OidcExchangeError(
      `GitHub Actions refused the OIDC token request (HTTP ${String(response.status)}).`,
      { status: response.status }
    );
  }
  return body.value;
}
async function readOidcSubjectToken(input) {
  const env = input.env ?? process.env;
  if (input.source.kind === "github-actions") {
    return requestGithubOidcToken({
      audience: input.audience,
      env,
      ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
    });
  }
  const raw = input.source.kind === "env" ? env[input.source.name] : await readFile(input.source.path, "utf8");
  const token = raw?.trim();
  if (!token) {
    throw new OidcExchangeError(
      input.source.kind === "env" ? `Environment variable ${input.source.name} is empty.` : `OIDC token file ${input.source.path} is empty.`
    );
  }
  return token;
}
async function exchangeOidcToken(input) {
  const url = new URL("/v1/oidc/token", input.apiUrl ?? defaultApiUrl);
  const response = await (input.fetchFn ?? fetch)(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      grant_type: oidcTokenExchangeGrantType,
      subject_token: input.subjectToken,
      subject_token_type: oidcJwtSubjectTokenType,
      org: input.org,
      profile: input.profile
    }),
    signal: AbortSignal.timeout(requestTimeoutMs)
  });
  const body = await readJson(response);
  if (!response.ok) {
    const error = isRecord(body) && isRecord(body.error) ? body.error : {};
    const details = isRecord(error.details) ? error.details : {};
    const code = typeof error.code === "string" ? error.code : null;
    const reason = typeof details.reason === "string" ? details.reason : null;
    const message = typeof error.message === "string" ? error.message : `HTTP ${String(response.status)}`;
    throw Object.assign(
      new OidcExchangeError(
        `Kody refused the OIDC token exchange${reason ? ` (${reason})` : ""}: ${message}`,
        { status: response.status, code, reason }
      ),
      { rateLimit: readRateLimit(response, body) }
    );
  }
  if (!isRecord(body) || typeof body.access_token !== "string" || typeof body.expires_at !== "string" || typeof body.token_id !== "string" || !isRecord(body.profile) || !isRecord(body.org)) {
    throw new OidcExchangeError(
      "Kody returned an unexpected exchange response."
    );
  }
  const expiresAt = Date.parse(body.expires_at);
  return {
    accessToken: body.access_token,
    tokenId: body.token_id,
    expiresAt,
    scopes: Array.isArray(body.scopes) ? body.scopes.filter(
      (scope) => typeof scope === "string"
    ) : [],
    profile: {
      id: String(body.profile.id),
      name: String(body.profile.name)
    },
    org: { slug: String(body.org.slug) },
    audience: typeof body.audience === "string" ? body.audience : ""
  };
}
async function authOidc(input) {
  const apiUrl = new URL(input.apiUrl ?? defaultApiUrl).origin;
  const mcpUrl = input.mcpUrl ?? defaultMcpUrl;
  const audience = input.audience ?? oidcAudienceFor({ mcpUrl, org: input.org });
  const subjectToken = await readOidcSubjectToken({
    source: input.source,
    audience,
    ...input.env ? { env: input.env } : {},
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
  });
  const result = await exchangeOidcToken({
    apiUrl,
    org: input.org,
    profile: input.profile,
    subjectToken,
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
  });
  const oidc = {
    profile: result.profile.id,
    apiUrl,
    source: input.source.kind === "github-actions" ? "github-actions" : "manual"
  };
  const credentials = {
    ...storedCredentialsFromApiToken({
      mcpUrl,
      token: result.accessToken,
      expiresAt: result.expiresAt,
      scopes: result.scopes,
      org: result.org.slug,
      apiUrl,
      orgBinding: "org"
    }),
    oidc
  };
  (input.save ?? saveCredentials)(credentials, input.backend, input.resolution);
  return { credentials, result };
}
async function reexchangeOidcCredentials(input) {
  const { credentials } = input;
  const oidc = credentials.oidc;
  if (!oidc || oidc.source !== "github-actions" || !credentials.org) return null;
  if (!githubOidcAvailable(input.env)) return null;
  const { credentials: next } = await authOidc({
    org: credentials.org,
    profile: oidc.profile,
    source: { kind: "github-actions" },
    apiUrl: oidc.apiUrl,
    mcpUrl: credentials.mcpUrl,
    ...input.env ? { env: input.env } : {},
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    ...input.backend ? { backend: input.backend } : {},
    ...input.resolution ? { resolution: input.resolution } : {},
    save: (value, backend, resolution) => saveCredentials(value, backend, resolution, { activate: false })
  });
  return next;
}
export {
  OidcExchangeError,
  authOidc,
  githubOidcAvailable,
  oidcAudienceFor,
  reexchangeOidcCredentials
};
