import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  deleteStoredApiToken,
  loadStoredApiToken
} from "./chunk-TYQE62CS.js";
import {
  hasCredentialAccountSelection,
  loadCredentials,
  saveCredentials
} from "./chunk-XC3KBVEO.js";
import {
  apiTokenEnvVar,
  defaultApiUrl,
  defaultMcpUrl
} from "./chunk-G3ETQIRG.js";

// src/cli-credential.ts
var precedence = [
  "token-flag",
  "env",
  "login"
];
function loadCandidate(source, input) {
  try {
    if (source === "token-flag") {
      const flag = input.tokenValues?.token?.trim();
      return { candidate: flag ? { source, token: flag } : null };
    }
    if (source === "env") {
      const value = (input.env ?? process.env)[apiTokenEnvVar]?.trim();
      return { candidate: value ? { source, token: value } : null };
    }
    const mcpUrl = input.mcpUrl || defaultMcpUrl;
    const desktop = (input.env ?? process.env).KODY_CREDENTIAL_SOURCE === "login";
    const login = input.loadLogin ? input.loadLogin(mcpUrl, input.org) : loadCredentials(mcpUrl, input.loginBackend, void 0, {
      org: input.org,
      allowUserOwnedFallback: !desktop,
      ...input.apiUrl ? { apiUrl: input.apiUrl } : {}
    });
    const saved = login ?? (desktop || hasCredentialAccountSelection() || input.org ? null : adoptLegacyStoredApiToken(input, mcpUrl));
    return { candidate: saved ? { source, token: null, login: saved } : null };
  } catch (error) {
    return { candidate: null, error };
  }
}
function adoptLegacyStoredApiToken(input, mcpUrl) {
  const apiUrl = input.apiUrl || defaultApiUrl;
  const legacy = (input.loadApiToken ?? loadStoredApiToken)(
    apiUrl,
    input.apiTokenBackend,
    input.apiTokenResolution
  );
  if (!legacy) return null;
  const adopted = storedCredentialsFromApiToken({
    mcpUrl,
    token: legacy.token,
    expiresAt: legacy.expiresAt ? Date.parse(legacy.expiresAt) : void 0,
    scopes: legacy.scopes ?? [],
    apiUrl
  });
  try {
    ;
    (input.saveLogin ?? saveCredentials)(
      adopted,
      input.loginBackend,
      void 0,
      {
        apiUrl
      }
    );
    (input.deleteApiToken ?? deleteStoredApiToken)(
      apiUrl,
      input.apiTokenBackend,
      input.apiTokenResolution
    );
  } catch {
  }
  return adopted;
}
function storedCredentialsFromApiToken(input) {
  const issuer = new URL(input.mcpUrl).origin;
  return {
    version: 1,
    mcpUrl: input.mcpUrl,
    ...input.org ? { org: input.org } : {},
    resource: input.mcpUrl,
    authorizationServerUrl: issuer,
    clientId: new URL("/oauth/cli-client-metadata.json", issuer).href,
    accessToken: input.token,
    tokenType: "bearer",
    ...input.expiresAt !== void 0 && Number.isFinite(input.expiresAt) ? { expiresAt: input.expiresAt } : {},
    scope: input.scopes.join(" "),
    ...input.apiUrl ? { apiUrl: new URL(input.apiUrl).origin } : {},
    ...input.orgBinding ? { orgBinding: input.orgBinding } : {}
  };
}
var activeCredential = null;
function resolveCliCredential(input = {}) {
  const purpose = input.purpose ?? "call";
  const source = (input.env ?? process.env).KODY_CREDENTIAL_SOURCE;
  if (source && source !== "login")
    throw new Error("KODY_CREDENTIAL_SOURCE must be login when set.");
  let picked = null;
  const shadowed = [];
  for (const candidateSource of source === "login" || hasCredentialAccountSelection() ? ["login"] : precedence) {
    const loaded = loadCandidate(candidateSource, input);
    if (loaded.error !== void 0 && !picked) throw loaded.error;
    if (!loaded.candidate) continue;
    if (picked) shadowed.push(loaded.candidate);
    else picked = loaded.candidate;
  }
  if (!picked) return null;
  const credential = { ...picked, purpose, shadowed };
  activeCredential = credential;
  return credential;
}
function activeCliCredential() {
  return activeCredential;
}
function resetActiveCliCredential() {
  activeCredential = null;
}
function noteActiveLoginCredential(input) {
  if (activeCredential?.source === "login") {
    activeCredential = { ...activeCredential, login: input.login };
    return;
  }
  activeCredential = {
    source: "login",
    token: null,
    login: input.login,
    purpose: input.purpose ?? "call",
    shadowed: []
  };
}
function describeCliCredential(candidate) {
  switch (candidate.source) {
    case "token-flag":
      return "--token";
    case "env":
      return apiTokenEnvVar;
    case "login":
      return candidate.login?.org ? `saved CLI credential (org ${candidate.login.org})` : "saved CLI credential";
  }
}
var callPurposeCommands = "api, package, execute, context, daemon, dev, search, cloud execute, and git";
var sessionPurposeCommands = callPurposeCommands;
var resignInHint = "Run `kody login` (agents on Kody MCP: call cliCredentialBootstrap with no scopes and run the returned cli_command) to save a credential with every scope your org role allows.";
function credentialUsedNote(input) {
  const { credential } = input;
  if (!credential) return null;
  const used = `Credential used: ${describeCliCredential(credential)}.`;
  if (credential.source === "env" || credential.source === "token-flag") {
    return `${used} It wins over the saved CLI credential; mint a token with the missing scope (tokenCreate) and update ${credential.source === "env" ? apiTokenEnvVar : "--token"}, or unset it to use the saved credential.`;
  }
  return `${used} Your org role must grant the scope. If this credential was minted with a narrower --scopes list, ${resignInHint}`;
}
var SavedCredentialExpiredError = class extends Error {
  constructor(login) {
    const at = login.expiresAt ? ` at ${new Date(login.expiresAt).toISOString()}` : "";
    super(
      `The ${describeCliCredential({ source: "login", token: null, login })} expired${at} and has no refresh token. ${resignInHint}`
    );
    this.name = "SavedCredentialExpiredError";
  }
};
function credentialRejectedNote(input) {
  const { credential } = input;
  if (!credential) return null;
  const used = `Credential used: ${describeCliCredential(credential)}.`;
  if (credential.source === "token-flag" || credential.source === "env") {
    const name = credential.source === "env" ? apiTokenEnvVar : "--token";
    return `${used} ${name} wins over the saved CLI credential; unset or replace ${name} before retrying, or mint a fresh token (agents: cliCredentialBootstrap then run the returned cli_command; CI: tokenCreate) and update that value. Humans: \`kody login\` saves a fresh credential.`;
  }
  return `${used} ${resignInHint}`;
}

export {
  storedCredentialsFromApiToken,
  resolveCliCredential,
  activeCliCredential,
  resetActiveCliCredential,
  noteActiveLoginCredential,
  describeCliCredential,
  callPurposeCommands,
  sessionPurposeCommands,
  credentialUsedNote,
  SavedCredentialExpiredError,
  credentialRejectedNote
};
