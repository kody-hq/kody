import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// ../shared/src/api-token-format.ts
var apiTokenPrefix = "kody_at_";
var apiTokenSearchPattern = /kody_at_[a-z0-9]{20}_[A-Za-z0-9_-]{43}/g;
var cliBootstrapCodeSearchPattern = /kody_bc_[a-z0-9]{16}_[A-Za-z0-9_-]{32}/g;
var packageGitRemoteCredentialSearchPattern = /kody_gr1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
function redactApiTokens(value) {
  return value.replace(apiTokenSearchPattern, `${apiTokenPrefix}[redacted]`);
}
function redactKodyCredentials(value) {
  return redactApiTokens(value).replace(cliBootstrapCodeSearchPattern, "kody_bc_[redacted]").replace(packageGitRemoteCredentialSearchPattern, "kody_gr1.[redacted]");
}

export {
  redactKodyCredentials
};
