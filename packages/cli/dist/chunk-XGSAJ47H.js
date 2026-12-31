import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/network-error.ts
import {
  getDefaultAutoSelectFamilyAttemptTimeout,
  isIP,
  setDefaultAutoSelectFamilyAttemptTimeout
} from "node:net";
var defaultAutoSelectFamilyAttemptTimeoutMs = 2500;
var explicitAutoSelectFamilyTimeoutPattern = /^--network[-_]family[-_]autoselection[-_]attempt[-_]timeout(?:=|$)/;
function hasExplicitAutoSelectFamilyTimeoutFlag(env = process.env) {
  const tokens = (env.NODE_OPTIONS ?? "").trim().split(/\s+/).filter(Boolean);
  return tokens.some((rawToken) => {
    const token = rawToken.replace(/^['"]+|['"]+$/g, "");
    return explicitAutoSelectFamilyTimeoutPattern.test(token);
  });
}
function configureDefaultAutoSelectFamilyAttemptTimeout(env = process.env) {
  const current = getDefaultAutoSelectFamilyAttemptTimeout();
  if (hasExplicitAutoSelectFamilyTimeoutFlag(env)) return current;
  if (current < defaultAutoSelectFamilyAttemptTimeoutMs) {
    setDefaultAutoSelectFamilyAttemptTimeout(
      defaultAutoSelectFamilyAttemptTimeoutMs
    );
  }
  return getDefaultAutoSelectFamilyAttemptTimeout();
}
function formatConnectTimeoutMessage(timeoutMs, pathname, attemptedAddresses = []) {
  if (attemptedAddresses.length === 0) {
    return `Kody API did not connect within ${timeoutMs}ms (${pathname}).`;
  }
  const tried = attemptedAddresses.map(({ address, family }) => `${address} (IPv${family})`).join(", ");
  return `Kody API did not connect within ${timeoutMs}ms (${pathname}; tried ${tried}).`;
}
var ConnectTimeoutError = class extends Error {
  attemptedAddresses;
  constructor(timeoutMs, pathname, attemptedAddresses = []) {
    super(formatConnectTimeoutMessage(timeoutMs, pathname, attemptedAddresses));
    this.name = "ConnectTimeoutError";
    this.attemptedAddresses = [...attemptedAddresses];
  }
};
var connectPhaseNetworkCodes = /* @__PURE__ */ new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH"
]);
var responseTimeoutNetworkCodes = /* @__PURE__ */ new Set([
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT"
]);
function isResponseTimeoutNetworkError(error) {
  const code = networkErrorCauseCode(error);
  return code != null && responseTimeoutNetworkCodes.has(code);
}
function networkErrorCauseCode(error) {
  for (const value of errorCauseChain(error)) {
    if (value && typeof value === "object" && "code" in value && typeof value.code === "string" && value.code.length > 0) {
      return value.code;
    }
  }
  return null;
}
function describeNetworkError(error) {
  if (!(error instanceof Error)) return String(error);
  const causeCode = networkErrorCauseCode(error);
  return causeCode ? `${error.message}: ${causeCode}` : error.message;
}
function isConnectTimeoutError(error) {
  if (networkErrorCauseCode(error) === "UND_ERR_CONNECT_TIMEOUT") return true;
  for (const value of errorCauseChain(error)) {
    if (value instanceof ConnectTimeoutError) return true;
    if (value instanceof Error && /did not connect within \d+ms/i.test(value.message)) {
      return true;
    }
  }
  return false;
}
function attemptedAddressesFromError(error) {
  const attempts = [];
  const seen = /* @__PURE__ */ new Set();
  const record = (address, family) => {
    if (family !== 4 && family !== 6) return;
    const key = `${family}:${address}`;
    if (seen.has(key)) return;
    seen.add(key);
    attempts.push({ address, family });
  };
  for (const value of errorCauseChain(error)) {
    if (value instanceof ConnectTimeoutError) {
      for (const entry of value.attemptedAddresses) {
        record(entry.address, entry.family);
      }
      continue;
    }
    if (value && typeof value === "object" && "errors" in value && Array.isArray(value.errors)) {
      for (const nested of value.errors) {
        if (nested && typeof nested === "object" && "address" in nested && typeof nested.address === "string") {
          record(nested.address, isIP(nested.address));
        }
      }
    }
  }
  return attempts;
}
function hasMixedAddressFamilies(attempts) {
  let hasV4 = false;
  let hasV6 = false;
  for (const attempt of attempts) {
    if (attempt.family === 4) hasV4 = true;
    if (attempt.family === 6) hasV6 = true;
    if (hasV4 && hasV6) return true;
  }
  return false;
}
function requestSentStatus(error) {
  const code = networkErrorCauseCode(error);
  if (code && connectPhaseNetworkCodes.has(code)) return false;
  if (isConnectTimeoutError(error)) return false;
  return "unknown";
}
function formatUnreachableApiMessage(input) {
  const reason = describeNetworkError(input.error);
  const sent = requestSentStatus(input.error);
  const mixedFamilyHint = hasMixedAddressFamilies(
    attemptedAddressesFromError(input.error)
  ) ? "Both IPv4 and IPv6 addresses were tried; if your network advertises IPv6 without routing it, check IPv6/IPv4 connectivity or set NODE_OPTIONS=--network-family-autoselection-attempt-timeout=5000 (or --no-network-family-autoselection). " : "";
  const networkHint = `${mixedFamilyHint}Check --api-url / KODY_API_URL and your network.`;
  if (isResponseTimeoutNetworkError(input.error)) {
    return `The Kody API at ${input.origin} accepted the request but sent no answer within the CLI's wait (${networkErrorCauseCode(input.error)}, about 5 minutes); the server may still be working. This is retryable: run read-only commands such as \`kody dev check\` again. For a write such as \`kody package publish\`, list recent runs with \`kody api workflowRunList\` first so you do not publish twice.`;
  }
  const base = `Could not reach the Kody API at ${input.origin} (${reason}).`;
  if (sent === false) {
    return `${base} The request was not sent. ${networkHint}`;
  }
  return `${base} The request may have been sent; outcome is unknown. If this was a write such as \`kody package publish\`, list recent runs with \`kody api workflowRunList\` (or MCP \`workflowRunList\`; pass \`workflow_id\` when known) before publishing again. ` + networkHint;
}
function errorCauseChain(error) {
  const chain = [];
  let current = error;
  const seen = /* @__PURE__ */ new Set();
  while (current != null && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    if (typeof current !== "object" || !("cause" in current)) break;
    current = current.cause;
  }
  return chain;
}

export {
  configureDefaultAutoSelectFamilyAttemptTimeout,
  ConnectTimeoutError,
  networkErrorCauseCode,
  describeNetworkError,
  isConnectTimeoutError,
  requestSentStatus,
  formatUnreachableApiMessage
};
