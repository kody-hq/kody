import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/redact.ts
var secretPattern = /(access_token|refresh_token|client_secret|authorization)["']?\s*[:=]\s*["']?[^\s"',}]+/gi;
var kodySecretPattern = /\bkody_(?:at|bc)_[A-Za-z0-9_-]+\b/g;
function redact(value) {
  return value.replace(secretPattern, "$1=[redacted]").replace(kodySecretPattern, "kody_[redacted]");
}
function redactError(error) {
  if (error instanceof Error) {
    error.message = redact(error.message);
    return error;
  }
  return new Error(redact(String(error)));
}

export {
  redact,
  redactError
};
