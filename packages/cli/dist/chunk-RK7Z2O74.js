import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  resolveExecuteInvokeCode
} from "./chunk-C5IMDLY7.js";
import {
  openApiRequest
} from "./chunk-AVZBNYZ7.js";
import {
  assertTokenSafeApiUrl
} from "./chunk-5ITO4A65.js";

// src/remote-execute.ts
function listFlag(value) {
  return typeof value === "string" ? value.split(",").map((entry) => entry.trim()).filter(Boolean) : [];
}
function executeRoutingFromFlags(values) {
  const routing = {};
  if (typeof values.context === "string" && values.context.trim()) {
    routing.context = values.context.trim();
  }
  if (values.fallback !== void 0) {
    if (values.fallback !== "chain") {
      throw new Error('--fallback only accepts "chain".');
    }
    routing.fallback = "chain";
  }
  const requires = listFlag(values.requires);
  if (requires.length) routing.requires = requires;
  const chain = listFlag(values.chain);
  if (chain.length) routing.chain = chain;
  return Object.keys(routing).length ? routing : void 0;
}
async function runRemoteExecuteWithToken(input) {
  assertTokenSafeApiUrl(input.apiUrl);
  const body = {};
  body.code = resolveRemoteExecuteCode({ code: input.code });
  if (input.params !== void 0) body.params = input.params;
  if (input.conversationId !== void 0)
    body.conversationId = input.conversationId;
  if (input.credentials !== void 0) body.credentials = input.credentials;
  if (input.routing) Object.assign(body, input.routing);
  const payload = await openApiRequest({
    token: input.token,
    apiUrl: input.apiUrl,
    fetchFn: input.fetchFn,
    ...input.org ? { org: input.org } : {},
    method: "POST",
    path: "v1/execute",
    body
  });
  return toolResultFromExecuteBody(payload);
}
function toolResultFromExecuteBody(payload) {
  if (payload && typeof payload === "object" && !Array.isArray(payload) && "content" in payload && Array.isArray(payload.content)) {
    const record = payload;
    return {
      content: record.content,
      structuredContent: record.structuredContent,
      isError: record.isError === true
    };
  }
  return formatExecuteCapabilityResult(payload);
}
function resolveRemoteExecuteCode(input) {
  const code = input.code?.trim() ? input.code : void 0;
  const invoke = input.invoke?.trim() ? input.invoke : void 0;
  if (code && invoke) {
    throw new Error(
      "--invoke cannot be combined with --code, --file, or a module string."
    );
  }
  if (invoke) return resolveExecuteInvokeCode(invoke);
  if (code) return code;
  throw new Error("Provide --invoke, --code, --file, or a module string.");
}
function formatExecuteCapabilityResult(payload) {
  const record = isRecord(payload) ? payload : null;
  if (!record) {
    const text2 = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) ?? "undefined";
    return {
      content: [{ type: "text", text: text2 }],
      structuredContent: { result: payload },
      isError: false
    };
  }
  const ok = record.ok !== false && typeof record.error !== "string";
  const conversationId = typeof record.conversationId === "string" ? record.conversationId : void 0;
  const logs = Array.isArray(record.logs) ? record.logs : [];
  const base = {
    ...conversationId !== void 0 ? { conversationId } : {},
    logs
  };
  for (const key of [
    "timing",
    "runId",
    "replayed",
    "inProgress",
    "status",
    "returnedBytes",
    "truncated",
    "note",
    "errorDetails",
    "entitlement",
    "serverTiming",
    "ranOn",
    "executionContext"
  ]) {
    if (record[key] !== void 0) base[key] = record[key];
  }
  const ranOnLine = describeRanOnTarget(record.ranOn);
  const ranOnContent = ranOnLine ? [{ type: "text", text: ranOnLine }] : [];
  if (!ok) {
    const error = typeof record.error === "string" ? record.error : "Execute failed without an error message.";
    return {
      content: [{ type: "text", text: `Error: ${error}` }, ...ranOnContent],
      structuredContent: { ...base, error, result: record.result },
      isError: true
    };
  }
  const result = record.result;
  const text = typeof result === "string" ? result : JSON.stringify(result, null, 2) ?? "undefined";
  return {
    content: [{ type: "text", text }, ...ranOnContent],
    structuredContent: { ...base, result },
    isError: false
  };
}
function describeRanOnTarget(value) {
  if (!isRecord(value) || typeof value.name !== "string") return null;
  const where = value.kind === "context" ? `${value.name} (${value.yours === true ? "your machine" : "an execution context"})` : value.name;
  const units = value.workerUnits;
  if (typeof units !== "number") return `Ran on ${where}.`;
  return `Ran on ${where}, ${units} worker unit${units === 1 ? "" : "s"}.`;
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export {
  executeRoutingFromFlags,
  runRemoteExecuteWithToken,
  resolveRemoteExecuteCode,
  formatExecuteCapabilityResult
};
