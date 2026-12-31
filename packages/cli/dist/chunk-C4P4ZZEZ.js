import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/publish-exit.ts
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function readPublishStatus(result) {
  if (!isRecord(result)) return null;
  return typeof result.status === "string" ? result.status : null;
}
function isPublishCliSuccessStatus(status) {
  return status === "published" || status === "already_published" || status === "dispatched" || status === "deduped";
}
function publishCliExitCode(result) {
  return isPublishCliSuccessStatus(readPublishStatus(result)) ? 0 : 1;
}
function publishDeduplicationMessage(result) {
  if (!isRecord(result) || result.status !== "deduped") return null;
  return typeof result.message === "string" ? result.message : null;
}
function failedCheckMessages(result) {
  const failed = result.failed_checks;
  if (!Array.isArray(failed)) return [];
  const messages = [];
  for (const check of failed) {
    if (!isRecord(check)) continue;
    const kind = typeof check.kind === "string" ? check.kind : "check";
    const message = typeof check.message === "string" && check.message.trim() ? check.message.trim() : null;
    messages.push(message ? `${kind}: ${message}` : kind);
  }
  return messages;
}
function withApprovalUrl(message, result) {
  const url = typeof result.approval_url === "string" ? result.approval_url.trim() : "";
  return url && !message.includes(url) ? `${message}
Approve: ${url}` : message;
}
function publishRefusalMessage(result) {
  const status = readPublishStatus(result);
  if (status === null) {
    return "Publish refused: response had no status.";
  }
  if (isRecord(result) && typeof result.message === "string") {
    const trimmed = result.message.trim();
    if (trimmed) return withApprovalUrl(trimmed, result);
  }
  if (status === "checks_failed" && isRecord(result)) {
    const details = failedCheckMessages(result);
    if (details.length > 0) {
      return `Publish checks failed.
${details.map((line) => `- ${line}`).join("\n")}`;
    }
    return "Publish checks failed.";
  }
  return `Publish refused (${status}).`;
}

export {
  publishCliExitCode,
  publishDeduplicationMessage,
  publishRefusalMessage
};
