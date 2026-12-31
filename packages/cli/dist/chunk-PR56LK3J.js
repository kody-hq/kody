import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  localContextId
} from "./chunk-F6ERMPRQ.js";
import {
  cliApiHeaders,
  ecpRootPublicKeys,
  ecpRunHeader,
  ecpSignatureHeader,
  ecpTestRootPublicKey,
  formatEcpSignatureHeader,
  importEd25519PrivateKey,
  signEcpHttpRequest,
  verifyServerKeySet
} from "./chunk-JKEQPHZU.js";
import {
  parseJson,
  readRateLimit
} from "./chunk-KAHVE5CQ.js";
import {
  formatUnreachableApiMessage,
  requestSentStatus
} from "./chunk-XGSAJ47H.js";

// src/execution-context/client.ts
var executionContextsPath = "/v1/execution-contexts";
function throwUnreachableApi(apiUrl, error) {
  throw Object.assign(
    new Error(
      formatUnreachableApiMessage({
        origin: new URL(apiUrl).origin,
        error
      }),
      { cause: error }
    ),
    { sent: requestSentStatus(error) }
  );
}
var reloginHint = "Run `kody login` again, then retry `kody context register`.";
var ExecutionContextApiError = class extends Error {
  constructor(message, status, code, reason = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.reason = reason;
  }
  status;
  code;
  reason;
};
function isPermanentContextRefusal(error) {
  return error instanceof ExecutionContextApiError && (error.status === 401 || error.status === 403) && (error.reason === "revoked" || error.reason === "unknown_context");
}
async function readError(response) {
  const text = await response.text();
  let code = null;
  let reason = null;
  let message = text || `HTTP ${response.status}`;
  try {
    const body = JSON.parse(text);
    if (typeof body.error === "string") {
      code = body.error;
      message = body.message ?? body.error;
    } else if (body.error) {
      code = body.error.code ?? null;
      message = body.error.message ?? message;
      if (typeof body.error.details?.reason === "string") {
        reason = body.error.details.reason;
      }
    }
  } catch {
  }
  return Object.assign(
    new ExecutionContextApiError(message, response.status, code, reason),
    { rateLimit: readRateLimit(response, parseJson(text)) }
  );
}
async function signedFetch(input) {
  const body = input.body ?? "";
  const signature = await signEcpHttpRequest({
    ec: input.ecid,
    method: input.method,
    pathAndQuery: input.pathAndQuery,
    body,
    privateKey: input.privateKey
  });
  try {
    return await (input.fetchFn ?? fetch)(
      new URL(input.pathAndQuery, input.apiUrl),
      {
        method: input.method,
        redirect: "error",
        signal: input.signal,
        headers: {
          ...input.headers,
          ...cliApiHeaders(),
          [ecpSignatureHeader]: formatEcpSignatureHeader(signature),
          ...input.runId ? { [ecpRunHeader]: input.runId } : {}
        },
        ...input.method === "GET" || input.method === "HEAD" ? {} : { body: typeof body === "string" ? body : Buffer.from(body) }
      }
    );
  } catch (error) {
    throwUnreachableApi(input.apiUrl, error);
  }
}
async function generateContextKey() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify"
  ]);
  const privateJwk = await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey
  );
  const publicKeyJwk = {
    kty: "OKP",
    crv: "Ed25519",
    x: String(privateJwk.x)
  };
  const privateKeyJwk = {
    ...publicKeyJwk,
    d: String(privateJwk.d)
  };
  return { publicKeyJwk, privateKeyJwk };
}
function importContextKey(privateJwk) {
  return importEd25519PrivateKey(privateJwk);
}
async function registerContext(input) {
  const fetchFn = input.fetchFn ?? fetch;
  const query = input.org ? `?org=${encodeURIComponent(input.org)}` : "";
  const auth = { authorization: `Bearer ${input.token}` };
  let challengeResponse;
  try {
    challengeResponse = await fetchFn(
      new URL(
        `${executionContextsPath}/registration-challenge${query}`,
        input.apiUrl
      ),
      {
        method: "POST",
        redirect: "error",
        headers: { ...cliApiHeaders(), ...auth }
      }
    );
  } catch (error) {
    throwUnreachableApi(input.apiUrl, error);
  }
  if (!challengeResponse.ok) throw await registrationError(challengeResponse);
  const { challenge } = await challengeResponse.json();
  const body = JSON.stringify({
    name: input.name,
    publicKeyJwk: input.publicKeyJwk,
    challenge,
    capabilities: input.capabilities,
    client: input.client
  });
  const response = await signedFetch({
    apiUrl: input.apiUrl,
    ecid: input.thumbprint,
    privateKey: input.privateKey,
    method: "POST",
    pathAndQuery: `${executionContextsPath}${query}`,
    body,
    headers: { ...auth, "content-type": "application/json" },
    fetchFn
  });
  if (!response.ok) throw await registrationError(response);
  return await response.json();
}
async function registrationError(response) {
  const error = await readError(response);
  if (error.code === "credential_scope" || error.message.includes("predates execution context permissions")) {
    return new ExecutionContextApiError(
      error.message.includes("kody login") ? error.message : `${error.message.trim()} ${reloginHint}`,
      error.status,
      error.code
    );
  }
  return error;
}
async function requestConnectTicket(input) {
  const response = await signedFetch({
    ...input,
    method: "POST",
    pathAndQuery: `${executionContextsPath}/connect-ticket`,
    body: "{}",
    headers: { "content-type": "application/json" }
  });
  if (!response.ok) throw await readError(response);
  return await response.json();
}
async function setContextCommands(input) {
  const response = await signedFetch({
    apiUrl: input.apiUrl,
    ecid: input.ecid,
    privateKey: input.privateKey,
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    ...input.signal ? { signal: input.signal } : {},
    method: "POST",
    pathAndQuery: `${executionContextsPath}/commands`,
    body: JSON.stringify(
      input.enabled === void 0 ? {} : { enabled: input.enabled }
    ),
    headers: { "content-type": "application/json" }
  });
  if (!response.ok) throw await readError(response);
  return await response.json();
}
async function syncContextCapabilities(input) {
  const response = await signedFetch({
    apiUrl: input.apiUrl,
    ecid: input.ecid,
    privateKey: input.privateKey,
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    ...input.signal ? { signal: input.signal } : {},
    method: "POST",
    pathAndQuery: `${executionContextsPath}/capabilities`,
    body: JSON.stringify(
      input.capabilities === void 0 ? {} : { capabilities: input.capabilities }
    ),
    headers: { "content-type": "application/json" }
  });
  if (!response.ok) throw await readError(response);
  return await response.json();
}
async function readContextOperator(input) {
  const response = await signedFetch({
    ...input,
    method: "GET",
    pathAndQuery: `${executionContextsPath}/login`
  });
  if (!response.ok) {
    const error = await readError(response);
    if (error.status === 405 || (error.status === 401 || error.status === 404) && !error.reason)
      return null;
    throw error;
  }
  const body = await response.json();
  return typeof body.operatorUserId === "string" ? body.operatorUserId : null;
}
async function checkContextLogin(input) {
  const query = input.org ? `?org=${encodeURIComponent(input.org)}` : "";
  const response = await signedFetch({
    apiUrl: input.apiUrl,
    ecid: input.ecid,
    privateKey: input.privateKey,
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    ...input.signal ? { signal: input.signal } : {},
    method: "POST",
    pathAndQuery: `${executionContextsPath}/login${query}`,
    body: "{}",
    headers: {
      authorization: `Bearer ${input.token}`,
      "content-type": "application/json"
    }
  });
  if (!response.ok) throw await readError(response);
  return await response.json();
}
function serverKeyRootsFor(apiUrl, env = process.env) {
  if (env.KODY_ECP_TRUST_TEST_ROOT !== "1") return ecpRootPublicKeys;
  const { protocol, hostname } = new URL(apiUrl);
  const host = hostname.toLowerCase();
  const testHost = protocol === "https:" && host.endsWith(".workers.dev") || host === "localhost";
  return testHost ? [...ecpRootPublicKeys, ecpTestRootPublicKey] : ecpRootPublicKeys;
}
async function fetchServerKeys(input) {
  let response;
  try {
    response = await (input.fetchFn ?? fetch)(
      new URL(`${executionContextsPath}/server-keys`, input.apiUrl),
      { redirect: "error", headers: cliApiHeaders(input.env) }
    );
  } catch (error) {
    throwUnreachableApi(input.apiUrl, error);
  }
  if (!response.ok) throw await readError(response);
  const set = await verifyServerKeySet({
    document: await response.json(),
    roots: serverKeyRootsFor(input.apiUrl, input.env)
  });
  if (!set) {
    throw new Error(
      "Kody server keys failed root signature verification. Refusing to connect."
    );
  }
  const now = input.now ?? Date.now();
  return set.keys.filter((key) => key.notAfter > now);
}
async function listAllExecutionContexts(input) {
  const contexts = [];
  let cursor = null;
  let body = {};
  do {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("cursor", cursor);
    body = await apiJson({
      ...input,
      method: "GET",
      path: `/v1/execution-contexts?${query}`
    });
    if (Array.isArray(body.contexts)) contexts.push(...body.contexts);
    cursor = typeof body.nextCursor === "string" ? body.nextCursor : null;
  } while (cursor);
  const { nextCursor: _nextCursor, ...rest } = body;
  return { ...rest, contexts };
}
async function apiJson(input) {
  const url = new URL(input.path, input.apiUrl);
  if (input.org) url.searchParams.set("org", input.org);
  let response;
  try {
    response = await (input.fetchFn ?? fetch)(url, {
      method: input.method,
      redirect: "error",
      headers: {
        ...cliApiHeaders(),
        authorization: `Bearer ${input.token}`,
        ...input.body === void 0 ? {} : { "content-type": "application/json" }
      },
      ...input.body === void 0 ? {} : { body: JSON.stringify(input.body) }
    });
  } catch (error) {
    throwUnreachableApi(input.apiUrl, error);
  }
  if (!response.ok) throw await readError(response);
  return await response.json();
}

// src/execution-context/daemon-remote.ts
function formatHopRecording(state) {
  if (!state?.enabled) return "Hop recording is off.";
  const minutes = Math.ceil(state.remainingMs / 6e4);
  return `Hop recording is on (${Math.floor(minutes / 60)}h ${minutes % 60}m left).`;
}
var remoteOnly = /* @__PURE__ */ new Set(["pause", "resume", "config"]);
var remoteCapable = /* @__PURE__ */ new Set(["status", "restart", "update", "logs"]);
function isRemoteDaemonCommand(input) {
  if (!input.sub) return false;
  if (remoteOnly.has(input.sub)) return true;
  if (!remoteCapable.has(input.sub)) return false;
  if (input.remote) return true;
  return Boolean(input.context && !localContextId(input.apiUrl, input.context));
}
async function runRemoteDaemonCommand(input) {
  const ref = input.context ?? localContextId(input.apiUrl);
  if (!ref) {
    throw new Error(
      "This machine has no registered execution context. Pass --context <name> to manage one on another machine."
    );
  }
  const id = encodeURIComponent(ref);
  const call = async (method, path, body) => await apiJson({
    apiUrl: input.apiUrl,
    token: await input.token(),
    ...input.org ? { org: input.org } : {},
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    method,
    path: `/v1/execution-contexts/${id}${path}`,
    ...body === void 0 ? {} : { body }
  });
  const print = (result, text) => {
    input.write(
      input.json ? `${JSON.stringify(result, null, 2)}
` : `${text}
`
    );
    return 0;
  };
  const name = (result) => typeof result.name === "string" ? result.name : ref;
  switch (input.sub) {
    case "pause": {
      const result = await call("POST", "/pause", {
        ...input.reason ? { reason: input.reason } : {},
        ...input.cancelRuns ? { cancel_runs: true } : {}
      });
      return print(
        result,
        `${result.alreadyPaused ? "Already paused" : "Paused"}: ${name(result)}. ${String(result.note ?? "")}`.trim()
      );
    }
    case "resume": {
      const result = await call("POST", "/resume");
      return print(
        result,
        result.wasPaused ? `Resumed ${name(result)}. Chains route runs to it again.` : `${name(result)} was not paused.`
      );
    }
    case "status": {
      const result = await call("GET", "/daemon");
      return print(result, formatRemoteStatus(result));
    }
    case "restart": {
      const result = await call("POST", "/daemon/restart");
      return print(
        result,
        `Restarting the daemon on ${name(result)} after runs in flight finish. It reconnects in a few seconds.`
      );
    }
    case "update": {
      const result = await call("POST", "/daemon/update");
      return print(
        result,
        typeof result.message === "string" ? `${name(result)}: ${result.message}` : `Sent an update check to ${name(result)}.`
      );
    }
    case "logs": {
      const lines = input.lines ? Number(input.lines) : 100;
      if (!Number.isInteger(lines) || lines < 1 || lines > 500)
        throw new Error("--lines must be a whole number from 1 to 500.");
      const result = await call("GET", `/daemon/logs?lines=${lines}`);
      const logLines = Array.isArray(result.lines) ? result.lines : [];
      return print(result, logLines.join("\n"));
    }
    case "config": {
      const [action, key, value] = input.args;
      const recording = (result) => formatHopRecording(result.hopRecording);
      if (action === void 0 || action === "show") {
        const result = await call("PATCH", "/daemon/config", {});
        return print(
          result,
          `${name(result)}: max-concurrent ${String(result.maxConcurrent ?? "unknown")}. ${recording(result)}`
        );
      }
      if (action === "set" && key === "max-concurrent") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 8)
          throw new Error("max-concurrent must be a whole number from 1 to 8.");
        const result = await call("PATCH", "/daemon/config", {
          max_concurrent: n
        });
        return print(
          result,
          `${name(result)} now takes at most ${String(result.maxConcurrent)} run(s) at once. A running daemon applies it now, with no restart; runs in flight keep running.`
        );
      }
      if (action === "set" && key === "auto-update") {
        if (value !== "on" && value !== "off")
          throw new Error("auto-update must be on or off.");
        const result = await call("PATCH", "/daemon/config", {
          auto_update: value
        });
        return print(
          result,
          `Auto-update is ${value} on ${name(result)}'s machine.`
        );
      }
      if (action === "set" && key === "hop-recording") {
        if (value !== "on" && value !== "off")
          throw new Error("hop-recording must be on or off.");
        const result = await call("PATCH", "/daemon/config", {
          hop_recording: value
        });
        return print(result, `${name(result)}: ${recording(result)}`);
      }
      throw new Error(
        "Usage: kody daemon config [show | set max-concurrent <n> | set auto-update on|off | set hop-recording on|off] [--context <name>]"
      );
    }
    default:
      throw new Error(`Unknown remote daemon command ${input.sub}.`);
  }
}
function formatRemoteStatus(result) {
  const paused = result.paused;
  const daemon = result.daemon;
  const lines = [`${String(result.name ?? result.id)}: ${String(result.state)}`];
  if (paused?.at) {
    lines.push(
      `  Paused ${paused.at}${paused.by ? ` by @${paused.by}` : ""}${paused.reason ? `: ${paused.reason}` : ""}. Resume with: kody daemon resume --context ${String(result.name ?? result.id)}`
    );
  }
  if (!result.online && typeof result.lastSeenAt === "string") {
    lines.push(`  Last seen ${result.lastSeenAt}`);
  }
  if (daemon) {
    lines.push(
      `  kody ${String(daemon.version)}, ${daemon.service ? `${String(daemon.service)} service` : "terminal"}, auto-update ${String(daemon.autoUpdate)}, ${String(daemon.runs)}/${String(daemon.maxConcurrent)} run(s)${daemon.draining ? ", draining" : ""}`
    );
    const problems = Array.isArray(daemon.problems) ? daemon.problems : [];
    for (const problem of problems) {
      lines.push(`  [${String(problem.code)}] ${String(problem.message)}`);
      if (typeof problem.fix === "string") lines.push(`    Fix: ${problem.fix}`);
    }
  }
  return lines.join("\n");
}

export {
  executionContextsPath,
  isPermanentContextRefusal,
  signedFetch,
  generateContextKey,
  importContextKey,
  registerContext,
  requestConnectTicket,
  setContextCommands,
  syncContextCapabilities,
  readContextOperator,
  checkContextLogin,
  fetchServerKeys,
  listAllExecutionContexts,
  apiJson,
  formatHopRecording,
  isRemoteDaemonCommand,
  runRemoteDaemonCommand
};
