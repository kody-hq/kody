import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  importMsw,
  loadPackageMocks
} from "./chunk-JK6F7QDF.js";
import {
  StructuredCliError
} from "./chunk-KHZYP6U4.js";

// src/mock/mock-fetch-gateway.ts
import { BlockList, isIP } from "node:net";
function parsePassthroughHosts(raw) {
  if (!raw?.trim()) return [];
  return [
    ...new Set(
      raw.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean)
    )
  ];
}
function createMockFetchGateway(input) {
  const passthroughHosts = input.passthroughHosts ?? [];
  const allowPrivateNetwork = input.allowPrivateNetwork === true;
  const passthroughAll = input.passthroughAll === true;
  const fetchFn = input.fetchFn ?? fetch;
  const mode = passthroughAll ? "passthrough-all" : "msw";
  return {
    enabled: !passthroughAll,
    mode,
    handlers: input.handlers,
    passthroughHosts,
    allowPrivateNetwork,
    handle: async (args, signal) => {
      const request = readGatewayRequest(args);
      return await dispatchMockGatewayFetch({
        handlers: input.handlers,
        passthroughHosts,
        allowPrivateNetwork,
        passthroughAll,
        request,
        fetchFn,
        signal,
        msw: input.msw
      });
    },
    handleAuthenticatedFetch: async (args, signal) => {
      const request = readAuthenticatedFetchRequest(args);
      return await dispatchMockGatewayFetch({
        handlers: input.handlers,
        passthroughHosts,
        allowPrivateNetwork,
        passthroughAll: false,
        request,
        fetchFn,
        signal,
        msw: input.msw
      });
    }
  };
}
async function dispatchMockGatewayFetch(input) {
  const method = (input.request.method ?? "GET").toUpperCase();
  const url = String(input.request.url ?? "");
  if (!url) {
    throw new StructuredCliError({
      code: "unmocked_request",
      message: "Mock gatewayFetch requires request.url.",
      target: "mock",
      fix: "Pass an absolute URL from ambient fetch."
    });
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new StructuredCliError({
      code: "unmocked_request",
      message: `Mock gatewayFetch URL is not absolute: ${JSON.stringify(url)}.`,
      target: "mock",
      where: `${method} ${url}`,
      fix: "Use an absolute https:// URL in package code under --target mock."
    });
  }
  const passthrough = input.passthroughAll === true || hostMatchesPassthrough(parsed.hostname, input.passthroughHosts);
  if (!passthrough && input.handlers.length > 0) {
    const headers = new Headers(input.request.headers ?? {});
    const body = input.request.bodyBase64 != null && input.request.bodyBase64 !== "" ? Buffer.from(input.request.bodyBase64, "base64") : void 0;
    const requestInit = {
      method,
      headers,
      ...body !== void 0 && method !== "GET" && method !== "HEAD" ? { body } : {},
      signal: input.signal
    };
    const request = new Request(parsed.href, requestInit);
    const { getResponse, isPassthroughResponse } = await importMsw(input.msw);
    const response = await getResponse([...input.handlers], request);
    if (response && !isPassthroughResponse(response)) {
      return await serializeResponse(response);
    }
    throw unmockedRequestError(method, parsed.href);
  }
  if (passthrough) {
    assertOutboundAllowed(parsed, input.allowPrivateNetwork);
    return await realNetworkFetch({
      request: input.request,
      method,
      url: parsed.href,
      fetchFn: input.fetchFn ?? fetch,
      signal: input.signal
    });
  }
  assertOutboundAllowed(parsed, input.allowPrivateNetwork);
  throw unmockedRequestError(method, parsed.href);
}
function readGatewayRequest(args) {
  const record = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const nested = record.request && typeof record.request === "object" && !Array.isArray(record.request) ? record.request : record;
  return {
    url: typeof nested.url === "string" ? nested.url : void 0,
    method: typeof nested.method === "string" ? nested.method : void 0,
    headers: nested.headers && typeof nested.headers === "object" && !Array.isArray(nested.headers) ? nested.headers : void 0,
    bodyBase64: typeof nested.bodyBase64 === "string" ? nested.bodyBase64 : void 0
  };
}
function readAuthenticatedFetchRequest(args) {
  const record = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const nested = record.request && typeof record.request === "object" && !Array.isArray(record.request) ? record.request : record;
  return {
    url: typeof nested.url === "string" ? nested.url : void 0,
    method: typeof nested.method === "string" ? nested.method : void 0,
    headers: nested.headers && typeof nested.headers === "object" && !Array.isArray(nested.headers) ? nested.headers : void 0,
    bodyBase64: typeof nested.bodyBase64 === "string" ? nested.bodyBase64 : void 0
  };
}
function hostMatchesPassthrough(hostname, hosts) {
  const target = hostname.toLowerCase();
  return hosts.some((entry) => {
    const normalized = entry.trim().toLowerCase();
    if (!normalized) return false;
    if (normalized.startsWith("*.")) {
      const suffix = normalized.slice(1);
      return target.endsWith(suffix) && target.length > suffix.length;
    }
    return target === normalized;
  });
}
function assertOutboundAllowed(url, allowPrivateNetwork) {
  if (allowPrivateNetwork) return;
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new StructuredCliError({
      code: "unmocked_request",
      message: `Mock outbound fetch refused for non-http(s) URL ${url.href}.`,
      target: "mock",
      where: url.href,
      fix: "Use http(s) URLs, or mock this request in .kody/mocks.ts."
    });
  }
  if (isPrivateOrLocalHost(url.hostname)) {
    throw new StructuredCliError({
      code: "unmocked_request",
      message: `Blocked private/local fetch to ${JSON.stringify(url.hostname)} under --target mock.`,
      target: "mock",
      where: url.href,
      fix: "Pass --allow-private-network, or mock this host in .kody/mocks.ts instead of hitting the private network."
    });
  }
}
var privateAddresses = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16]
]) {
  privateAddresses.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10]
]) {
  privateAddresses.addSubnet(network, prefix, "ipv6");
}
function isPrivateOrLocalHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return true;
  }
  const family = isIP(host);
  if (family === 0) return false;
  return privateAddresses.check(host, family === 4 ? "ipv4" : "ipv6");
}
async function realNetworkFetch(input) {
  const headers = new Headers(input.request.headers ?? {});
  headers.delete("x-kody-credential-client");
  const body = input.request.bodyBase64 != null && input.request.bodyBase64 !== "" ? Buffer.from(input.request.bodyBase64, "base64") : void 0;
  const response = await input.fetchFn(input.url, {
    method: input.method,
    headers,
    ...body !== void 0 && input.method !== "GET" && input.method !== "HEAD" ? { body } : {},
    signal: input.signal,
    redirect: "manual"
  });
  return await serializeResponse(response);
}
async function serializeResponse(response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    statusText: response.statusText,
    headers: Object.fromEntries(response.headers.entries()),
    bodyBase64: Buffer.from(bytes).toString("base64")
  };
}
function unmockedRequestError(method, url) {
  const stub = buildHandlerStub(method, url);
  const handlerLine = buildHandlerLine(method, url);
  return new StructuredCliError({
    code: "unmocked_request",
    message: `Unmocked ${method} ${url} under --target mock.`,
    target: "mock",
    where: `${method} ${url}`,
    fix: `Create or edit .kody/mocks.ts in the package root (next to package.json), or pass --passthrough ${safeHost(url)} for real network without secrets.

Ready-to-paste .kody/mocks.ts:

${stub}

Or append this handler to an existing handlers array:

${handlerLine}`,
    details: {
      method,
      url,
      handlerStub: stub,
      handlerLine,
      mocksPath: ".kody/mocks.ts"
    }
  });
}
function buildHandlerLine(method, url) {
  const httpMethod = httpMethodForStub(method);
  return `  http.${httpMethod}(${JSON.stringify(url)}, () =>
    HttpResponse.json({ /* TODO */ }, { status: 200 }),
  ),`;
}
function buildHandlerStub(method, url) {
  const httpMethod = httpMethodForStub(method);
  return [
    `import { http, HttpResponse } from 'msw'`,
    ``,
    `export const handlers = [`,
    `  http.${httpMethod}(${JSON.stringify(url)}, () =>`,
    `    HttpResponse.json({ /* TODO */ }, { status: 200 }),`,
    `  ),`,
    `]`
  ].join("\n");
}
function httpMethodForStub(method) {
  const verb = method.toLowerCase();
  return ["get", "post", "put", "patch", "delete", "options", "head"].includes(
    verb
  ) ? verb : "all";
}
function safeHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "example.com";
  }
}
function tryHandleMockGatewayFetchCall(input) {
  if (!input.gateway) return null;
  const pathKey = input.path.join(".");
  if (pathKey === "kody.gatewayFetch" || pathKey === "kody.gatewayFetchStream") {
    return input.gateway.handle(input.args[0], input.signal);
  }
  if (pathKey === "kody.authenticatedFetch") {
    return input.gateway.handleAuthenticatedFetch(input.args[0], input.signal);
  }
  return null;
}
async function resolveMockFetchGateway(input) {
  if (input.target !== "mock") return void 0;
  const msw = {
    ...input.msw,
    onInstall: (spec) => {
      input.onStatus?.(`Installing ${spec} for --target mock\u2026`);
      input.msw?.onInstall?.(spec);
    }
  };
  const loaded = input.packageRoot ? await loadPackageMocks(input.packageRoot, msw) : null;
  if (loaded) {
    input.onStatus?.(
      `Loaded ${loaded.handlers.length} MSW handler${loaded.handlers.length === 1 ? "" : "s"} from .kody/mocks.ts (outbound fetch fail-closed on mock).`
    );
    return createMockFetchGateway({
      handlers: loaded.handlers,
      passthroughHosts: input.passthroughHosts,
      allowPrivateNetwork: input.allowPrivateNetwork,
      passthroughAll: false,
      msw
    });
  }
  if (input.passthroughHosts?.length) {
    input.onStatus?.(
      `No .kody/mocks.ts \u2014 --passthrough hosts are unused until you add MSW handlers (ambient fetch uses public-network passthrough on mock).`
    );
  }
  return createMockFetchGateway({
    handlers: [],
    passthroughHosts: input.passthroughHosts,
    allowPrivateNetwork: input.allowPrivateNetwork,
    passthroughAll: true
  });
}

export {
  parsePassthroughHosts,
  createMockFetchGateway,
  dispatchMockGatewayFetch,
  hostMatchesPassthrough,
  unmockedRequestError,
  buildHandlerLine,
  buildHandlerStub,
  tryHandleMockGatewayFetchCall,
  resolveMockFetchGateway
};
