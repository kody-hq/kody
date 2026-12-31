import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  appendEdgeRateLimitHeaders,
  assertTokenSafeApiUrl,
  capabilityProxyCallPath,
  capabilityProxyUrl
} from "./chunk-5ITO4A65.js";
import {
  currentStoredTokenLifetimeAlias,
  insufficientScopeMessage,
  profileDenialMessage,
  readInsufficientScopeDetails,
  rejectedApiTokenMessage
} from "./chunk-BVPGVMHT.js";
import {
  cliApiHeaders,
  orgCpuBudgetExceededErrorCode,
  withCpuBudgetRetry
} from "./chunk-JKEQPHZU.js";
import {
  readRateLimit,
  readRetryAfterSeconds
} from "./chunk-KAHVE5CQ.js";
import {
  userCacheDir
} from "./chunk-YONLTW2W.js";
import {
  formatUnreachableApiMessage,
  networkErrorCauseCode,
  requestSentStatus
} from "./chunk-XGSAJ47H.js";
import {
  defaultApiUrl
} from "./chunk-G3ETQIRG.js";

// src/open-api-client.ts
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
function formatOpenApiHttpDebugLine(event) {
  const outcome = event.status === null ? `no response (${event.networkError ?? "network error"})` : `HTTP ${event.status}`;
  const parts = [
    `${event.method} ${event.url} -> ${outcome}`,
    ...event.code ? [`code ${event.code}`] : [],
    ...event.reason ? [`reason ${event.reason}`] : [],
    `request id ${event.requestId ?? "none"}`,
    `${(event.elapsedMs / 1e3).toFixed(1)} s`,
    `sent ${formatByteCount(event.requestBytes)}`
  ];
  return `debug: ${parts.join(", ")}`;
}
function formatByteCount(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}
var OpenApiError = class extends Error {
  status;
  code;
  retryAfterSeconds;
  rateLimit;
  /** `X-Kody-Request-Id` from the failed response, when there was one. */
  requestId;
  /** `error.details.reason` from the failed response, when there was one. */
  reason;
  /**
   * `error.details.run_id` / `idempotency_key`: an execute whose answer
   * failed after it started this run, so callers can follow it.
   */
  runId;
  idempotencyKey;
  /**
   * Set when `fetch` rejected before an HTTP response. `false` = connect
   * phase (nothing sent); `"unknown"` = body may have reached the server.
   */
  sent;
  constructor(message, options = {}) {
    super(message);
    this.name = "OpenApiError";
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.rateLimit = options.rateLimit;
    this.requestId = options.requestId ?? null;
    this.reason = options.reason ?? null;
    this.runId = options.runId ?? null;
    this.idempotencyKey = options.idempotencyKey ?? null;
    if (options.sent !== void 0) this.sent = options.sent;
  }
};
var InterruptedRead = class extends OpenApiError {
};
function interruptedConnection(error) {
  const code = networkErrorCauseCode(error);
  return code !== null && [
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    "UND_ERR_SOCKET",
    "ECONNRESET",
    "ETIMEDOUT",
    "EPIPE",
    "EAI_AGAIN"
  ].includes(code);
}
var openApiDocumentPath = "openapi.json";
var cliCredentialBootstrapRedeemOperationId = "cliCredentialBootstrapRedeem";
var openApiRouteCache = /* @__PURE__ */ new Map();
var openApiRouteCacheVersion = 1;
function openApiCacheDir() {
  return join(userCacheDir(), "openapi");
}
function sha256Hex(text) {
  return createHash("sha256").update(text).digest("hex");
}
function originPointerPath(origin) {
  return join(openApiCacheDir(), `${sha256Hex(origin)}.etag`);
}
function routeMapPath(etag) {
  return join(openApiCacheDir(), `${sha256Hex(etag)}.json`);
}
function isOperationRoute(value) {
  if (!value || typeof value !== "object") return false;
  const route = value;
  return typeof route.operationId === "string" && typeof route.method === "string" && typeof route.pathTemplate === "string" && Array.isArray(route.pathParamNames) && route.pathParamNames.every((name) => typeof name === "string");
}
async function readPersistedRoutes(origin) {
  try {
    const etag = (await readFile(originPointerPath(origin), "utf8")).trim();
    if (!etag) return null;
    const raw = JSON.parse(await readFile(routeMapPath(etag), "utf8"));
    if (!raw || typeof raw !== "object") return null;
    const entry = raw;
    if (entry.version !== openApiRouteCacheVersion || entry.etag !== etag)
      return null;
    if (!Array.isArray(entry.operations) || !entry.operations.every(isOperationRoute))
      return null;
    return {
      etag,
      operations: new Map(
        entry.operations.map((route) => [route.operationId, route])
      )
    };
  } catch {
    return null;
  }
}
async function persistRoutes(origin, previousEtag, entry) {
  if (!entry.etag) return;
  try {
    await mkdir(openApiCacheDir(), { recursive: true });
    await writeFile(
      routeMapPath(entry.etag),
      JSON.stringify({
        version: openApiRouteCacheVersion,
        etag: entry.etag,
        operations: [...entry.operations.values()]
      })
    );
    await writeFile(originPointerPath(origin), entry.etag);
    if (previousEtag && previousEtag !== entry.etag) {
      await rm(routeMapPath(previousEtag), { force: true });
    }
  } catch {
  }
}
async function openApiGet(input) {
  return openApiRequest({
    ...input,
    method: "GET",
    path: input.path,
    query: input.query
  });
}
async function openApiRequest(input) {
  const apiUrl = input.apiUrl || defaultApiUrl;
  assertTokenSafeApiUrl(apiUrl);
  const path = input.path.replace(/^\//, "");
  const url = capabilityProxyUrl(apiUrl, path);
  if (input.org) {
    url.searchParams.set("org", input.org);
  }
  if (input.query) {
    appendQueryParams(url.searchParams, input.query);
  }
  const method = input.method.toUpperCase();
  const headers = {
    accept: "application/json",
    authorization: `Bearer ${input.token}`,
    ...cliApiHeaders()
  };
  let body;
  if (input.body !== void 0 && method !== "GET" && method !== "HEAD") {
    headers["content-type"] = "application/json";
    body = JSON.stringify(input.body);
  }
  const fetchFn = input.fetchFn ?? fetch;
  const debugBase = {
    method,
    url: `${url.origin}${url.pathname}`,
    requestBytes: body ? Buffer.byteLength(body) : 0
  };
  const { response, responseBody, requestId } = await withCpuBudgetRetry({
    execute: async () => {
      const startedAt = Date.now();
      let res;
      try {
        res = await fetchFn(url, {
          method,
          headers,
          body,
          redirect: "error",
          ...input.signal ? { signal: input.signal } : {}
        });
      } catch (error) {
        input.signal?.throwIfAborted();
        input.onHttpDebug?.({
          ...debugBase,
          elapsedMs: Date.now() - startedAt,
          status: null,
          code: null,
          reason: null,
          requestId: null,
          networkError: error instanceof Error ? error.message : String(error)
        });
        const Failure = method === "GET" && interruptedConnection(error) ? InterruptedRead : OpenApiError;
        throw new Failure(
          formatUnreachableApiMessage({ origin: url.origin, error }),
          { sent: requestSentStatus(error) }
        );
      }
      const reqId = readApiResponseRequestId(res.headers);
      let parsedBody;
      try {
        parsedBody = await readJson(res);
      } catch (error) {
        input.signal?.throwIfAborted();
        if (method !== "GET" || !res.ok || !interruptedConnection(error))
          throw error;
        throw new InterruptedRead("The Kody API response was interrupted.", {
          status: res.status,
          requestId: reqId,
          retryAfterSeconds: readRetryAfterSeconds(res.headers.get("retry-after")) ?? void 0
        });
      }
      const failure = res.ok ? null : readErrorBody(parsedBody);
      input.onHttpDebug?.({
        ...debugBase,
        elapsedMs: Date.now() - startedAt,
        status: res.status,
        code: failure?.code ?? null,
        reason: failure?.reason ?? null,
        requestId: reqId
      });
      return { response: res, responseBody: parsedBody, requestId: reqId };
    },
    isOrgCpuBudgetExceeded: ({ response: res, responseBody: resBody }) => method === "POST" && (path === "v1/apps/fetch" || path === capabilityProxyCallPath) && res.status === 429 && readErrorBody(resBody)?.code === orgCpuBudgetExceededErrorCode,
    readRetryAfterHeader: ({ response: res }) => res.headers.get("retry-after"),
    options: input.cpuBudgetRetry
  });
  if (!response.ok) {
    throw describeOpenApiFailure(response, responseBody, url, requestId);
  }
  return responseBody;
}
var apiRequestIdHeader = "x-kody-request-id";
function readApiResponseRequestId(headers) {
  return headers.get(apiRequestIdHeader)?.trim() || headers.get("x-request-id")?.trim() || headers.get("cf-ray")?.trim() || null;
}
async function callOpenApiOperation(input) {
  const operationId = input.operationId.trim();
  if (!operationId) {
    throw new OpenApiError(
      "Provide an Open API operationId (e.g. usageGet, metaGetCurrentUser)."
    );
  }
  assertApiOperationAllowed(operationId);
  const apiUrl = input.apiUrl || defaultApiUrl;
  const operations = input.operations ?? await loadOpenApiOperations({
    apiUrl,
    fetchFn: input.fetchFn,
    signal: input.signal
  });
  const route = operations.get(operationId);
  if (!route) {
    throw new OpenApiError(
      `Unknown operationId "${operationId}". Operation ids are listed in ${capabilityProxyUrl(apiUrl, openApiDocumentPath).href} and match Kody capability names (plus token operations such as tokenCreate).`,
      { status: 404, code: "not_found" }
    );
  }
  const built = buildOpenApiHttpRequest({
    route,
    params: input.params ?? {}
  });
  const request = () => openApiRequest({
    token: input.token,
    apiUrl,
    fetchFn: input.fetchFn,
    signal: input.signal,
    ...input.onHttpDebug ? { onHttpDebug: input.onHttpDebug } : {},
    ...input.org ? { org: input.org } : {},
    method: built.method,
    path: built.path,
    query: built.query,
    body: built.body
  });
  const id = built.path.slice(built.path.lastIndexOf("/") + 1);
  if (built.method !== "GET" || !id || id === "." || id === ".." || !(operationId === "repoGet" && route.pathTemplate === "/v1/repos/{repo_id}" || operationId === "packageGet" && route.pathTemplate === "/v1/packages/{package_id}"))
    return request();
  for (let attempt = 0; ; attempt++) {
    input.signal?.throwIfAborted();
    try {
      return await request();
    } catch (error) {
      if (attempt >= 2 || !(error instanceof OpenApiError) || error.code !== null)
        throw error;
      const gateway = error.status !== null && [502, 504, 520, 521, 522, 523, 524].includes(error.status);
      if (!(error instanceof InterruptedRead) && !gateway) throw error;
      const seconds = error.retryAfterSeconds ?? 0;
      if (!Number.isFinite(seconds) || seconds > 5) throw error;
      await wait(Math.max(350 * (attempt + 1), seconds * 1e3), void 0, {
        signal: input.signal
      });
    }
  }
}
function assertApiOperationAllowed(operationId) {
  if (operationId === "secretLocalRead") {
    throw new OpenApiError(
      "Refusing to call secretLocalRead: it returns secret values. Use `kody secret get` or `kody run` instead.",
      { status: null, code: "refused" }
    );
  }
  if (operationId === cliCredentialBootstrapRedeemOperationId) {
    throw new OpenApiError(
      `Refusing to call ${cliCredentialBootstrapRedeemOperationId}: redeem returns a kody_at_\u2026 token that must not print to stdout. Use \`kody auth bootstrap --code <kody_bc_\u2026>\` instead (stores the token; never prints it).`,
      { status: null, code: "refused" }
    );
  }
}
function buildOpenApiHttpRequest(input) {
  const remaining = { ...input.params };
  const pathParams = {};
  for (const name of input.route.pathParamNames) {
    if (!(name in remaining) || remaining[name] === void 0 || remaining[name] === null) {
      throw new OpenApiError(
        `Missing required path parameter "${name}" for ${input.route.operationId} (${input.route.pathTemplate}).`
      );
    }
    pathParams[name] = String(remaining[name]);
    delete remaining[name];
  }
  const path = fillPathTemplate(input.route.pathTemplate, pathParams);
  const method = input.route.method.toUpperCase();
  if (apiOperationUsesQueryInputs(method)) {
    return {
      method,
      path,
      ...Object.keys(remaining).length > 0 ? { query: remaining } : {}
    };
  }
  return {
    method,
    path,
    body: remaining
  };
}
function apiOperationUsesQueryInputs(method) {
  const upper = method.toUpperCase();
  return upper === "GET" || upper === "DELETE";
}
async function loadOpenApiOperations(input) {
  const apiUrl = input.apiUrl || defaultApiUrl;
  assertTokenSafeApiUrl(apiUrl);
  const url = capabilityProxyUrl(apiUrl, openApiDocumentPath);
  const cacheKey = url.href;
  if (!input.bustCache) {
    const cached = openApiRouteCache.get(cacheKey);
    if (cached) return cached.operations;
  }
  const persisted = input.bustCache ? null : await readPersistedRoutes(cacheKey);
  const fetchFn = input.fetchFn ?? fetch;
  const usePersisted = (operations, why) => {
    const notice = input.notice ?? ((text) => process.stderr.write(text));
    notice(
      `kody: could not refresh OpenAPI from ${url.href} (${why}); using the route map cached from an earlier run. Newer API routes may be missing.
`
    );
    return operations;
  };
  let response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      redirect: "error",
      ...input.signal ? { signal: input.signal } : {},
      headers: {
        accept: "application/json",
        ...cliApiHeaders(),
        ...persisted?.etag ? { "if-none-match": persisted.etag } : {}
      }
    });
  } catch (error) {
    input.signal?.throwIfAborted();
    if (persisted) return usePersisted(persisted.operations, "unreachable");
    throw new OpenApiError(
      formatUnreachableApiMessage({ origin: url.origin, error }).replace(
        `Could not reach the Kody API at ${url.origin}`,
        `Could not load OpenAPI from ${url.href}`
      ),
      { sent: requestSentStatus(error) }
    );
  }
  if (response.status === 304 && persisted) {
    openApiRouteCache.set(cacheKey, persisted);
    return persisted.operations;
  }
  const rateLimited = response.status === 429;
  const retryAfter = rateLimited ? readRetryAfterSeconds(response.headers.get("retry-after")) : null;
  const status = `HTTP ${response.status}`;
  const failure = rateLimited && response.headers.has("RateLimit-Policy") ? appendEdgeRateLimitHeaders(status, response.headers) : retryAfter === null ? status : `${status}; retry after ${retryAfter}s`;
  if ((rateLimited || response.status >= 500) && persisted) {
    await response.body?.cancel().catch(() => void 0);
    return usePersisted(persisted.operations, failure);
  }
  const body = await readJson(response);
  if (!response.ok) {
    throw new OpenApiError(
      `Could not load OpenAPI from ${url.href} (${failure}).`,
      {
        status: response.status,
        retryAfterSeconds: retryAfter ?? void 0,
        requestId: readApiResponseRequestId(response.headers),
        rateLimit: readRateLimit(response, body)
      }
    );
  }
  const entry = {
    etag: response.headers.get("etag"),
    operations: indexOpenApiOperations(body)
  };
  openApiRouteCache.set(cacheKey, entry);
  await persistRoutes(cacheKey, persisted?.etag ?? null, entry);
  return entry.operations;
}
function indexOpenApiOperations(document) {
  if (!isRecord(document) || !isRecord(document.paths)) {
    throw new OpenApiError("OpenAPI document is missing a paths object.");
  }
  const operations = /* @__PURE__ */ new Map();
  for (const [pathTemplate, methods] of Object.entries(document.paths)) {
    if (!isRecord(methods)) continue;
    for (const [method, operation] of Object.entries(methods)) {
      if (!isRecord(operation)) continue;
      const operationId = typeof operation.operationId === "string" ? operation.operationId : "";
      if (!operationId) continue;
      operations.set(operationId, {
        operationId,
        method: method.toUpperCase(),
        pathTemplate,
        pathParamNames: pathParamNamesFromTemplate(pathTemplate)
      });
    }
  }
  return operations;
}
function clearOpenApiRouteCache() {
  openApiRouteCache.clear();
}
function pathParamNamesFromTemplate(pathTemplate) {
  const names = [];
  for (const match of pathTemplate.matchAll(/\{([^{}/]+)\}/g)) {
    const name = match[1];
    if (name) names.push(name);
  }
  return names;
}
function fillPathTemplate(pathTemplate, pathParams) {
  return pathTemplate.replace(/\{([^{}/]+)\}/g, (_full, name) => {
    const value = pathParams[name];
    if (value === void 0) {
      throw new OpenApiError(
        `Missing path parameter "${name}" for ${pathTemplate}.`
      );
    }
    return encodeURIComponent(value);
  });
}
function appendQueryParams(searchParams, query) {
  for (const [key, value] of Object.entries(query)) {
    if (value === void 0 || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (entry === void 0 || entry === null) continue;
        searchParams.append(key, stringifyQueryValue(entry));
      }
      continue;
    }
    searchParams.set(key, stringifyQueryValue(value));
  }
}
function stringifyQueryValue(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return JSON.stringify(value);
}
async function searchWithApiToken(input) {
  const body = await openApiRequest({
    token: input.token,
    ...input.apiUrl ? { apiUrl: input.apiUrl } : {},
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    ...input.org ? { org: input.org } : {},
    method: "POST",
    path: "v1/search/tool",
    body: {
      ...input.query ? { query: input.query } : {},
      ...input.domain ? { domain: input.domain } : {},
      ...input.limit !== void 0 ? { limit: input.limit } : {},
      ...input.entity ? { entity: input.entity } : {}
    }
  });
  return toolResultFromHttpBody(body);
}
function toolResultFromHttpBody(payload) {
  if (isRecord(payload) && Array.isArray(payload.content)) {
    return {
      content: payload.content,
      structuredContent: payload.structuredContent,
      isError: payload.isError === true
    };
  }
  const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: "text", text }],
    structuredContent: payload,
    isError: false
  };
}
async function whoamiWithApiToken(input) {
  const apiUrl = input.apiUrl || defaultApiUrl;
  const current = await openApiGet({
    ...input,
    apiUrl,
    path: "v1/tokens/current"
  });
  let user = null;
  let org = null;
  try {
    const me = await openApiGet({
      ...input,
      apiUrl,
      path: "v1/me"
    });
    user = {
      userId: String(me.user_id ?? ""),
      email: String(me.email ?? ""),
      displayName: String(me.display_name ?? "")
    };
    const meOrg = isRecord(me.org) ? me.org : null;
    const slug = typeof meOrg?.slug === "string" ? meOrg.slug.trim() : "";
    if (slug) {
      const kindFromServer = meOrg?.kind === "team" || meOrg?.kind === "personal" ? meOrg.kind : null;
      const personalFromServer = typeof meOrg?.personal === "boolean" ? meOrg.personal : null;
      const kind = kindFromServer ?? (personalFromServer === true ? "personal" : personalFromServer === false ? "team" : null);
      org = {
        slug,
        ...kind ? {
          kind,
          personal: kind === "personal"
        } : {}
      };
    }
  } catch (error) {
    if (!(error instanceof OpenApiError && error.status === 403)) throw error;
  }
  return {
    apiUrl,
    token: {
      id: String(current.id ?? ""),
      name: typeof current.name === "string" ? current.name : null,
      scopes: Array.isArray(current.scopes) ? current.scopes.filter(
        (scope) => typeof scope === "string"
      ) : [],
      expiresAt: typeof current.expires_at === "string" ? current.expires_at : null,
      maxExpiresAt: typeof current.max_expires_at === "string" ? current.max_expires_at : null
    },
    user,
    org
  };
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
  const none = {
    featureFlag: null,
    reason: null,
    runId: null,
    idempotencyKey: null
  };
  if (typeof error === "string") {
    return { code: null, message: error, ...none };
  }
  if (isRecord(error)) {
    const code = typeof error.code === "string" ? error.code : null;
    const message = typeof error.message === "string" ? error.message : code ?? JSON.stringify(error);
    const details = isRecord(error.details) ? error.details : {};
    const text = (value) => typeof value === "string" && value ? value : null;
    return {
      code,
      message,
      featureFlag: text(details.feature_flag),
      reason: text(details.reason),
      runId: text(details.run_id),
      idempotencyKey: text(details.idempotency_key)
    };
  }
  return { code: null, message: String(error), ...none };
}
function describeOpenApiFailure(response, body, url, requestId = null) {
  const { status, headers } = response;
  const failure = readErrorBody(body);
  const code = failure?.code ?? null;
  const meta = {
    status,
    code,
    retryAfterSeconds: readRetryAfterSeconds(headers.get("retry-after")) ?? void 0,
    rateLimit: readRateLimit(response, body),
    requestId,
    reason: failure?.reason ?? null,
    runId: failure?.runId ?? null,
    idempotencyKey: failure?.idempotencyKey ?? null
  };
  const detail = failure?.message ? ` Server said: ${failure.message}` : "";
  if (status === 429 && headers.has("RateLimit-Policy")) {
    return new OpenApiError(
      appendEdgeRateLimitHeaders(
        failure?.message || `Kody API request failed with HTTP ${status} (${url.pathname}).`,
        headers
      ),
      meta
    );
  }
  if (status === 401) {
    return new OpenApiError(rejectedApiTokenMessage(detail), meta);
  }
  const profileDenial = status === 403 ? profileDenialMessage({ code, body, serverMessage: failure?.message }) : null;
  if (profileDenial) return new OpenApiError(profileDenial, meta);
  if (status === 403 && code === "insufficient_scope") {
    return new OpenApiError(
      `${insufficientScopeMessage({
        ...readInsufficientScopeDetails(body),
        currentLifetime: currentStoredTokenLifetimeAlias(url.origin)
      })}${detail}`,
      meta
    );
  }
  if (code === "feature_disabled") {
    return new OpenApiError(`Kody returned feature_disabled.${detail}`, meta);
  }
  if (status === 404 && code === "feature_unavailable" && failure?.featureFlag === "kody-chat") {
    return new OpenApiError(
      "Kody Chat is unavailable for this account. Ask the account owner to check Kody Chat in Account \u2192 Experiments (/account/experiments). Do not enable the experiment on your own.",
      meta
    );
  }
  const message = failure?.message ?? `Kody API request failed with HTTP ${status} (${url.pathname}).`;
  return new OpenApiError(
    status >= 500 && requestId && !message.includes(requestId) ? `${message} (request id ${requestId})` : message,
    meta
  );
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export {
  formatOpenApiHttpDebugLine,
  OpenApiError,
  cliCredentialBootstrapRedeemOperationId,
  openApiGet,
  openApiRequest,
  callOpenApiOperation,
  assertApiOperationAllowed,
  buildOpenApiHttpRequest,
  loadOpenApiOperations,
  indexOpenApiOperations,
  clearOpenApiRouteCache,
  searchWithApiToken,
  whoamiWithApiToken
};
