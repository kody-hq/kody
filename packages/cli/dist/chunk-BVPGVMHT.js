import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  activeCliCredential,
  credentialRejectedNote,
  credentialUsedNote
} from "./chunk-SDKCMUIB.js";
import {
  loadStoredApiToken
} from "./chunk-TYQE62CS.js";
import {
  apiTokenEnvVar,
  defaultApiUrl,
  localExecuteScopes
} from "./chunk-G3ETQIRG.js";

// src/api-token.ts
var shortAbsoluteLifetimeMs = 24 * 60 * 60 * 1e3;
var localExecuteOauthPlatformIssueUrl = "https://github.com/kody-hq/kody/issues/2812";
function readApiToken(values = {}, env = process.env) {
  const token = (values.token ?? env[apiTokenEnvVar] ?? "").trim();
  return token.length > 0 ? token : null;
}
function resolveScopedApiToken(input = {}) {
  const token = readApiToken(input.tokenValues, input.env);
  if (token) return token;
  const apiUrl = input.apiUrl || defaultApiUrl;
  const loadApi = input.loadApiToken ?? loadStoredApiToken;
  return loadApi(apiUrl, input.apiTokenBackend, input.apiTokenResolution)?.token ?? null;
}
function isScopedApiToken(token) {
  return token.startsWith("kody_at_");
}
function apiTokenMintInstructions() {
  return `For CI/headless only: mint with the Kody MCP \`api\` tool \`tokenCreate\` (include \`org:execute\` plus the capability scopes this command needs, e.g. \`package:execute\` / \`integration:read\`) and set ${apiTokenEnvVar} (prefer env over --token).`;
}
function notAuthenticatedGuidance() {
  return `If you are an agent connected to the Kody MCP server, call the MCP \`api\` tool with operationId \`cliCredentialBootstrap\` and no params (the \`kody login\` credential: every scope your role grants, 14-day idle TTL; \`lifetime: "short"\` has no refresh and expires mid-task in waiting loops) (not \`execute\`, which is refused) and run the returned \`cli_command\`; never ask a human to paste a token. Humans: run \`kody login\`. ` + apiTokenMintInstructions();
}
function notAuthenticatedMessage(purpose) {
  const head = purpose ? `${purpose}: not authenticated.` : "Not authenticated.";
  return `${head} ${notAuthenticatedGuidance()}`;
}
function rejectedApiTokenMessage(detail = "", credential = void 0) {
  const resolved = credential === void 0 ? activeCliCredential() : credential;
  const note = credentialRejectedNote({
    credential: resolved,
    lifetime: "short"
  });
  if (note) {
    return `Kody rejected the API token (expired, revoked, or malformed). ${note}` + detail;
  }
  return `Kody rejected the API token (expired, revoked, or malformed). ${notAuthenticatedGuidance()} If you set --token or ${apiTokenEnvVar}, unset or replace that rejected value before retrying so the stored bootstrap token or \`kody login\` session is used.` + detail;
}
function capabilityProxyForbiddenMessage(input) {
  const reason = input.serverMessage ? `: ${input.serverMessage}` : "";
  return `The API token is not allowed to use CapabilityProxy (${input.code ?? "forbidden"})${reason}.
Fix: ${notAuthenticatedGuidance()}`;
}
function inferCliTokenLifetimeAlias(stored, nowMs = Date.now()) {
  if (!stored) return "short";
  const absoluteMs = Date.parse(stored.maxExpiresAt ?? "") || Date.parse(stored.expiresAt ?? "");
  if (!Number.isFinite(absoluteMs)) return "short";
  return absoluteMs - nowMs > shortAbsoluteLifetimeMs ? "long" : "short";
}
function cliBootstrapLifetimeFlags(lifetime = "short") {
  return `--lifetime ${lifetime}`;
}
function cliBootstrapLifetimeMintFields(lifetime = "short") {
  return { lifetime };
}
function currentStoredTokenLifetimeAlias(apiUrl = defaultApiUrl, nowMs = Date.now(), loadApiToken = loadStoredApiToken) {
  return inferCliTokenLifetimeAlias(loadApiToken(apiUrl), nowMs);
}
function rejectedOauthBearerMessage() {
  return `Kody rejected the bearer from \`kody login\`: the Open API still accepts only scoped \`kody_at_\u2026\` API tokens on CapabilityProxy / package-graph (not MCP OAuth). See ${localExecuteOauthPlatformIssueUrl}. Until that lands, ${notAuthenticatedGuidance()}`;
}
function readInsufficientScopeDetails(body) {
  const details = isRecord(body) && isRecord(body.error) && isRecord(body.error.details) ? body.error.details : null;
  if (!details) return { requiredScope: null, mintScopes: null, denial: null };
  const requiredScope = readNonEmptyString(details.required_scope) ?? readNonEmptyString(details.required_permission) ?? readStringList(details.required_scopes)?.join(", ") ?? null;
  return {
    requiredScope,
    mintScopes: readStringList(details.mint_scopes),
    denial: readNonEmptyString(details.denial)
  };
}
function cliBootstrapScopesCommand(scopes, lifetimeFlags = "short") {
  const flags = lifetimeFlags === "short" || lifetimeFlags === "long" ? cliBootstrapLifetimeFlags(lifetimeFlags) : lifetimeFlags;
  return `npx @kodycodes/cli auth bootstrap ${flags} --scopes ${scopes.join(",")}`;
}
function cliBootstrapMintCall(scopes, lifetime = "short") {
  const fieldsRecord = lifetime === "short" || lifetime === "long" ? cliBootstrapLifetimeMintFields(lifetime) : lifetime;
  const fields = [
    ...Object.entries(fieldsRecord).map(
      ([key, value]) => `${key}: ${JSON.stringify(value)}`
    ),
    `scopes: [${scopes.map((scope) => JSON.stringify(scope)).join(", ")}]`
  ];
  return `cliCredentialBootstrap({ ${fields.join(", ")} })`;
}
var profileDenialCodes = /* @__PURE__ */ new Set(["profile_grant", "profile_inactive"]);
function profileDenialMessage(input) {
  const denial = readInsufficientScopeDetails(input.body).denial;
  const code = input.code && profileDenialCodes.has(input.code) ? input.code : input.code === "insufficient_scope" && denial && profileDenialCodes.has(denial) ? denial : null;
  if (!code) return null;
  const reason = input.serverMessage?.trim() || (code === "profile_inactive" ? "the profile this token acts as, or a parent profile, is revoked or expired." : "the profile this token acts as, or a parent profile, does not hold the required permission.");
  const fix = code === "profile_inactive" ? "A grant cannot revive a revoked or expired profile; use a token for an active profile." : "A new token alone cannot fix this; the person the profile acts for has to grant it to the profile.";
  return `Kody returned ${code}: ${reason} ${fix}`;
}
function insufficientScopeMessage(input) {
  if (input.denial && profileDenialCodes.has(input.denial)) {
    return profileDenialMessage({
      code: input.denial,
      body: null
    }) ?? "";
  }
  const message = baseInsufficientScopeMessage(input);
  if (input.denial === "missing_permission") return message;
  const note = credentialUsedNote({
    credential: input.credential === void 0 ? activeCliCredential() : input.credential,
    mintScopes: insufficientScopeMintScopes(input),
    lifetime: input.currentLifetime === "long" ? "long" : "short"
  });
  return note ? `${message} ${note}` : message;
}
function insufficientScopeMintScopes(input) {
  const required = input.requiredScope ?? null;
  if (!required) return null;
  const scopes = input.mintScopes && input.mintScopes.length > 0 ? [...input.mintScopes] : input.currentScopes && input.currentScopes.length > 0 ? [...input.currentScopes, ...required.split(/,\s*/)] : null;
  if (!scopes) return null;
  if (widensToLocalExecuteScopes(input)) scopes.push(...localExecuteScopes);
  return [...new Set(scopes)].sort();
}
function widensToLocalExecuteScopes(input) {
  if (!input.localExecute || !input.requiredScope) return false;
  const local = localExecuteScopes;
  return input.requiredScope.split(/,\s*/).every((scope) => local.includes(scope));
}
function baseInsufficientScopeMessage(input) {
  const required = input.requiredScope ?? null;
  const lifetime = input.currentLifetime === "long" || input.currentLifetime === "short" ? input.currentLifetime : "short";
  const lifetimeFlags = cliBootstrapLifetimeFlags(lifetime);
  const lifetimeMint = cliBootstrapLifetimeMintFields(lifetime);
  if (input.denial === "missing_permission") {
    return `Kody returned insufficient_scope: your org role does not grant ${required ? `"${required}"` : "the required permission"}. A new token cannot add it; an org Owner can grant it.`;
  }
  if (!required) {
    return `Kody returned insufficient_scope. Mint a token that includes the missing scope: run \`${cliBootstrapScopesCommand(["<scope>", "\u2026"], lifetimeFlags)}\` after \`kody login\`, or from Kody MCP call \`${cliBootstrapMintCall(["<scope>", "\u2026"], lifetimeMint)}\` and run its cli_command. Scopes replace the defaults, so list every scope you need. For CI/headless, mint with tokenCreate and pass --token or set ${apiTokenEnvVar}.`;
  }
  const mintScopes = insufficientScopeMintScopes(input);
  if (!mintScopes) {
    return `Kody returned insufficient_scope: this token is missing "${required}". Mint a token whose scopes include "${required}" plus the ones you already use (scopes replace the defaults): run \`${cliBootstrapScopesCommand(["<current scopes>", required], lifetimeFlags)}\` after \`kody login\`, or from Kody MCP call \`${cliBootstrapMintCall(["<current scopes>", required], lifetimeMint)}\` and run its cli_command. For CI/headless, mint with tokenCreate including "${required}" and pass --token or set ${apiTokenEnvVar}.`;
  }
  const localNote = widensToLocalExecuteScopes(input) ? " Local execute of saved packages needs the other local-execute scopes too, so this list adds them all at once." : "";
  return `Kody returned insufficient_scope: this token is missing "${required}".${localNote} Mint one that includes it: run \`${cliBootstrapScopesCommand(mintScopes, lifetimeFlags)}\` after \`kody login\`, or from Kody MCP call \`${cliBootstrapMintCall(mintScopes, lifetimeMint)}\` and run its cli_command. For CI/headless, mint with tokenCreate using those scopes and pass --token or set ${apiTokenEnvVar}.`;
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function readNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function readStringList(value) {
  if (!Array.isArray(value)) return null;
  const list = value.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean);
  return list.length > 0 ? list : null;
}
function featureDisabledMessage() {
  return "Kody returned feature_disabled: CapabilityProxy is not enabled for this Kody account (feature flag `local-execute`). Local execute and token-auth remote execute both stop here; minting another token does not bypass the flag. Browser `kody login` can still run cloud execute over MCP.";
}
function requireApiToken(values = {}, env = process.env, purpose = "this command", options = {}) {
  const token = resolveScopedApiToken({
    tokenValues: values,
    env,
    ...options
  });
  if (!token) throw new Error(notAuthenticatedMessage(purpose));
  return token;
}

export {
  readApiToken,
  resolveScopedApiToken,
  isScopedApiToken,
  notAuthenticatedMessage,
  rejectedApiTokenMessage,
  capabilityProxyForbiddenMessage,
  currentStoredTokenLifetimeAlias,
  rejectedOauthBearerMessage,
  readInsufficientScopeDetails,
  cliBootstrapMintCall,
  profileDenialMessage,
  insufficientScopeMessage,
  featureDisabledMessage,
  requireApiToken
};
