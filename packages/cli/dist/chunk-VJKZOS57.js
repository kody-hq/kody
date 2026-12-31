import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  certErrorCode,
  certErrorMessage,
  localExecuteGatewayFetchShimModuleName,
  localWorkerModuleNames,
  runSecretHeader,
  tlsFailureMessage
} from "./chunk-FE45LYH5.js";
import {
  localBridgeLanAuthorizePath,
  localBridgeTlsCheckPath
} from "./chunk-RNNGFGYN.js";
import {
  redact
} from "./chunk-YMQTU32J.js";
import {
  CapabilityProxyError,
  callCapabilityProxyGatewayFetchStream,
  gatewayFetchErrorHeaderName,
  gatewayFetchHeadersHeaderName,
  gatewayFetchMethodHeaderName,
  gatewayFetchPackageIdHeaderName,
  gatewayFetchUrlHeaderName,
  secretResolutionHeaderName
} from "./chunk-5ITO4A65.js";
import {
  parseJson,
  rateLimitOf,
  readRateLimit
} from "./chunk-KAHVE5CQ.js";

// src/local-runtime-bridge.ts
import {
  createServer
} from "node:http";
import { Readable } from "node:stream";
var localBridgeCallPath = "/call";
var localBridgeGatewayFetchPath = "/gateway-fetch";
var localBridgeHostFsPath = "/fs";
function gatewayHopMayHaveReachedOrigin(error) {
  return !(error instanceof CapabilityProxyError && error.sent === false);
}
async function startLocalRuntimeBridge(input) {
  const inFlight = new AbortController();
  const server = createServer(async (request, response) => {
    const replyJson = (status, body, headers = {}) => {
      response.writeHead(status, {
        "content-type": "application/json",
        ...headers
      });
      response.end(JSON.stringify(body));
    };
    const replyGatewayFetchError = (status, message, code, mayHaveReachedOrigin) => {
      replyJson(
        status,
        { error: { code, message, mayHaveReachedOrigin } },
        { "Cache-Control": "no-store", [gatewayFetchErrorHeaderName]: code }
      );
    };
    if (request.headers[runSecretHeader] !== input.runSecret) {
      replyJson(403, {
        error: "Forbidden: missing run secret. Only the workerd started by this kody process may call its bridge."
      });
      return;
    }
    if (request.method === "POST" && request.url === localBridgeCallPath) {
      try {
        const call = parseBridgeCall(await readBodyText(request));
        const result = await input.forwardCall(call, inFlight.signal);
        replyJson(200, { result });
      } catch (error) {
        const message = redact(
          error instanceof Error ? error.message : String(error)
        );
        const caller = error instanceof CapabilityProxyError ? error.caller : void 0;
        const wire = caller ? { ...caller, message } : error instanceof Error && "code" in error && typeof error.code === "string" && error.code && error.code !== "capability_error" ? { name: error.name, code: error.code, message } : message;
        const rateLimit = rateLimitOf(error);
        replyJson(200, {
          error: rateLimit ? {
            code: "rate_limited",
            ...typeof wire === "string" ? { message: wire } : wire,
            ...rateLimit
          } : wire
        });
      }
      return;
    }
    if (request.method === "POST" && request.url === localBridgeGatewayFetchPath) {
      const hop = new AbortController();
      const abortHop = () => hop.abort(new Error("The local gateway fetch was cancelled."));
      if (inFlight.signal.aborted) abortHop();
      else inFlight.signal.addEventListener("abort", abortHop, { once: true });
      response.once("close", () => {
        inFlight.signal.removeEventListener("abort", abortHop);
        if (!response.writableFinished) abortHop();
      });
      try {
        await input.forwardGatewayFetchStream({
          request,
          response,
          signal: hop.signal
        });
      } catch (error) {
        if (response.headersSent) {
          response.destroy(
            error instanceof Error ? error : new Error(String(error))
          );
          return;
        }
        const certCode = certErrorCode(error);
        replyGatewayFetchError(
          502,
          certCode ? certErrorMessage(certCode, "the Kody API") : redact(error instanceof Error ? error.message : String(error)),
          certCode ? "tls_certificate_error" : "gateway_fetch_failed",
          !certCode && gatewayHopMayHaveReachedOrigin(error)
        );
      }
      return;
    }
    if (request.method === "POST" && request.url === localBridgeTlsCheckPath) {
      try {
        const body = JSON.parse(await readBodyText(request));
        const host = typeof body.host === "string" ? body.host : "";
        const port = Number(body.port);
        if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
          replyJson(400, { message: null });
          return;
        }
        replyJson(200, await tlsFailureMessage({ host, port }));
      } catch {
        replyJson(200, { message: null });
      }
      return;
    }
    if (request.method === "POST" && request.url === localBridgeLanAuthorizePath) {
      try {
        const body = JSON.parse(await readBodyText(request));
        if (!input.authorizeLan || typeof body.capability !== "string" || typeof body.host !== "string" || typeof body.port !== "number") {
          replyJson(200, {
            ok: false,
            message: "This run has no named local network destinations."
          });
          return;
        }
        await input.authorizeLan({
          capability: body.capability,
          host: body.host,
          port: body.port
        });
        replyJson(200, { ok: true });
      } catch (error) {
        replyJson(200, {
          ok: false,
          message: redact(
            error instanceof Error ? error.message : String(error)
          )
        });
      }
      return;
    }
    if (request.method === "POST" && request.url === localBridgeHostFsPath && input.forwardHostFs) {
      try {
        const body = JSON.parse(await readBodyText(request));
        replyJson(200, { result: await input.forwardHostFs(body) });
      } catch (error) {
        const code = error?.code;
        replyJson(200, {
          error: {
            code: typeof code === "string" ? code : "EIO",
            message: error instanceof Error ? error.message : String(error)
          }
        });
      }
      return;
    }
    replyJson(404, {
      error: "Not found: the kody bridge only accepts POST /call and POST /gateway-fetch."
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => {
      inFlight.abort();
      server.closeAllConnections();
      server.close(() => resolve());
    })
  };
}
function parseBridgeCall(body) {
  const parsed = JSON.parse(body);
  if (!Array.isArray(parsed.path) || parsed.path.length === 0 || !parsed.path.every((segment) => typeof segment === "string")) {
    throw new Error("Invalid kody:runtime call path.");
  }
  return {
    path: parsed.path,
    args: Array.isArray(parsed.args) ? parsed.args : []
  };
}
async function readBodyText(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function readBodyBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
async function writeWebResponse(response, web) {
  const headers = {};
  web.headers.forEach((value, name) => {
    const existing = headers[name];
    if (existing === void 0) {
      headers[name] = value;
      return;
    }
    headers[name] = Array.isArray(existing) ? [...existing, value] : [existing, value];
  });
  response.writeHead(web.status, web.statusText, headers);
  if (!web.body) {
    response.end();
    return;
  }
  const nodeStream = Readable.fromWeb(web.body);
  await new Promise((resolve, reject) => {
    nodeStream.on("error", reject);
    response.on("error", reject);
    response.on("finish", () => resolve());
    response.on("close", () => {
      if (response.writableFinished) return;
      nodeStream.destroy();
      resolve();
    });
    nodeStream.pipe(response);
  });
}

// src/local-gateway-fetch-forward.ts
function headerValue(headers, name) {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}
async function forwardLocalGatewayFetchStream(input) {
  const url = headerValue(
    input.request.headers,
    gatewayFetchUrlHeaderName
  )?.trim();
  if (!url) {
    await writeWebResponse(
      input.response,
      Response.json(
        {
          error: {
            code: "invalid_request",
            message: "X-Kody-Gateway-Url is required and must be a non-empty absolute URL."
          }
        },
        {
          status: 400,
          headers: {
            "Cache-Control": "no-store",
            [gatewayFetchErrorHeaderName]: "invalid_request"
          }
        }
      )
    );
    return;
  }
  if (input.mockFetchGateway) {
    const body = await readBodyBuffer(input.request);
    const method2 = headerValue(
      input.request.headers,
      gatewayFetchMethodHeaderName
    )?.trim() || "GET";
    const packageId2 = headerValue(
      input.request.headers,
      gatewayFetchPackageIdHeaderName
    )?.trim();
    const rawHeaders2 = headerValue(
      input.request.headers,
      gatewayFetchHeadersHeaderName
    );
    let headers = {};
    if (rawHeaders2) {
      try {
        const parsed = JSON.parse(rawHeaders2);
        if (parsed != null && typeof parsed === "object" && !Array.isArray(parsed)) {
          headers = Object.fromEntries(
            Object.entries(parsed).flatMap(
              ([key, value]) => typeof value === "string" ? [[key, value]] : []
            )
          );
        }
      } catch {
        await writeWebResponse(
          input.response,
          Response.json(
            {
              error: {
                code: "invalid_request",
                message: "X-Kody-Gateway-Headers must be valid JSON: an object of header names to string values."
              }
            },
            {
              status: 400,
              headers: {
                "Cache-Control": "no-store",
                [gatewayFetchErrorHeaderName]: "invalid_request"
              }
            }
          )
        );
        return;
      }
    }
    const contentType2 = headerValue(input.request.headers, "content-type");
    if (contentType2) headers["content-type"] = contentType2;
    const resolution = headerValue(
      input.request.headers,
      secretResolutionHeaderName
    );
    if (resolution) headers[secretResolutionHeaderName] = resolution;
    const result = await input.mockFetchGateway.handle(
      {
        ...packageId2 ? { packageId: packageId2 } : {},
        request: {
          url,
          method: method2,
          headers,
          ...body.byteLength > 0 ? { bodyBase64: body.toString("base64") } : {}
        }
      },
      input.signal
    );
    const nullBody = result.status === 101 || result.status === 103 || result.status === 204 || result.status === 205 || result.status === 304;
    const bytes = Buffer.from(result.bodyBase64 ?? "", "base64");
    await writeWebResponse(
      input.response,
      new Response(nullBody ? null : bytes, {
        status: result.status,
        statusText: result.statusText,
        headers: result.headers
      })
    );
    return;
  }
  const method = headerValue(
    input.request.headers,
    gatewayFetchMethodHeaderName
  );
  const packageId = headerValue(
    input.request.headers,
    gatewayFetchPackageIdHeaderName
  );
  const rawHeaders = headerValue(
    input.request.headers,
    gatewayFetchHeadersHeaderName
  );
  let outboundHeaders;
  if (rawHeaders) {
    try {
      const parsed = JSON.parse(rawHeaders);
      if (parsed != null && typeof parsed === "object" && !Array.isArray(parsed)) {
        outboundHeaders = Object.fromEntries(
          Object.entries(parsed).flatMap(
            ([key, value]) => typeof value === "string" ? [[key, value]] : []
          )
        );
      }
    } catch {
      await writeWebResponse(
        input.response,
        Response.json(
          {
            error: {
              code: "invalid_request",
              message: "X-Kody-Gateway-Headers must be valid JSON: an object of header names to string values."
            }
          },
          {
            status: 400,
            headers: {
              "Cache-Control": "no-store",
              [gatewayFetchErrorHeaderName]: "invalid_request"
            }
          }
        )
      );
      return;
    }
  }
  const contentType = headerValue(input.request.headers, "content-type");
  const secretResolution = headerValue(
    input.request.headers,
    secretResolutionHeaderName
  );
  const contentLength = headerValue(input.request.headers, "content-length");
  const upstream = await callCapabilityProxyGatewayFetchStream({
    ...input.client,
    signal: input.signal,
    gateway: {
      url,
      ...method ? { method } : {},
      ...packageId ? { packageId } : {},
      ...outboundHeaders ? { headers: outboundHeaders } : {},
      ...input.pinnedCredentials ? { credentials: input.pinnedCredentials } : {},
      ...contentType ? { contentType } : {},
      ...secretResolution ? { secretResolution } : {}
    },
    body: input.request,
    ...contentLength ? { contentLength } : {}
  });
  await writeWebResponse(input.response, await withRateLimitFields(upstream));
}
async function withRateLimitFields(upstream) {
  if (upstream.status !== 429 || !upstream.headers.has(gatewayFetchErrorHeaderName)) {
    return upstream;
  }
  const text = await upstream.text();
  const body = parseJson(text);
  const rateLimit = readRateLimit(upstream, body);
  const headers = new Headers(upstream.headers);
  headers.delete("content-length");
  return new Response(
    rateLimit && typeof body?.error === "object" ? JSON.stringify({ error: { ...body.error, ...rateLimit } }) : text,
    { status: upstream.status, headers }
  );
}

// src/local-package-secret-write.ts
var localPackageScopedSecretWriteUnavailableMessage = "Package-scoped secretSet in local execution needs an explicit package: pass `package_id` (a saved package in this org). The local CapabilityProxy bridge does not attach package secret authority, so a write without `package_id` has no package to land in.";
var localPackageScopedSecretMutationUnavailableMessage = "Package-scoped secretSetMany, secretDelete, and secretDisconnect are not available in local execution: the local CapabilityProxy bridge does not attach package secret authority. Run them via hosted package execute, or use the account UI.";
var packageSecretMutations = /* @__PURE__ */ new Set([
  "secretSet",
  "secretSetMany",
  "secretDelete",
  "secretDisconnect"
]);
function firstArgRecord(args) {
  const first = args[0];
  if (first == null || typeof first !== "object" || Array.isArray(first)) {
    return null;
  }
  return first;
}
function hasPackageTarget(value) {
  return typeof value === "string" && value.trim() !== "";
}
function isPackageScope(value) {
  return typeof value === "string" && value.trim() === "package";
}
function localPackageScopedSecretWriteBlockReason(path, args) {
  if (path.length !== 2 || path[0] !== "kody") return null;
  const name = path[1];
  if (typeof name !== "string" || !packageSecretMutations.has(name)) return null;
  const record = firstArgRecord(args);
  if (!record) return null;
  if (name === "secretSetMany") {
    const secrets = record.secrets;
    if (!Array.isArray(secrets)) return null;
    const touchesPackage = secrets.some((entry) => {
      if (entry == null || typeof entry !== "object" || Array.isArray(entry)) {
        return false;
      }
      return isPackageScope(entry.scope);
    });
    return touchesPackage ? localPackageScopedSecretMutationUnavailableMessage : null;
  }
  if (name === "secretSet" && hasPackageTarget(record.package_id)) return null;
  if (!isPackageScope(record.scope)) return null;
  return name === "secretSet" ? localPackageScopedSecretWriteUnavailableMessage : localPackageScopedSecretMutationUnavailableMessage;
}
function assertLocalPackageScopedSecretWriteAllowed(path, args) {
  const reason = localPackageScopedSecretWriteBlockReason(path, args);
  if (reason) throw new Error(reason);
}

// src/mock/install-mock-fetch-shim.ts
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// src/mock/mock-gateway-fetch-shim.ts
function createMockGatewayFetchShimSource() {
  return `
import { kody } from ${JSON.stringify(localWorkerModuleNames.runtime)};

const __kodyNativeFetch = globalThis.fetch.bind(globalThis);
const __kodyNullBodyStatuses = new Set([101, 103, 204, 205, 304]);

function __kodyBytesToBase64(bytes) {
	let binary = '';
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
	return btoa(binary);
}

function __kodyBase64ToBytes(value) {
	const binary = atob(String(value ?? ''));
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

async function __kodyBodyToBytes(body) {
	if (body == null) return null;
	if (typeof body === 'string') return new TextEncoder().encode(body);
	if (body instanceof Uint8Array) return body;
	if (body instanceof ArrayBuffer) return new Uint8Array(body);
	if (ArrayBuffer.isView(body)) {
		return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
	}
	if (typeof Blob !== 'undefined' && body instanceof Blob) {
		return new Uint8Array(await body.arrayBuffer());
	}
	if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
		return new TextEncoder().encode(body.toString());
	}
	if (body && typeof body.getReader === 'function') {
		return new Uint8Array(await new Response(body).arrayBuffer());
	}
	if (typeof FormData !== 'undefined' && body instanceof FormData) {
		throw new Error(
			'Mock fetch gateway does not support FormData bodies yet; use Uint8Array, Blob, or string.',
		);
	}
	throw new Error('Mock fetch gateway could not serialize the request body.');
}

globalThis.fetch = async (input, init) => {
	let url;
	let method = 'GET';
	let headers = {};
	let bodyBytes = null;
	if (typeof input === 'string' || input instanceof URL) {
		url = String(input);
		method = String(init?.method ?? 'GET');
		headers = Object.fromEntries(new Headers(init?.headers).entries());
		if (init?.body != null) bodyBytes = await __kodyBodyToBytes(init.body);
	} else {
		const merged = new Request(input, init);
		url = merged.url;
		method = merged.method;
		headers = Object.fromEntries(merged.headers.entries());
		if (method !== 'GET' && method !== 'HEAD') {
			bodyBytes = new Uint8Array(await merged.arrayBuffer());
		}
	}
	const result = await kody.gatewayFetch({
		request: {
			url,
			method,
			headers,
			...(bodyBytes != null ? { bodyBase64: __kodyBytesToBase64(bodyBytes) } : {}),
		},
	});
	const bytes = __kodyBase64ToBytes(result.bodyBase64 ?? '');
	return new Response(
		__kodyNullBodyStatuses.has(result.status) ? null : bytes,
		{
			status: result.status,
			statusText: result.statusText ?? '',
			headers: result.headers ?? {},
		},
	);
};

// Retain a reference so workerd keeps the binding available for debugging.
void __kodyNativeFetch;
export {};
`.trimStart();
}

// src/mock/install-mock-fetch-shim.ts
var mockShimFileName = "mock-gateway-fetch-shim.js";
var mockGatewayFetchShimModuleName = ".__kody_mock_gateway_fetch__.js";
async function installMockFetchShimModules(input) {
  const withoutDup = input.packageModules.filter(
    (module) => module.name !== mockGatewayFetchShimModuleName
  );
  await writeFile(
    join(input.workDir, mockShimFileName),
    createMockGatewayFetchShimSource()
  );
  const originShimNames = withoutDup.map((module) => module.name).filter((name) => name === localExecuteGatewayFetchShimModuleName);
  return {
    packageModules: [
      ...withoutDup,
      {
        name: mockGatewayFetchShimModuleName,
        file: mockShimFileName
      }
    ],
    // Origin first (runtime re-exports + secret wrap), mock last so ambient
    // fetch is fail-closed through the Node MSW gateway.
    sideEffectModules: [...originShimNames, mockGatewayFetchShimModuleName]
  };
}

export {
  startLocalRuntimeBridge,
  forwardLocalGatewayFetchStream,
  assertLocalPackageScopedSecretWriteAllowed,
  installMockFetchShimModules
};
