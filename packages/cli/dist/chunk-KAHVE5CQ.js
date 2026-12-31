import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/rate-limit.ts
function readRateLimit(response, body) {
  if (response.status !== 429) return void 0;
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const details = error && isRecord(error.details) ? error.details : {};
  const retryAfter = readRetryAfterSeconds(response.headers.get("retry-after")) ?? readSeconds(details.retry_after_seconds) ?? readSeconds(details.retryAfterSeconds);
  const windowSeconds = typeof details.window_seconds === "number" ? details.window_seconds : typeof details.windowSeconds === "number" ? details.windowSeconds : null;
  const rateLimit = {
    ...retryAfter === null ? {} : { retry_after_seconds: retryAfter },
    ...typeof details.scope === "string" ? { scope: details.scope } : {},
    ...typeof details.limit === "number" ? { limit: details.limit } : {},
    ...windowSeconds === null ? {} : { window_seconds: windowSeconds }
  };
  return Object.keys(rateLimit).length > 0 ? rateLimit : void 0;
}
function rateLimitOf(error) {
  return error?.rateLimit;
}
function readRetryAfterSeconds(value) {
  if (value === null) return null;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : null;
  }
  const [, day] = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.exec(
    value
  ) ?? /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT$/.exec(
    value
  ) ?? /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}| [1-9]) \d{2}:\d{2}:\d{2} \d{4}$/.exec(
    value
  ) ?? [];
  if (!day) return null;
  const at = Date.parse(value.endsWith(" GMT") ? value : `${value} GMT`);
  if (Number.isNaN(at) || new Date(at).getUTCDate() !== Number(day)) return null;
  return Math.max(0, Math.ceil((at - Date.now()) / 1e3));
}
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function readSeconds(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.ceil(value) : null;
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export {
  readRateLimit,
  rateLimitOf,
  readRetryAfterSeconds,
  parseJson
};
