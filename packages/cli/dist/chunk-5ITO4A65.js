import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  capabilityProxyForbiddenMessage,
  currentStoredTokenLifetimeAlias,
  featureDisabledMessage,
  insufficientScopeMessage,
  isScopedApiToken,
  profileDenialMessage,
  readInsufficientScopeDetails,
  rejectedApiTokenMessage,
  rejectedOauthBearerMessage
} from "./chunk-BVPGVMHT.js";
import {
  capabilityProxyGatewayFetchPath,
  cliApiHeaders,
  orgCpuBudgetExceededErrorCode,
  withCpuBudgetRetry
} from "./chunk-JKEQPHZU.js";
import {
  readRateLimit
} from "./chunk-KAHVE5CQ.js";
import {
  ConnectTimeoutError,
  configureDefaultAutoSelectFamilyAttemptTimeout,
  formatUnreachableApiMessage,
  requestSentStatus
} from "./chunk-XGSAJ47H.js";

// src/credential-call-map.ts
var credentialCallMapFeature = "credential-call-map";
var credentialCallMapLimits = {
  maxKeys: 32,
  maxPicksPerKey: 16,
  maxTextLength: 100
};
var keyPattern = new RegExp(
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,${credentialCallMapLimits.maxTextLength - 1}}$`
);
function parseCredentialFlag(raw) {
  const eq = raw.indexOf("=");
  if (eq <= 0) {
    throw new Error(
      `Invalid --credential ${JSON.stringify(raw)}. Use --credential key=id:credential-id, key=name, or key= for none.`
    );
  }
  const key = raw.slice(0, eq);
  const value = raw.slice(eq + 1);
  assertCredentialMapKey(key);
  if (value === "") return { key, picks: [], empty: true };
  return { key, picks: [parseCredentialPick(value)], empty: false };
}
function parseCredentialFlags(flags) {
  if (!flags || flags.length === 0) return void 0;
  const collected = /* @__PURE__ */ new Map();
  const emptyKeys = /* @__PURE__ */ new Set();
  for (const flag of flags) {
    const { key, picks, empty } = parseCredentialFlag(flag);
    if (empty) {
      if ((collected.get(key)?.length ?? 0) > 0) {
        throw new Error(
          `Invalid --credential for ${key}: cannot combine an empty pick (none) with a named pick.`
        );
      }
      emptyKeys.add(key);
      collected.set(key, []);
      continue;
    }
    if (emptyKeys.has(key)) {
      throw new Error(
        `Invalid --credential for ${key}: cannot combine an empty pick (none) with a named pick.`
      );
    }
    const existing = collected.get(key) ?? [];
    existing.push(...picks);
    if (existing.length > credentialCallMapLimits.maxPicksPerKey) {
      throw new Error(
        `A credentials map takes at most ${credentialCallMapLimits.maxPicksPerKey} picks per key (${key}).`
      );
    }
    collected.set(key, existing);
  }
  if (collected.size > credentialCallMapLimits.maxKeys) {
    throw new Error(
      `A credentials map takes at most ${credentialCallMapLimits.maxKeys} keys.`
    );
  }
  const map = {};
  for (const [key, picks] of collected) {
    if (emptyKeys.has(key)) {
      map[key] = [];
      continue;
    }
    map[key] = picks.length === 1 ? picks[0] : picks;
  }
  return map;
}
function parseCredentialPick(value) {
  const trimmed = value.trim();
  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    const prefix = trimmed.slice(0, colon);
    if (prefix === "id") {
      const id = trimmed.slice(colon + 1).trim();
      assertCredentialText(id, "credential id");
      return { id };
    }
    if (prefix === "org" || prefix === "personal") {
      const name = trimmed.slice(colon + 1).trim();
      assertCredentialText(name, "credential name");
      return { name, scope: prefix };
    }
  }
  assertCredentialText(trimmed, "credential name");
  return trimmed;
}
function assertCredentialMapKey(key) {
  if (!keyPattern.test(key)) {
    throw new Error(
      `Invalid --credential key ${JSON.stringify(key)}. A key starts with a letter or digit and uses letters, digits, dots, underscores, or hyphens (max ${credentialCallMapLimits.maxTextLength}).`
    );
  }
}
function assertCredentialText(value, label) {
  if (!value || value.length > credentialCallMapLimits.maxTextLength) {
    throw new Error(
      `Invalid --credential ${label} ${JSON.stringify(value)}. Use 1\u2013${credentialCallMapLimits.maxTextLength} characters.`
    );
  }
}
function sessionSupportsCredentialCallMap(features) {
  return Array.isArray(features) && features.includes(credentialCallMapFeature);
}
function missingCredentialCallMapFeatureMessage() {
  return "This Kody host does not support --credential yet.";
}
function formatCredentialFlagSuggestion(key, pick) {
  if (typeof pick === "string") {
    return `--credential ${key}=${pick}`;
  }
  if (Array.isArray(pick)) {
    if (pick.length === 0) return `--credential ${key}=`;
    return pick.map((entry) => formatCredentialFlagSuggestion(key, entry)).filter((line) => line !== null).join("\n");
  }
  if (pick && typeof pick === "object") {
    const record = pick;
    if (typeof record.id === "string" && record.id) {
      return `--credential ${key}=id:${record.id}`;
    }
    if (typeof record.name !== "string" || !record.name) return null;
    if (record.scope === "org" || record.scope === "personal") {
      return `--credential ${key}=${record.scope}:${record.name}`;
    }
    return `--credential ${key}=${record.name}`;
  }
  return null;
}
function formatCredentialClientError(error) {
  const code = typeof error.code === "string" && error.code ? error.code : "credential_error";
  const message = typeof error.message === "string" && error.message ? error.message : "The credential could not be used.";
  const lines = [`${code}: ${message}`];
  const retries = Array.isArray(error.retryWith) ? error.retryWith : [];
  for (const entry of retries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const credentials = entry.credentials;
    if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) {
      continue;
    }
    for (const [key, pick] of Object.entries(
      credentials
    )) {
      const suggestion = formatCredentialFlagSuggestion(key, pick);
      if (suggestion) {
        for (const line of suggestion.split("\n")) {
          lines.push(`  retry: ${line}`);
        }
      }
    }
  }
  return lines.join("\n");
}

// src/http-error-body.ts
var nonJsonErrorBodyMaxChars = 200;
function appendEdgeRateLimitHeaders(message, headers) {
  const policy = headers.get("RateLimit-Policy");
  if (!policy) return message;
  const retryAfter = headers.get("Retry-After");
  return `${message} (${retryAfter ? `Retry-After: ${retryAfter}; ` : ""}RateLimit-Policy: ${policy})`;
}
function summarizeNonJsonErrorBody(text) {
  const trimmed = text.trim();
  const looksLikeHtml = /^<(?:!doctype|html|head|body)\b/i.test(trimmed);
  const title = looksLikeHtml ? trimmed.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] : void 0;
  const excerpt = collapseWhitespace(
    looksLikeHtml ? stripHtml(title?.trim() ? title : trimmed) : trimmed
  );
  const kind = looksLikeHtml ? "HTML" : "non-JSON";
  const bytes = Buffer.byteLength(text);
  if (excerpt.length <= nonJsonErrorBodyMaxChars && !looksLikeHtml)
    return excerpt;
  const shortened = excerpt.length > nonJsonErrorBodyMaxChars ? `${excerpt.slice(0, nonJsonErrorBodyMaxChars).trimEnd()}\u2026` : excerpt;
  return `${shortened ? `${shortened} ` : ""}(${kind} response, ${bytes} bytes; check --api-url / KODY_API_URL points at the Kody API host)`;
}
function stripHtml(html) {
  return html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}
function collapseWhitespace(text) {
  return text.replace(/\s+/g, " ").trim();
}

// src/capability-proxy.ts
import { isIP } from "node:net";
import { Readable } from "node:stream";
var capabilityProxySessionPath = "v1/capability-proxy/session";
var capabilityProxyCallPath = "v1/capability-proxy/call";
var gatewayFetchUrlHeaderName = "X-Kody-Gateway-Url";
var gatewayFetchMethodHeaderName = "X-Kody-Gateway-Method";
var gatewayFetchPackageIdHeaderName = "X-Kody-Gateway-Package-Id";
var gatewayFetchHeadersHeaderName = "X-Kody-Gateway-Headers";
var gatewayFetchCredentialsHeaderName = "X-Kody-Gateway-Credentials";
var gatewayFetchErrorHeaderName = "X-Kody-Gateway-Error";
var secretResolutionHeaderName = "x-kody-secret-resolution";
var capabilityProxyGatewayDeadlineMs = 5 * 6e4;
var capabilityProxyHttpTimeoutMs = 7 * 6e4;
var capabilityProxyTimeoutEnvVar = "KODY_CAPABILITY_PROXY_TIMEOUT_MS";
function capabilityProxyTimeoutMs(env = process.env) {
  const raw = env[capabilityProxyTimeoutEnvVar]?.trim();
  if (!raw) return capabilityProxyHttpTimeoutMs;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(
      `${capabilityProxyTimeoutEnvVar} must be a whole number of milliseconds greater than 0; got ${JSON.stringify(raw)}.`
    );
  }
  return parsed;
}
var CapabilityProxyIdleTimeoutError = class extends Error {
  constructor(timeoutMs, pathname) {
    super(
      `Kody API sent nothing for ${timeoutMs}ms (${pathname}), so the CLI stopped waiting. The call may still be running on Kody: check its result before retrying a write. Raise the limit with ${capabilityProxyTimeoutEnvVar}=<ms>.`
    );
    this.name = "CapabilityProxyIdleTimeoutError";
  }
};
function toCapabilityProxyTransportError(origin, error) {
  if (error instanceof CapabilityProxyError) return error;
  if (error instanceof CapabilityProxyIdleTimeoutError) {
    return new CapabilityProxyError(error.message, {
      code: "capability_proxy_timeout",
      sent: "unknown"
    });
  }
  return new CapabilityProxyError(
    formatUnreachableApiMessage({ origin, error }),
    { sent: requestSentStatus(error) }
  );
}
var capabilityProxyConnectTimeoutMs = 1e4;
function nodeUsesEnvProxy(env = process.env, execArgv = process.execArgv) {
  if (env.NODE_USE_ENV_PROXY === "1") return true;
  const flags = [...execArgv, ...(env.NODE_OPTIONS ?? "").split(/\s+/)];
  return flags.includes("--use-env-proxy");
}
var envProxyAgentMinimumNode = { 22: 21, 24: 5 };
function nodeAgentHonorsEnvProxy(version = process.versions.node) {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const minimumMinor = envProxyAgentMinimumNode[major];
  if (minimumMinor === void 0) return major > 24;
  return minor >= minimumMinor;
}
function createCapabilityProxyFetch(options = {}) {
  const timeoutMs = options.timeoutMs ?? capabilityProxyTimeoutMs();
  const connectTimeoutMs = options.connectTimeoutMs ?? capabilityProxyConnectTimeoutMs;
  const useEnvProxy = options.useEnvProxy ?? nodeUsesEnvProxy();
  if (useEnvProxy && !nodeAgentHonorsEnvProxy()) {
    throw new Error(
      `Node ${process.version} cannot route CapabilityProxy requests through HTTP_PROXY / HTTPS_PROXY: env-proxy support needs Node 22.21 or 24.5 and later. Upgrade Node or unset NODE_USE_ENV_PROXY / --use-env-proxy.`
    );
  }
  let transports = null;
  return async (input, init = {}) => {
    const url = input instanceof URL ? input : new URL(input instanceof Request ? input.url : input);
    transports ??= loadTransports(useEnvProxy);
    const transport = (await transports)[url.protocol];
    if (!transport) {
      throw new TypeError(
        `Unsupported protocol for the Kody API: ${url.protocol}`
      );
    }
    const body = init.body;
    if (body !== void 0 && body !== null && typeof body !== "string" && !(body instanceof Uint8Array)) {
      throw new TypeError(
        "CapabilityProxy requests send string or byte bodies."
      );
    }
    const sentAt = performance.now();
    const transportTiming = {
      newConnection: false,
      connectMs: 0,
      ttfbMs: 0
    };
    return new Promise((resolve, reject) => {
      const request = transport.request(
        url,
        {
          agent: transport.agent,
          method: init.method ?? "GET",
          headers: Object.fromEntries(new Headers(init.headers))
        },
        (response) => {
          connectGuard.clear();
          transportTiming.ttfbMs = performance.now() - sentAt;
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("error", reject);
          response.on("end", () => {
            const built = toResponse(response, Buffer.concat(chunks));
            hopTransportTimings.set(built, transportTiming);
            resolve(built);
          });
        }
      );
      const connectGuard = attachConnectTimeout({
        request,
        url,
        connectTimeoutMs,
        onNewConnection: () => {
          transportTiming.newConnection = true;
        },
        onConnected: () => {
          transportTiming.connectMs = performance.now() - sentAt;
        }
      });
      request.setTimeout(
        timeoutMs,
        () => request.destroy(
          new CapabilityProxyIdleTimeoutError(timeoutMs, url.pathname)
        )
      );
      request.on("error", (error) => {
        connectGuard.clear();
        reject(error);
      });
      const { signal } = init;
      if (signal) {
        const abort = () => {
          connectGuard.clear();
          request.destroy(abortError(signal.reason));
        };
        if (signal.aborted) {
          abort();
        } else {
          signal.addEventListener("abort", abort, { once: true });
          request.once(
            "close",
            () => signal.removeEventListener("abort", abort)
          );
        }
      }
      request.end(body ?? void 0);
    });
  };
}
var hopTransportTimings = /* @__PURE__ */ new WeakMap();
function readHopTransportTiming(response) {
  return hopTransportTimings.get(response);
}
async function loadTransports(useEnvProxy) {
  configureDefaultAutoSelectFamilyAttemptTimeout();
  const [http, https] = await Promise.all([
    import("node:http"),
    import("node:https")
  ]);
  const agentOptions = {
    keepAlive: true,
    ...useEnvProxy ? { proxyEnv: process.env } : {}
  };
  return {
    "http:": {
      agent: unrefFreeSockets(new http.Agent(agentOptions)),
      request: http.request
    },
    "https:": {
      agent: unrefFreeSockets(new https.Agent(agentOptions)),
      request: https.request
    }
  };
}
function attachConnectTimeout(input) {
  const attempts = [];
  const lookupAttempts = [];
  let activeSocket = null;
  let detachSocketListeners = null;
  const pushUnique = (list, address, family) => {
    if (family !== 4 && family !== 6) return;
    if (list.some((entry) => entry.address === address && entry.family === family))
      return;
    list.push({ address, family });
  };
  const triedAddresses = () => {
    if (attempts.length > 0) return attempts;
    if (lookupAttempts.length > 0) return lookupAttempts;
    const remote = activeSocket?.remoteAddress;
    if (remote) {
      const family = isIP(remote);
      if (family === 4 || family === 6) return [{ address: remote, family }];
    }
    return [];
  };
  const clear = () => {
    clearTimeout(connectTimer);
    detachSocketListeners?.();
    detachSocketListeners = null;
  };
  const connectTimer = setTimeout(() => {
    const tried = triedAddresses();
    clear();
    input.request.destroy(
      new ConnectTimeoutError(
        input.connectTimeoutMs,
        input.url.pathname,
        tried
      )
    );
  }, input.connectTimeoutMs);
  input.request.on("socket", (socket) => {
    activeSocket = socket;
    const connected = () => {
      clear();
      input.onConnected?.();
    };
    if (input.url.protocol === "https:") {
      if (tlsHandshakePending(socket) === false) {
        clear();
        return;
      }
      input.onNewConnection?.();
      const onAttempt2 = (ip, _port, family) => pushUnique(attempts, ip, family);
      const onLookup2 = (err, address, family) => {
        if (!err && address) pushUnique(lookupAttempts, address, family);
      };
      socket.on("connectionAttempt", onAttempt2);
      socket.on("lookup", onLookup2);
      socket.once("secureConnect", connected);
      detachSocketListeners = () => {
        socket.off("connectionAttempt", onAttempt2);
        socket.off("lookup", onLookup2);
        socket.off("secureConnect", connected);
      };
      return;
    }
    if (!socket.connecting) {
      clear();
      return;
    }
    input.onNewConnection?.();
    const onAttempt = (ip, _port, family) => pushUnique(attempts, ip, family);
    const onLookup = (err, address, family) => {
      if (!err && address) pushUnique(lookupAttempts, address, family);
    };
    socket.on("connectionAttempt", onAttempt);
    socket.on("lookup", onLookup);
    socket.once("connect", connected);
    detachSocketListeners = () => {
      socket.off("connectionAttempt", onAttempt);
      socket.off("lookup", onLookup);
      socket.off("connect", connected);
    };
  });
  input.request.once("close", clear);
  return { clear };
}
function unrefFreeSockets(agent) {
  agent.on("free", (socket) => {
    socket.unref();
  });
  return agent;
}
function tlsHandshakePending(socket) {
  if (!("secureConnecting" in socket)) return null;
  return socket.secureConnecting;
}
function abortError(reason) {
  if (reason instanceof Error) return reason;
  return new DOMException(
    typeof reason === "string" ? reason : "This operation was aborted",
    "AbortError"
  );
}
function toResponse(response, body) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(response.headers)) {
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(name, entry);
    } else if (value !== void 0) {
      headers.set(name, value);
    }
  }
  const status = response.statusCode ?? 0;
  const bodyless = status === 204 || status === 205 || status === 304;
  return new Response(bodyless ? null : body, {
    status,
    statusText: response.statusMessage ?? "",
    headers
  });
}
var defaultCapabilityProxyFetch = null;
function capabilityProxyFetch() {
  defaultCapabilityProxyFetch ??= createCapabilityProxyFetch();
  return defaultCapabilityProxyFetch;
}
var capabilityProxyOperationPath = /* @__PURE__ */ Symbol(
  "capabilityProxyOperationPath"
);
var CapabilityProxyError = class extends Error {
  status;
  code;
  caller;
  rateLimit;
  /**
   * Set when the hop failed before an HTTP response. `false` = connect
   * phase (nothing sent); `"unknown"` = body may have reached the server.
   */
  sent;
  constructor(message, options = {}) {
    super(message);
    this.name = "CapabilityProxyError";
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.caller = options.caller;
    this.rateLimit = options.rateLimit;
    if (options.sent !== void 0) this.sent = options.sent;
  }
};
var loopbackHosts = /* @__PURE__ */ new Set(["localhost", "127.0.0.1", "[::1]"]);
function assertTokenSafeApiUrl(apiUrl) {
  let url;
  try {
    url = new URL(apiUrl);
  } catch {
    throw new Error(`Invalid Kody API URL: ${apiUrl}`);
  }
  if (url.protocol === "https:") return;
  if (url.protocol === "http:" && loopbackHosts.has(url.hostname)) return;
  throw new Error(
    `Refusing to send the API token to ${url.origin}: use https (plain http is only allowed for localhost).`
  );
}
function capabilityProxyUrl(apiUrl, path) {
  const base = apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`;
  return new URL(path, base);
}
function withOrgQuery(url, org) {
  if (org) url.searchParams.set("org", org);
  return url;
}
async function openCapabilityProxySession(input) {
  const url = withOrgQuery(
    capabilityProxyUrl(input.apiUrl, capabilityProxySessionPath),
    input.org
  );
  const response = await send(input, url, { method: "GET" });
  const body = await readJson(response);
  if (!response.ok) {
    throw describeFailure(response, body, url, "session", input.token);
  }
  const record = isRecord(body) ? body : {};
  return {
    scopes: Array.isArray(record.scopes) ? record.scopes.filter(
      (scope) => typeof scope === "string"
    ) : [],
    expiresAt: typeof record.expiresAt === "string" ? record.expiresAt : null,
    features: Array.isArray(record.features) ? record.features.filter(
      (feature) => typeof feature === "string"
    ) : []
  };
}
async function callCapabilityProxy(input) {
  const url = withOrgQuery(
    capabilityProxyUrl(input.apiUrl, capabilityProxyCallPath),
    input.org
  );
  const payload = { path: input.path, args: input.args };
  if (input.conversationId !== void 0)
    payload.conversationId = input.conversationId;
  if (input.credentials !== void 0) payload.credentials = input.credentials;
  const requestBody = JSON.stringify(payload);
  const { response, body } = await withCpuBudgetRetry({
    execute: async () => {
      const res = await send(input, url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: requestBody,
        [capabilityProxyOperationPath]: input.path
      });
      return { response: res, body: await readJson(res) };
    },
    isOrgCpuBudgetExceeded: ({ response: res, body: resBody }) => res.status === 429 && readErrorBody(resBody)?.code === orgCpuBudgetExceededErrorCode,
    readRetryAfterHeader: ({ response: res }) => res.headers.get("retry-after"),
    options: input.cpuBudgetRetry
  });
  if (!response.ok) {
    const failure2 = readErrorBody(body);
    if (response.status === 413 && failure2?.code === "payload_too_large") {
      throw new CapabilityProxyError(
        `${input.path.join(".")} sent a ${Buffer.byteLength(requestBody)}-byte request. ${failure2.message}`,
        { status: response.status, code: failure2.code }
      );
    }
    throw describeFailure(response, body, url, "call", input.token);
  }
  const failure = readErrorBody(body);
  if (failure) {
    throw new CapabilityProxyError(failure.message, {
      status: response.status,
      code: failure.code,
      caller: failure.caller
    });
  }
  return isRecord(body) ? body.result : void 0;
}
async function callCapabilityProxyGatewayFetchStream(input) {
  assertTokenSafeApiUrl(input.apiUrl);
  const url = withOrgQuery(
    capabilityProxyUrl(input.apiUrl, capabilityProxyGatewayFetchPath.slice(1)),
    input.org
  );
  if (input.fetchFn) {
    return await sendGatewayFetchWithFetchFn(
      { ...input, fetchFn: input.fetchFn },
      url
    );
  }
  const timeoutMs = capabilityProxyTimeoutMs();
  const connectTimeoutMs = capabilityProxyConnectTimeoutMs;
  const useEnvProxy = nodeUsesEnvProxy();
  if (useEnvProxy && !nodeAgentHonorsEnvProxy()) {
    throw new Error(
      `Node ${process.version} cannot route CapabilityProxy requests through HTTP_PROXY / HTTPS_PROXY: env-proxy support needs Node 22.21 or 24.5 and later. Upgrade Node or unset NODE_USE_ENV_PROXY / --use-env-proxy.`
    );
  }
  const transports = await loadTransports(useEnvProxy);
  const transport = transports[url.protocol];
  if (!transport) {
    throw new TypeError(
      `Unsupported protocol for the Kody API: ${url.protocol}`
    );
  }
  const headers = gatewayFetchRequestHeaders(input);
  if (input.contentLength) {
    headers["content-length"] = input.contentLength;
  }
  const signal = input.signal;
  return await new Promise((resolve, reject) => {
    const request = transport.request(
      url,
      {
        agent: transport.agent,
        method: "POST",
        headers
      },
      (response) => {
        connectGuard.clear();
        resolve(nodeIncomingToWebResponse(response));
      }
    );
    const connectGuard = attachConnectTimeout({
      request,
      url,
      connectTimeoutMs
    });
    request.setTimeout(
      timeoutMs,
      () => request.destroy(
        new CapabilityProxyIdleTimeoutError(timeoutMs, url.pathname)
      )
    );
    request.on("error", (error) => {
      connectGuard.clear();
      reject(toCapabilityProxyTransportError(url.origin, error));
    });
    if (signal) {
      const abort = () => {
        connectGuard.clear();
        request.destroy(abortError(signal.reason));
      };
      if (signal.aborted) {
        abort();
      } else {
        signal.addEventListener("abort", abort, { once: true });
        request.once("close", () => signal.removeEventListener("abort", abort));
      }
    }
    if (input.body) {
      input.body.pipe(request);
      input.body.on("error", (error) => {
        connectGuard.clear();
        request.destroy(error);
      });
    } else {
      request.end();
    }
  });
}
function gatewayFetchRequestHeaders(input) {
  const headers = {
    accept: "*/*",
    authorization: `Bearer ${input.token}`,
    ...cliApiHeaders(),
    [gatewayFetchUrlHeaderName]: input.gateway.url
  };
  if (input.gateway.method) {
    headers[gatewayFetchMethodHeaderName] = input.gateway.method;
  }
  if (input.gateway.packageId) {
    headers[gatewayFetchPackageIdHeaderName] = input.gateway.packageId;
  }
  if (input.gateway.headers && Object.keys(input.gateway.headers).length > 0) {
    headers[gatewayFetchHeadersHeaderName] = JSON.stringify(
      input.gateway.headers
    );
  }
  if (input.gateway.credentials) {
    headers[gatewayFetchCredentialsHeaderName] = JSON.stringify(
      input.gateway.credentials
    );
  }
  if (input.gateway.secretResolution) {
    headers[secretResolutionHeaderName] = input.gateway.secretResolution;
  }
  if (input.gateway.contentType) {
    headers["content-type"] = input.gateway.contentType;
  }
  return headers;
}
async function sendGatewayFetchWithFetchFn(input, url) {
  const chunks = [];
  if (input.body) {
    for await (const chunk of input.body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
  }
  const body = chunks.length > 0 ? Buffer.concat(chunks) : null;
  try {
    return await input.fetchFn(url, {
      method: "POST",
      headers: gatewayFetchRequestHeaders(input),
      ...body ? { body } : {},
      signal: input.signal
    });
  } catch (error) {
    throw toCapabilityProxyTransportError(url.origin, error);
  }
}
function nodeIncomingToWebResponse(response) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(response.headers)) {
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(name, entry);
    } else if (value !== void 0) {
      headers.set(name, value);
    }
  }
  const status = response.statusCode ?? 0;
  const bodyless = status === 101 || status === 103 || status === 204 || status === 205 || status === 304;
  if (bodyless) {
    response.resume();
    return new Response(null, {
      status,
      statusText: response.statusMessage ?? "",
      headers
    });
  }
  return new Response(Readable.toWeb(response), {
    status,
    statusText: response.statusMessage ?? "",
    headers
  });
}
async function checkCredentialCallMap(input) {
  const args = {};
  if (input.strict === true) args.strict = true;
  if (input.packageId !== void 0) args.packageId = input.packageId;
  const result = await callCapabilityProxy({
    apiUrl: input.apiUrl,
    token: input.token,
    fetchFn: input.fetchFn,
    signal: input.signal,
    org: input.org,
    path: ["kody", "credentialClientCheck"],
    args: [args],
    conversationId: input.conversationId,
    credentials: input.credentials
  });
  if (!isRecord(result)) {
    throw new CapabilityProxyError(
      "credentialClientCheck returned an unexpected result."
    );
  }
  if (result.ok === false) {
    const error = isRecord(result.error) ? result.error : {};
    const code = typeof error.code === "string" ? error.code : "credential_error";
    throw new CapabilityProxyError(formatCredentialClientError(error), {
      code
    });
  }
  const value = isRecord(result.value) ? result.value : null;
  const warnings = Array.isArray(value?.warnings) ? value.warnings.filter(
    (warning) => typeof warning === "string"
  ) : [];
  const pinned = value?.credentials;
  if (isRecord(pinned) && Object.values(pinned).every(
    (picks) => Array.isArray(picks) && picks.every((pick) => isRecord(pick) && typeof pick.id === "string")
  )) {
    return { warnings, credentials: pinned };
  }
  return { warnings };
}
async function send(input, url, init) {
  const fetchFn = input.fetchFn ?? capabilityProxyFetch();
  try {
    return await fetchFn(url, {
      ...init,
      redirect: "error",
      signal: input.signal,
      headers: {
        ...init.headers,
        accept: "application/json",
        authorization: `Bearer ${input.token}`,
        ...cliApiHeaders()
      }
    });
  } catch (error) {
    throw toCapabilityProxyTransportError(url.origin, error);
  }
}
async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
function readErrorBody(body) {
  if (!isRecord(body) || body.error == null) return null;
  const { error } = body;
  if (typeof error === "string") return { code: null, message: error };
  if (isRecord(error)) {
    const code = typeof error.code === "string" ? error.code : null;
    const message = typeof error.message === "string" ? error.message : code ?? JSON.stringify(error);
    const caller = isRecord(error.caller) && typeof error.caller.name === "string" ? {
      name: error.caller.name,
      ...typeof error.caller.code === "string" ? { code: error.caller.code } : {}
    } : void 0;
    return { code, message, caller };
  }
  return { code: null, message: String(error) };
}
function describeFailure(response, body, url, stage, token) {
  const { status } = response;
  const failure = readErrorBody(body);
  const code = failure?.code ?? null;
  const options = {
    status,
    code,
    caller: failure?.caller,
    rateLimit: readRateLimit(response, body)
  };
  const detail = failure?.message ? ` Server said: ${failure.message}` : "";
  if (status === 429) {
    return new CapabilityProxyError(
      appendEdgeRateLimitHeaders(
        failure?.message || `Kody API request failed with HTTP ${status} (${url.pathname}).`,
        response.headers
      ),
      options
    );
  }
  if (code === "execution_context_lease_invalid") {
    return new CapabilityProxyError(
      failure?.message ?? `Execution context hop lease was rejected with HTTP ${status} (${url.pathname}).`,
      options
    );
  }
  if (status === 401) {
    const message = isScopedApiToken(token) ? rejectedApiTokenMessage(detail) : `${rejectedOauthBearerMessage()}${detail}`;
    return new CapabilityProxyError(message, options);
  }
  if (code === "feature_disabled") {
    return new CapabilityProxyError(
      `${featureDisabledMessage()}${detail}`,
      options
    );
  }
  const profileDenial = profileDenialMessage({
    code,
    body,
    serverMessage: failure?.message
  });
  if (profileDenial) {
    return new CapabilityProxyError(profileDenial, options);
  }
  if (code === "insufficient_scope") {
    return new CapabilityProxyError(
      `${insufficientScopeMessage({
        ...readInsufficientScopeDetails(body),
        currentLifetime: currentStoredTokenLifetimeAlias(url.origin),
        localExecute: true
      })}${detail}`,
      options
    );
  }
  if (status === 403 && stage === "session") {
    return new CapabilityProxyError(
      capabilityProxyForbiddenMessage({
        code,
        serverMessage: failure?.message
      }),
      options
    );
  }
  if (status === 404 && stage === "session") {
    return new CapabilityProxyError(
      `CapabilityProxy was not found at ${url.href}. Local execute may not be deployed on this Kody API yet; check --api-url / KODY_API_URL.`,
      options
    );
  }
  return new CapabilityProxyError(
    failure?.message ?? `Kody API request failed with HTTP ${status} (${url.pathname}).`,
    options
  );
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export {
  parseCredentialFlags,
  sessionSupportsCredentialCallMap,
  missingCredentialCallMapFeatureMessage,
  appendEdgeRateLimitHeaders,
  summarizeNonJsonErrorBody,
  capabilityProxyCallPath,
  gatewayFetchUrlHeaderName,
  gatewayFetchMethodHeaderName,
  gatewayFetchPackageIdHeaderName,
  gatewayFetchHeadersHeaderName,
  gatewayFetchErrorHeaderName,
  secretResolutionHeaderName,
  readHopTransportTiming,
  capabilityProxyFetch,
  capabilityProxyOperationPath,
  CapabilityProxyError,
  assertTokenSafeApiUrl,
  capabilityProxyUrl,
  openCapabilityProxySession,
  callCapabilityProxy,
  callCapabilityProxyGatewayFetchStream,
  checkCredentialCallMap
};
