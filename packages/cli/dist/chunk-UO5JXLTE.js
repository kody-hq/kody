import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  appLogMarker,
  devRequestIdHeader,
  kodyDevErrorHeader,
  packageAppOwnCookieNameSource
} from "./chunk-WM4K5HYT.js";
import {
  parseKodyPackageSpecifier,
  tryLoadSelfManifest
} from "./chunk-PTSW3DVO.js";
import {
  assertLocalPackageScopedSecretWriteAllowed,
  forwardLocalGatewayFetchStream,
  installMockFetchShimModules,
  startLocalRuntimeBridge
} from "./chunk-VJKZOS57.js";
import {
  bundleLocalUserModuleWithInputs
} from "./chunk-2LOZGNNH.js";
import {
  bundledWasmPackageModules,
  createRuntimeFlatAliasSource,
  createWorkerdConfig,
  credentialClientRuntimeSource,
  kodyRuntimeStorageSymbolDescription,
  localExecuteGatewayFetchShimModuleName,
  localGatewayFetchStreamRuntimeSource,
  localRuntimeCallSource,
  localRuntimeResultErrorSource,
  localWorkerModuleNames,
  mintedClientSource,
  resolveLocalPackageGraph,
  runSecretEnvVar,
  runSecretHeader,
  writePackageModuleFiles
} from "./chunk-FE45LYH5.js";
import {
  resolveMockFetchGateway,
  tryHandleMockGatewayFetchCall
} from "./chunk-Z3HJEKAM.js";
import {
  createEgressGateSource,
  egressGateModuleName,
  egressNeedsPrivateNetwork,
  localExecuteEgressPolicy
} from "./chunk-RNNGFGYN.js";
import {
  redact
} from "./chunk-YMQTU32J.js";
import {
  callOpenApiOperation
} from "./chunk-AVZBNYZ7.js";
import {
  assertTokenSafeApiUrl,
  callCapabilityProxy
} from "./chunk-5ITO4A65.js";
import {
  WorkerdEnvironmentError,
  ensureExecuteWorkerdBinary
} from "./chunk-YONLTW2W.js";
import {
  apiTokenEnvVar
} from "./chunk-G3ETQIRG.js";

// src/local-package-run.ts
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// src/dev/dev-proxy-origin.ts
var devPublicUrlHeader = "x-kody-dev-public-url";
var forwardingHeaderNames = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-forwarded-prefix",
  "x-real-ip"
];
function normalizeHostHeader(value) {
  if (!value) return null;
  const first = value.split(",")[0]?.trim().toLowerCase() ?? "";
  if (!first) return null;
  return first;
}
function defaultLoopbackHostAliases(trustedHost) {
  const parsed = splitHostPort(trustedHost);
  if (!parsed) return [];
  const { hostname, portSuffix } = parsed;
  if (!isLoopbackHostname(hostname)) return [];
  const aliases = /* @__PURE__ */ new Set();
  for (const name of ["127.0.0.1", "localhost", "[::1]"]) {
    if (name === hostname) continue;
    aliases.add(`${name}${portSuffix}`);
  }
  return [...aliases];
}
function resolveAllowedDevHost(input) {
  const incoming = normalizeHostHeader(input.incomingHost);
  if (!incoming) return null;
  const trusted = normalizeHostHeader(input.trustedHost);
  const allowed = /* @__PURE__ */ new Set([
    trusted,
    ...defaultLoopbackHostAliases(input.trustedHost).map(
      (alias) => normalizeHostHeader(alias)
    ),
    ...(input.aliases ?? []).map((alias) => normalizeHostHeader(alias)).filter((alias) => Boolean(alias))
  ]);
  for (const host of allowed) {
    if (host === incoming) return host;
  }
  return null;
}
function buildTrustedDevPublicUrl(input) {
  const url = new URL(input.hostedUrl);
  url.pathname = input.restPath;
  url.search = input.search;
  return url.href;
}
function buildTrustedDevForwardUrl(input) {
  const url = new URL(input.baseUrl);
  url.pathname = input.restPath;
  url.search = input.search;
  return url.href;
}
function trustedDevHostFromHostedUrl(hostedUrl) {
  const url = new URL(hostedUrl);
  return url.host;
}
function buildDevProxyUpstreamHeaders(input) {
  const headers = {
    ...input.incoming
  };
  for (const name of forwardingHeaderNames) {
    delete headers[name];
  }
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (lower.startsWith("x-kody-dev-") || lower === runSecretHeader) {
      delete headers[key];
    }
  }
  headers.host = input.trustedHost;
  headers[devPublicUrlHeader] = input.publicUrl;
  headers[runSecretHeader] = input.runSecret;
  headers[devRequestIdHeader] = input.requestId;
  return headers;
}
function isLoopbackHostname(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}
function splitHostPort(hostHeader) {
  const normalized = normalizeHostHeader(hostHeader);
  if (!normalized) return null;
  if (normalized.startsWith("[")) {
    const end = normalized.indexOf("]");
    if (end === -1) return null;
    const hostname = normalized.slice(0, end + 1);
    const rest = normalized.slice(end + 1);
    const portSuffix = rest.startsWith(":") ? rest : "";
    return { hostname, portSuffix };
  }
  const colon = normalized.lastIndexOf(":");
  if (colon === -1) return { hostname: normalized, portSuffix: "" };
  return {
    hostname: normalized.slice(0, colon),
    portSuffix: normalized.slice(colon)
  };
}

// src/package-local-runtime-source.ts
var prodTargetWontDoDocsUrl = "https://kody.codes/docs/package-apps#won-t-do-storage-secrets-email-events-and-packages-on-target-prod";
var prodPackageStorageUnsupportedMessage = `packageStorage() is intentionally unsupported on --target prod: the working tree is unpublished, so hosted storage cannot trust it. Use \`--target mock\` for scratch storage, or publish and use appFetch. See ${prodTargetWontDoDocsUrl}`;
var prodPackageSecretsUnsupportedMessage = `packageSecrets is intentionally unsupported on --target prod: the working tree is unpublished, so hosted secrets cannot trust it. Use \`kody dev --target mock\` for placeholder secrets, or publish and use appFetch. See ${prodTargetWontDoDocsUrl}`;
function createPackageLocalRuntimeModuleSource(input) {
  const ctxLiteral = JSON.stringify(input.packageContext);
  const packageBinding = typeof input.packageBinding === "string" && input.packageBinding.startsWith("kpb1.") ? input.packageBinding : null;
  const packageBindingLiteral = JSON.stringify(packageBinding);
  const storageBlock = input.mockStorage ? `
export function packageStorage() {
	return {
		async get(key) {
			const result = await __kodyCall(['kody', '__mockPackageStorageGet'], [{ key: String(key) }]);
			return result?.value ?? null;
		},
		async set(key, value) {
			await __kodyCall(['kody', '__mockPackageStorageSet'], [{ key: String(key), value }]);
		},
		async delete(key) {
			const result = await __kodyCall(['kody', '__mockPackageStorageDelete'], [{ key: String(key) }]);
			return Boolean(result?.deleted);
		},
		async list() {
			const result = await __kodyCall(['kody', '__mockPackageStorageList'], [{}]);
			return result?.entries ?? [];
		},
		/** Scratch SQLite bucket (same shape hosted packageStorage().sql returns). */
		async sql(query, bindings = []) {
			const result = await __kodyCall(
				['kody', '__mockPackageStorageSql'],
				[{ query: String(query), bindings: Array.isArray(bindings) ? bindings : [] }],
			);
			return result;
		},
		async sqlBatch(statements) {
			return await __kodyCall(['kody', '__mockPackageStorageSqlBatch'], [{ statements }]);
		},
	};
}

/** Read-only handle: get, list, and read-only SQL. The mock rejects writes. */
export function readOnlyPackageStorage() {
	return {
		id: 'package:' + encodeURIComponent(packageContext.packageId),
		readOnly: true,
		async get(key) {
			const result = await __kodyCall(['kody', '__mockPackageStorageGet'], [{ key: String(key), readOnly: true }]);
			return result?.value ?? null;
		},
		async list() {
			const result = await __kodyCall(['kody', '__mockPackageStorageList'], [{ readOnly: true }]);
			return result?.entries ?? [];
		},
		async sql(query, bindings = []) {
			return await __kodyCall(
				['kody', '__mockPackageStorageSql'],
				[{ query: String(query), bindings: Array.isArray(bindings) ? bindings : [], readOnly: true }],
			);
		},
	};
}
` : `
export function packageStorage() {
	throw new Error(${JSON.stringify(prodPackageStorageUnsupportedMessage)});
}

export function readOnlyPackageStorage() {
	throw new Error(${JSON.stringify(prodPackageStorageUnsupportedMessage)});
}
`;
  return `
import { AsyncLocalStorage } from 'node:async_hooks';

${localGatewayFetchStreamRuntimeSource({
    callUnavailableMessage: "kody:runtime is only available while a local package run is in progress."
  })}

function __kodyLocalMcpNamespace(path) {
	return new Proxy(function () {}, {
		get(_target, property) {
			if (typeof property === 'symbol' || property === 'then' || property === 'toJSON') {
				return undefined;
			}
			return __kodyLocalMcpNamespace([...path, property]);
		},
		apply(_target, _thisArg, args) {
			// kody.mcp.<server>.$tools.<tool>(args): the host acts as this package's
			// signed binding. Older hosts ignore the second argument.
			return __kodyCall(
				path,
				__kodyPackageBinding &&
					(path.length === 4 || (path.length === 5 && path[3] === '$tools'))
					? [args[0], { ...(args[1] && typeof args[1] === 'object' ? args[1] : {}), packageBinding: __kodyPackageBinding }]
					: args,
			);
		},
	});
}

const __kodyRootNamespace = __kodyNamespace(['kody']);
export const kody = new Proxy(__kodyRootNamespace, {
	get(target, property, receiver) {
		if (property === 'mcp') return __kodyLocalMcpNamespace(['kody', 'mcp']);
		return Reflect.get(target, property, receiver);
	},
});

export const workflows = {
	create: async (input) => await __kodyCall(['workflows', 'create'], [input ?? {}]),
};

export const packages = null;
${storageBlock}

function __kodyPackageSecretsUnavailable() {
	throw new Error(${JSON.stringify(
    input.mockStorage ? "packageSecrets is not available in this local package context on the CLI mock bridge." : prodPackageSecretsUnsupportedMessage
  )});
}

export const packageSecrets = {
	get: async () => __kodyPackageSecretsUnavailable(),
	has: async () => __kodyPackageSecretsUnavailable(),
};
export const packageContext = Object.freeze(${ctxLiteral});
export const email = null;

// Signed binding from package-graph only (never a bare package UUID). Origin
// verifies via authorizeLocalExecutePackageBinding.
const __kodyPackageBinding = ${packageBindingLiteral};

export const events = {
	dispatch: async (payload) => {
		${input.mockStorage ? `return await __kodyCall(['kody', 'packageEventDispatch'], [payload ?? {}]);` : `if (!__kodyPackageBinding) {
			throw new Error(
				'events.dispatch requires a published package binding. Publish the package first or call an export from the saved package.',
			);
		}
		return await __kodyCall(['kody', 'packageEventDispatch'], [{ ...(payload ?? {}), packageId: __kodyPackageBinding }]);`}
	},
};

const __kodyNullBodyStatuses = new Set([204, 205, 304]);

function __kodyBytesToBase64(bytes) {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 1) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

function __kodyBase64ToBytes(value) {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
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
			'Local package createAuthenticatedFetch does not support FormData bodies yet; use Uint8Array, Blob, or string.',
		);
	}
	throw new Error(
		'Local package createAuthenticatedFetch could not serialize the request body.',
	);
}

/**
 * Match local-execute: hop through CapabilityProxy \`kody.authenticatedFetch\`
 * (not a non-existent \`kody.createAuthenticatedFetch\` runtime function).
 */
export async function createAuthenticatedFetch(providerName) {
	const name = String(providerName ?? '').trim();
	if (!name) {
		throw new Error('Integration name is required.');
	}
	return async (input, init) => {
		let url;
		let method = 'GET';
		let headers = {};
		let bodyBytes = null;
		if (typeof input === 'string' || input instanceof URL) {
			url = String(input);
			method = String(init?.method ?? 'GET');
			headers = Object.fromEntries(new Headers(init?.headers).entries());
			if (init?.body != null) {
				bodyBytes = await __kodyBodyToBytes(init.body);
			}
		} else {
			const merged = new Request(input, init);
			url = merged.url;
			method = merged.method;
			headers = Object.fromEntries(merged.headers.entries());
			if (method !== 'GET' && method !== 'HEAD') {
				bodyBytes = new Uint8Array(await merged.arrayBuffer());
			}
		}
		const result = await __kodyCall(['kody', 'authenticatedFetch'], [{
			providerName: name,
			...(__kodyPackageBinding ? { packageId: __kodyPackageBinding } : {}),
			request: {
				url,
				method,
				headers,
				...(bodyBytes != null
					? { bodyBase64: __kodyBytesToBase64(bodyBytes) }
					: {}),
			},
		}]);
		const bytes = __kodyBase64ToBytes(result.bodyBase64 ?? '');
		return new Response(
			__kodyNullBodyStatuses.has(result.status) ? null : bytes,
			{
				status: result.status,
				statusText: result.statusText,
				headers: result.headers,
			},
		);
	};
}

export const secretHeaders = {
	bearer(input) {
		const name = String(input?.name ?? input ?? '').trim();
		if (!name) throw new Error('secretHeaders.bearer requires a secret name.');
		const scope =
			typeof input?.scope === 'string' && input.scope.trim()
				? input.scope.trim()
				: null;
		return scope
			? \`{{secret-bearer:\${name}|scope=\${scope}}}\`
			: \`{{secret-bearer:\${name}}}\`;
	},
	basic(input) {
		const usernameSecret = String(input?.usernameSecret ?? '').trim();
		const passwordSecret = String(input?.passwordSecret ?? '').trim();
		if (!usernameSecret || !passwordSecret) {
			throw new Error(
				'secretHeaders.basic requires usernameSecret and passwordSecret.',
			);
		}
		const scope =
			typeof input?.scope === 'string' && input.scope.trim()
				? input.scope.trim()
				: null;
		return scope
			? \`{{secret-basic:username=\${usernameSecret},password=\${passwordSecret}|scope=\${scope}}}\`
			: \`{{secret-basic:username=\${usernameSecret},password=\${passwordSecret}}}\`;
	},
};

${mintedClientSource}
export async function oauthClientCredentials(input) {
	const { packageId: _ignored, ...rest } = input ?? {};
	return __kodyLocalGrant(rest, args => __kodyCall(['kody', 'oauthClientCredentials'], [{
        ...args,
		...(__kodyPackageBinding ? { packageId: __kodyPackageBinding } : {}),
	}]), fetch);
}

${credentialClientRuntimeSource}
const __kodyCredentialRuntime = __kodyCreateCredentialRuntime(
	(name, args) => __kodyCall(['kody', name], [args ?? {}]),
	undefined,
	{ reuseClients: true },
);
export const credential = __kodyCredentialRuntime.credential;
export const credentials = __kodyCredentialRuntime.credentials;

const __kodyRuntimeStorageSymbol = Symbol.for(${JSON.stringify(kodyRuntimeStorageSymbolDescription)});
const __globalAny = globalThis;
const __kodyRuntimeStorage =
	__globalAny[__kodyRuntimeStorageSymbol] ??
	(__globalAny[__kodyRuntimeStorageSymbol] = new AsyncLocalStorage());

export function hasScope(request, scope) {
	if (typeof scope !== 'string') return false;
	try {
		const raw = request?.headers?.get('X-Kody-Visitor');
		if (!raw) return false;
		const visitor = JSON.parse(raw);
		return (
			typeof visitor?.userId === 'string' &&
			visitor.userId.length > 0 &&
			Array.isArray(visitor.scopes) &&
			visitor.scopes.includes(scope)
		);
	} catch {
		return false;
	}
}
export function hasVisitorCredential(request, key) {
	return typeof key === 'string' && hasScope(request, \`need:\${key}\`);
}

const __kodyRuntimeDefault = Object.freeze({
	kody,
	hasScope,
	hasVisitorCredential,
	packageStorage,
	readOnlyPackageStorage,
	createAuthenticatedFetch,
	secretHeaders,
	oauthClientCredentials,
	credential,
	credentials,
	packageContext,
	packageSecrets,
	email,
	workflows,
	packages,
	events,
});
export default __kodyRuntimeDefault;
export const KodyRuntime = Object.freeze({ defaultValue: __kodyRuntimeDefault });

export function __kodyRunInLocalRuntime(callback) {
	return __kodyRuntimeStorage.run(__kodyRuntimeDefault, callback);
}

// Keep unused helpers referenced so esbuild/workerd does not strip them in future.
void __kodyNullBodyStatuses;
void __kodyBytesToBase64;
void __kodyBase64ToBytes;
`.trimStart();
}
function createPackageModuleEntrySource(input = {}) {
  const sideEffectImports = [...new Set(input.sideEffectModules ?? [])].filter((name) => typeof name === "string" && name.trim().length > 0).map((name) => `import ${JSON.stringify(name)};`).join("\n");
  const sideEffectBlock = sideEffectImports ? `${sideEffectImports}
` : "";
  return `
${sideEffectBlock}import {
	__kodyInstallLocalBridge,
	__kodyRunInLocalRuntime,
} from ${JSON.stringify(localWorkerModuleNames.runtime)};

const __kodyRunSecretHeader = ${JSON.stringify(runSecretHeader)};
${localRuntimeCallSource}
${localRuntimeResultErrorSource}
let __kodyClaimed = false;

function __kodyFormatLogArgs(args) {
	return args.map(String).join(' ');
}

export default {
	async fetch(request, env) {
		const secret = env.${runSecretEnvVar};
		if (__kodyClaimed || !secret || request.headers.get(__kodyRunSecretHeader) !== secret) {
			return new Response('Forbidden: missing run secret, or this one-shot run was already claimed. Only the kody process that started this workerd may call it.', { status: 403 });
		}
		__kodyClaimed = true;
		const { params } = await request.json();
		__kodyInstallLocalBridge({
			call: (path, args) => __kodyCallLocalBridge(env.KODY_BRIDGE, secret, path, args),
			gatewayFetch: async (init) => {
				const headers = new Headers(init?.headers);
				headers.set(__kodyRunSecretHeader, secret);
				return await env.KODY_BRIDGE.fetch('http://kody-bridge/gateway-fetch', {
					...init,
					method: 'POST',
					headers,
				});
			},
		});
		const logs = [];
		const nativeConsole = globalThis.console;
		globalThis.console = {
			...nativeConsole,
			log: (...a) => { logs.push(__kodyFormatLogArgs(a)); },
			info: (...a) => { logs.push('[info] ' + __kodyFormatLogArgs(a)); },
			debug: (...a) => { logs.push('[debug] ' + __kodyFormatLogArgs(a)); },
			warn: (...a) => { logs.push('[warn] ' + __kodyFormatLogArgs(a)); },
			error: (...a) => { logs.push('[error] ' + __kodyFormatLogArgs(a)); },
		};
		try {
			const result = await __kodyRunInLocalRuntime(async () => {
				const module = await import(${JSON.stringify(`./${localWorkerModuleNames.user}`)});
				if (typeof module?.default !== 'function') {
					throw new Error('Package modules must default export a function.');
				}
				return await module.default(params);
			});
			return new Response(JSON.stringify({ result, logs }), {
				headers: { 'content-type': 'application/json' },
			});
		} catch (error) {
			return Response.json({ error: __kodyLocalResultError(error), logs });
		} finally {
			globalThis.console = nativeConsole;
		}
	},
};
`.trimStart();
}
function createPackageAppEntrySource(input = {}) {
  const sideEffectImports = [...new Set(input.sideEffectModules ?? [])].filter((name) => typeof name === "string" && name.trim().length > 0).map((name) => `import ${JSON.stringify(name)};`).join("\n");
  const sideEffectBlock = sideEffectImports ? `${sideEffectImports}
` : "";
  return `
${sideEffectBlock}import { AsyncLocalStorage } from 'node:async_hooks';
import { formatWithOptions } from 'node:util';
import {
	__kodyInstallLocalBridge,
	__kodyRunInLocalRuntime,
	packageContext as __kodyPackageContext,
} from ${JSON.stringify(localWorkerModuleNames.runtime)};

const __kodyRunSecretHeader = ${JSON.stringify(runSecretHeader)};
const __kodyRequestIdHeader = ${JSON.stringify(devRequestIdHeader)};
const __kodyPublicUrlHeader = ${JSON.stringify(devPublicUrlHeader)};
const __kodyDevErrorHeader = ${JSON.stringify(kodyDevErrorHeader)};
const __kodyLogMarker = ${JSON.stringify(appLogMarker)};
const __kodyDevRequest = new AsyncLocalStorage();
const __kodyNativeConsole = globalThis.console;

function __kodyFormatArgs(args) {
	try {
		return formatWithOptions({ colors: false, depth: 6 }, ...args);
	} catch {
		return args.map((value) => String(value)).join(' ');
	}
}

function __kodyDevLog(level, args) {
	const request = __kodyDevRequest.getStore() ?? null;
	__kodyNativeConsole.log(
		__kodyLogMarker + JSON.stringify({ level, message: __kodyFormatArgs(args), request }),
	);
}

const __kodyDevConsole = Object.create(__kodyNativeConsole);
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
	__kodyDevConsole[level] = (...args) => __kodyDevLog(level, args);
}
globalThis.console = __kodyDevConsole;

function __kodyResolveFetch(module) {
	if (typeof module?.default === 'function') return module.default.bind(module);
	if (module?.default && typeof module.default.fetch === 'function') {
		return module.default.fetch.bind(module.default);
	}
	if (typeof module?.fetch === 'function') return module.fetch.bind(module);
	throw new Error(
		'kody.app.entry must default-export a fetch handler, { fetch }, or a named fetch export.',
	);
}

function __kodyErrorResponse(error) {
	const value = error instanceof Error ? error : new Error(String(error));
	return new Response(
		JSON.stringify({ name: value.name, message: value.message, stack: value.stack ?? String(value) }),
		{
			status: 500,
			headers: { 'content-type': 'application/json', [__kodyDevErrorHeader]: '1' },
		},
	);
}

${packageAppOwnCookieNameSource}

// Like the hosted app host: the app only sees and sets cookies named with its
// packageContext.cookiePrefix. Dropped Set-Cookie names are reported to the CLI.
function __kodyOwnRequestCookies(cookieHeader) {
	if (!cookieHeader) return null;
	const own = cookieHeader
		.split(';')
		.map((cookie) => cookie.trim())
		.filter((cookie) =>
			__kodyIsPackageAppOwnCookieName(
				(cookie.split('=', 1)[0] ?? '').trim(),
				__kodyPackageContext.cookiePrefix,
			),
		);
	return own.length > 0 ? own.join('; ') : null;
}

function __kodyDropForeignSetCookies(response, tag) {
	if (!response || (response.status === 101 && !response.webSocket)) return response;
	const dropped = [];
	const kept = [];
	for (const cookie of response.headers.getSetCookie()) {
		const name = (cookie.split(';', 1)[0].split('=', 1)[0] ?? '').trim() || '(unknown)';
		if (__kodyIsPackageAppOwnCookieName(name, __kodyPackageContext.cookiePrefix)) {
			kept.push(cookie);
		} else {
			dropped.push(name);
		}
	}
	if (dropped.length === 0) return response;
	__kodyNativeConsole.log(
		__kodyLogMarker + JSON.stringify({ kind: 'cookie_dropped', cookies: dropped, request: tag }),
	);
	const headers = new Headers(response.headers);
	headers.delete('Set-Cookie');
	for (const cookie of kept) headers.append('Set-Cookie', cookie);
	const nullBody = [204, 205, 304].includes(response.status) || response.webSocket;
	const init = {
		status: response.webSocket ? 200 : response.status,
		statusText: response.statusText,
		headers,
	};
	if (response.webSocket) init.webSocket = response.webSocket;
	return new Response(nullBody ? null : response.body, init);
}

let __kodyDevBridgeInstalled = false;
${localRuntimeCallSource}

export default {
	async fetch(request, env) {
		const secret = env.${runSecretEnvVar};
		if (!secret || request.headers.get(__kodyRunSecretHeader) !== secret) {
			return new Response(
				'Forbidden: missing dev run secret. Open the URL kody dev printed; this internal workerd port only answers its proxy.',
				{ status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } },
			);
		}
		// Installed once per workerd; a second install is refused.
		if (!__kodyDevBridgeInstalled) {
			__kodyDevBridgeInstalled = true;
			__kodyInstallLocalBridge({
			call: (path, args) => __kodyCallLocalBridge(env.KODY_BRIDGE, secret, path, args),
			gatewayFetch: async (init) => {
				const headers = new Headers(init?.headers);
				headers.set(__kodyRunSecretHeader, secret);
				return await env.KODY_BRIDGE.fetch('http://kody-bridge/gateway-fetch', {
					...init,
					method: 'POST',
					headers,
				});
			},
		});
		}
		// Public URL is set only by the Node proxy from the trusted listen
		// origin (never from client Host). Rebuild request.url so CSRF checks
		// comparing Origin to new URL(request.url).origin see the dev origin.
		const publicUrl = request.headers.get(__kodyPublicUrlHeader);
		const appUrl = publicUrl || request.url;
		const url = new URL(appUrl);
		const tag = {
			id: request.headers.get(__kodyRequestIdHeader) ?? '-',
			method: request.method,
			path: url.pathname + url.search,
		};
		const appRequest = new Request(appUrl, request);
		appRequest.headers.delete(__kodyRunSecretHeader);
		appRequest.headers.delete(__kodyRequestIdHeader);
		appRequest.headers.delete(__kodyPublicUrlHeader);
		appRequest.headers.set('host', url.host);
		const ownCookies = __kodyOwnRequestCookies(appRequest.headers.get('cookie'));
		if (ownCookies) appRequest.headers.set('cookie', ownCookies);
		else appRequest.headers.delete('cookie');
		return await __kodyDevRequest.run(tag, async () => {
			try {
				const response = await __kodyRunInLocalRuntime(async () => {
					const module = await import(${JSON.stringify(`./${localWorkerModuleNames.user}`)});
					const fetchHandler = __kodyResolveFetch(module);
					return await fetchHandler(appRequest, env);
				});
				return __kodyDropForeignSetCookies(response, tag);
			} catch (error) {
				return __kodyErrorResponse(error);
			}
		});
	},
};
`.trimStart();
}

// src/local-package-run.ts
var workerdStartTimeoutMs = 3e4;
var workerdExitGraceMs = 1e3;
async function runLocalPackageModule(input) {
  assertTokenSafeApiUrl(input.apiUrl);
  input.onStatus?.(`Bundling ${input.modulePath}\u2026`);
  const bundled = await bundleLocalUserModuleWithInputs(input.modulePath);
  const client = {
    apiUrl: input.apiUrl,
    token: input.token,
    fetchFn: input.fetchFn,
    ...input.org ? { org: input.org } : {}
  };
  const workerdPath = input.workerdPath ?? await ensureExecuteWorkerdBinary({
    onDownload: (url) => input.onStatus?.(`Downloading workerd from ${url}\u2026`)
  });
  const runSecret = randomBytes(32).toString("hex");
  const workDir = await mkdtemp(join(tmpdir(), "kody-pkg-"));
  let child;
  let bridge;
  const stopWorkerd = () => child?.kill("SIGKILL");
  const releaseSignals = cleanupOnSignal(() => {
    stopWorkerd();
    rmSync(workDir, { recursive: true, force: true });
  });
  const startedAt = /* @__PURE__ */ new Date();
  const finish = (sandbox) => {
    const endedAt = /* @__PURE__ */ new Date();
    const logs = sandbox.logs ?? [];
    const base = {
      timing: {
        startedAt: startedAt.toISOString(),
        endedAt: endedAt.toISOString(),
        durationMs: endedAt.getTime() - startedAt.getTime()
      },
      target: input.target
    };
    if (sandbox.error !== void 0) {
      const message = typeof sandbox.error === "string" ? sandbox.error : sandbox.error.message;
      return {
        content: [{ type: "text", text: `Error: ${message}` }],
        structuredContent: {
          ...base,
          returnedBytes: 0,
          error: sandbox.error,
          logs
        },
        isError: true
      };
    }
    const text = typeof sandbox.result === "string" ? sandbox.result : JSON.stringify(sandbox.result, null, 2) ?? "undefined";
    const serialized = typeof sandbox.result === "string" ? sandbox.result : JSON.stringify(sandbox.result) ?? "undefined";
    return {
      content: [{ type: "text", text }],
      structuredContent: {
        ...base,
        returnedBytes: Buffer.byteLength(serialized),
        result: sandbox.result,
        logs
      },
      isError: false
    };
  };
  try {
    const mockFetchGateway = await resolveMockFetchGateway({
      target: input.target,
      packageRoot: input.packageRoot,
      passthroughHosts: input.passthroughHosts,
      allowPrivateNetwork: input.allowPrivateNetwork,
      onStatus: input.onStatus
    });
    const packageGraph = await resolveLocalPackageGraph({
      ...client,
      code: bundled.code,
      ...input.depResolve ? { depResolve: input.depResolve } : {},
      ...input.packageRoot ? { packageRoot: input.packageRoot } : {},
      onStatus: input.onStatus
    });
    const boundPackage = await resolveLocalPackageBinding({
      graph: packageGraph,
      kodyId: input.packageContext.kodyId,
      packageRoot: input.packageRoot,
      apiUrl: input.apiUrl,
      token: input.token,
      ...input.org ? { org: input.org } : {},
      ...input.depResolve ? {
        listClient: {
          apiUrl: input.depResolve.apiUrl,
          token: input.depResolve.token,
          ...input.depResolve.org ? { org: input.depResolve.org } : {},
          fetchFn: input.depResolve.fetchFn ?? input.fetchFn
        }
      } : {
        listClient: {
          apiUrl: input.apiUrl,
          token: input.token,
          ...input.org ? { org: input.org } : {},
          fetchFn: input.fetchFn
        }
      }
    });
    const packageContext = boundPackage ? {
      ...input.packageContext,
      packageId: boundPackage.packageId
    } : input.packageContext;
    bridge = await startLocalRuntimeBridge({
      runSecret,
      forwardCall: async (call, signal) => {
        const mocked = tryHandleMockGatewayFetchCall({
          gateway: mockFetchGateway,
          path: call.path,
          args: call.args,
          signal
        });
        if (mocked) return await mocked;
        assertLocalPackageScopedSecretWriteAllowed(call.path, call.args);
        return await callCapabilityProxy({
          ...client,
          ...call,
          signal
        });
      },
      forwardGatewayFetchStream: async ({ request, response: response2, signal }) => {
        await forwardLocalGatewayFetchStream({
          request,
          response: response2,
          signal,
          client,
          ...mockFetchGateway ? { mockFetchGateway } : {}
        });
      }
    });
    const files = { entry: "entry.js", user: "main.js", runtime: "runtime.js" };
    let packageModules = await writePackageModuleFiles(
      workDir,
      {
        ...packageGraph,
        modules: [
          ...packageGraph.modules,
          ...bundledWasmPackageModules(files.user, bundled.wasmModules)
        ]
      },
      writeFile,
      join
    );
    let gatewayFetchShimModules = packageGraph.modules.map((module) => module.name).filter((name) => name === localExecuteGatewayFetchShimModuleName);
    if (mockFetchGateway) {
      const installed = await installMockFetchShimModules({
        workDir,
        packageModules
      });
      packageModules = installed.packageModules;
      gatewayFetchShimModules = installed.sideEffectModules;
    }
    await writeFile(
      join(workDir, files.entry),
      createPackageModuleEntrySource({
        sideEffectModules: gatewayFetchShimModules
      })
    );
    await writeFile(join(workDir, files.user), bundled.code);
    await writeFile(
      join(workDir, files.runtime),
      createPackageLocalRuntimeModuleSource({
        packageContext,
        mockStorage: input.target === "mock",
        ...boundPackage?.packageBinding ? { packageBinding: boundPackage.packageBinding } : {}
      })
    );
    await writeFile(
      join(workDir, localWorkerModuleNames.runtimeFlatAlias),
      createRuntimeFlatAliasSource()
    );
    const egressPolicy = localExecuteEgressPolicy(input.allowPrivateNetwork);
    await writeFile(
      join(workDir, egressGateModuleName),
      createEgressGateSource()
    );
    const configPath = join(workDir, "config.capnp");
    await writeFile(
      configPath,
      createWorkerdConfig({
        bridgePort: bridge.port,
        files,
        packageModules,
        allowPrivateNetwork: egressNeedsPrivateNetwork(egressPolicy),
        egress: { policy: egressPolicy, gateFile: egressGateModuleName }
      })
    );
    const env = {
      ...process.env,
      [runSecretEnvVar]: runSecret
    };
    delete env[apiTokenEnvVar];
    child = spawn(workerdPath, ["serve", configPath, "--control-fd=3"], {
      cwd: workDir,
      env,
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      windowsHide: true
    });
    const workerd = watchWorkerd(child);
    const started = await workerd.listening;
    if ("exitDetail" in started) {
      return finish({
        error: `Local package run could not load the module${started.exitDetail}`
      });
    }
    let response;
    try {
      response = await postToWorkerd({
        port: started.port,
        runSecret,
        body: JSON.stringify(
          input.params === void 0 ? {} : { params: input.params }
        )
      });
    } catch (error) {
      const exitDetail = await Promise.race([
        workerd.exited,
        delay(workerdExitGraceMs, null)
      ]);
      if (exitDetail !== null)
        throw new Error(`workerd exited during the run${exitDetail}`);
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Local package run failed (${reason}).${workerd.stderr()}`
      );
    }
    if (response.status !== 200) {
      throw new Error(
        `Local package runtime returned HTTP ${response.status}.${workerd.stderr()}`
      );
    }
    return finish(JSON.parse(response.body));
  } finally {
    releaseSignals();
    stopWorkerd();
    await bridge?.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => child?.once("exit", resolve));
    }
    await rm(workDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100
    });
  }
}
function buildLocalPackageContext(input) {
  const appBasePath = input.appBasePath ?? "";
  const packageId = typeof input.packageId === "string" && input.packageId.trim() ? input.packageId.trim() : `local:${input.kodyId}`;
  return {
    packageId,
    kodyId: input.kodyId,
    sourceId: `local:${input.kodyId}`,
    publishedCommit: null,
    appBasePath,
    hostedUrl: input.hostedUrl.replace(/\/+$/, ""),
    assetBasePath: appBasePath ? `${appBasePath}/_assets` : "/_assets",
    clientModuleUrl: input.clientModuleUrl ?? null,
    cookiePrefix: `__kapp_${createHash("sha256").update(packageId).digest("hex").slice(0, 12)}_`
  };
}
async function resolveLocalPackageBinding(input) {
  const packageBindings = input.graph.packageBindings ?? {};
  const packageIdsByImport = input.graph.packageIdsByImport ?? {};
  if (Object.keys(packageBindings).length === 0) return null;
  let packageName;
  if (input.packageRoot) {
    const manifest = await tryLoadSelfManifest(input.packageRoot);
    packageName = manifest?.name;
  }
  for (const [specifier, packageId] of Object.entries(packageIdsByImport)) {
    if (!packageIdMatchesLocalPackage({
      specifier,
      kodyId: input.kodyId,
      packageName
    })) {
      continue;
    }
    const binding2 = packageBindings[packageId];
    if (typeof binding2 === "string" && binding2.startsWith("kpb1.")) {
      return { packageId, packageBinding: binding2 };
    }
  }
  const listedId = await resolvePackageIdViaPackageList({
    kodyId: input.kodyId,
    packageName,
    client: input.listClient ?? {
      apiUrl: input.apiUrl,
      token: input.token,
      ...input.org ? { org: input.org } : {}
    }
  });
  if (!listedId) return null;
  const binding = packageBindings[listedId];
  if (typeof binding === "string" && binding.startsWith("kpb1.")) {
    return { packageId: listedId, packageBinding: binding };
  }
  return null;
}
function packageIdMatchesLocalPackage(input) {
  const parsed = parseKodyPackageSpecifier(input.specifier);
  if (!parsed) {
    if (input.specifier === `kody:${input.kodyId}` || input.specifier.startsWith(`kody:${input.kodyId}/`)) {
      return true;
    }
    return false;
  }
  if (input.packageName) {
    return parsed.packageName === input.packageName;
  }
  return parsed.packageName === input.kodyId;
}
async function resolvePackageIdViaPackageList(input) {
  try {
    const listed = await callOpenApiOperation({
      apiUrl: input.client.apiUrl,
      token: input.client.token,
      operationId: "packageList",
      params: {},
      ...input.client.org ? { org: input.client.org } : {},
      ...input.client.fetchFn ? { fetchFn: input.client.fetchFn } : {}
    });
    const packages = listed.packages ?? [];
    if (input.packageName) {
      const byName = packages.filter((pkg) => pkg.name === input.packageName);
      if (byName.length === 1) return byName[0].package_id;
      return null;
    }
    const byKodyId = packages.filter(
      (pkg) => pkg.kody_id === input.kodyId || pkg.name === input.kodyId
    );
    if (byKodyId.length === 1) return byKodyId[0].package_id;
  } catch {
    return null;
  }
  return null;
}
function cleanupOnSignal(cleanup) {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const release = () => {
    for (const signal of signals) process.off(signal, handler);
  };
  const handler = (signal) => {
    release();
    cleanup();
    process.kill(process.pid, signal);
  };
  for (const signal of signals) process.once(signal, handler);
  return release;
}
function watchWorkerd(child) {
  let stderrText = "";
  child.stderr?.on("data", (chunk) => {
    stderrText += chunk.toString("utf8");
  });
  child.stdout?.resume();
  const stderr = () => {
    const trimmed = redact(stderrText.trim());
    return trimmed ? `
${trimmed}` : "";
  };
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      resolve(` (workerd exit ${signal ?? code})${stderr()}`);
    });
  });
  const listening = new Promise(
    (resolve, reject) => {
      const control = child.stdio[3];
      let buffered = "";
      const timer = setTimeout(() => {
        reject(
          new WorkerdEnvironmentError(
            `workerd did not start within ${workerdStartTimeoutMs / 1e3}s.${stderr()}`
          )
        );
      }, workerdStartTimeoutMs);
      control?.on("data", (chunk) => {
        buffered += chunk.toString("utf8");
        for (const line of buffered.split("\n")) {
          const port = parseListenPort(line);
          if (port !== null) {
            clearTimeout(timer);
            resolve({ port });
          }
        }
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(
          new WorkerdEnvironmentError(
            `Could not start workerd: ${error.message}`,
            { cause: error }
          )
        );
      });
      void exited.then((exitDetail) => {
        clearTimeout(timer);
        resolve({ exitDetail });
      });
    }
  );
  return { listening, exited, stderr };
}
function parseListenPort(line) {
  if (!line.trim()) return null;
  try {
    const event = JSON.parse(line);
    return event.event === "listen" && event.socket === "http" && typeof event.port === "number" ? event.port : null;
  } catch {
    return null;
  }
}
function postToWorkerd(input) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port: input.port,
        method: "POST",
        path: "/",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(input.body),
          [runSecretHeader]: input.runSecret
        }
      },
      (response) => {
        readBody(response).then(
          (body) => resolve({ status: response.statusCode ?? 0, body }),
          reject
        );
      }
    );
    request.on("error", reject);
    request.end(input.body);
  });
}
async function readBody(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export {
  resolveAllowedDevHost,
  buildTrustedDevPublicUrl,
  buildTrustedDevForwardUrl,
  trustedDevHostFromHostedUrl,
  buildDevProxyUpstreamHeaders,
  createPackageLocalRuntimeModuleSource,
  createPackageAppEntrySource,
  runLocalPackageModule,
  buildLocalPackageContext,
  resolveLocalPackageBinding,
  packageIdMatchesLocalPackage
};
