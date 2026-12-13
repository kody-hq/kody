import {
	captureReportedCallerSource,
	reportedCallerHeader,
} from '#worker/credentials/reported-caller.ts'
import * as Sentry from '@sentry/cloudflare'
import { assertWorkerModulesWasmAllowed } from './package-wasm-modules.ts'
import type {
	WorkerLoaderModule,
	WorkerLoaderModules,
} from '#worker/worker-loader-types.ts'
import {
	sha256Hex,
	workerLoaderModuleBytes,
} from '#worker/publish-offload/module-hashes.ts'
import { createIntrinsicChangeDetectorSource } from '#worker/package-runtime/intrinsic-change-detector-source.ts'
import {
	servingCommitForSource,
	toServingSourceView,
} from '#worker/repo/serving-commit.ts'
import {
	kodyDevClockOffsetMs,
	isKodyDevStack,
	kodyDevClockShimSource,
	kodyDevColdIsolates,
} from '#worker/package-runtime/kody-dev-simulation.ts'
import {
	isUnrepairablePreBindingArtifact,
	publishedArtifactNeedsPackageBindingRebuild,
} from './pre-binding-artifact-repair.ts'
import { effectivePackageAppCapabilities } from './package-app-effective-capabilities.ts'
import {
	hasPublishedRuntimeArtifacts,
	type PublishedBundleArtifact,
	readRawPackageAppWorkerTemplate,
} from './published-runtime-artifacts.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { packageAppCookieNameDroppedLabel } from '@kody-internal/shared/package-app-cookie-name.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	billedOrgIdOf,
	type RequestBilling,
} from '@kody-internal/shared/request-context.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import { withRequestBilling } from './package-app-billing.ts'
import {
	tracePackageAppPhase,
	tracePackageAppRequestPhase,
} from './package-app-tracing.ts'
import {
	exports as workerExports,
	waitUntil as scheduleWorkerWaitUntil,
} from 'cloudflare:workers'
import { requireLocalPackageAppRuntimeBridge } from '#worker/runtime-worker-service.ts'
import {
	packageAppCpuSampleChannel,
	packageAppUsageTailLoaderIdSuffix,
	type DynamicWorkerUsageTailProps,
} from '#worker/usage/dynamic-worker-cpu.ts'
import { packageAppWarmCpuSampleRate } from '#universal/package-app-cpu-samples.ts'
import { packageInvocationClientDisconnectedErrorName } from '#worker/caller-disconnect.ts'
import {
	packageAppCallerDisconnectGraceExpiredLog,
	packageAppCallerDisconnectGraceExpiredMessage,
	packageAppCallerDisconnectGraceMs,
	packageAppDispatchTimingHeader,
	packageAppRequestIdHeader,
	packageAppRuntimeErrorHeader,
	packageAppRuntimeRunIdHeader,
} from '#worker/package-runtime/package-app-diagnostics.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	getPackageAppClientEntryPath,
	getPackageAppEntryPath,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { collectPackageStorageGrantIds } from '#mcp/run-kody-registry.ts'
import {
	buildKodyAppBundle,
	createPublishedPackageAppBundleCacheKey,
	hydrateKodyRuntimeModules,
} from './module-graph.ts'
import type { HydratedKodyRuntimeModules } from './module-graph-hydration.ts'
import { runtimeModulePath } from './module-graph-paths.ts'
import { createRelativeImportSpecifier } from './module-graph-path-basics.ts'
import { collectLiteralImportNodes } from './import-specifiers.ts'
import { reportedCallerModulesForArtifact } from './module-graph-artifacts.ts'
import type { RuntimeBundle } from './runtime-bundle-types.ts'
import { assertPublishedSourceCanRebuildWithoutInstallingDeps } from './published-source-dependencies.ts'
import {
	isPublishedBundleArtifactCurrentForCommit,
	loadPublishedBundleArtifactByIdentity,
	loadPublishedPackageAppWorkerTemplate,
	persistPublishedBundleArtifact,
} from './published-bundle-artifacts.ts'
import { createPublishedPackagePromiseCache } from '#worker/package-registry/published-package-cache.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { type FetchGatewayProps } from '#mcp/fetch-gateway.ts'
import { type PackagePreviewRuntimeIdentity } from '#worker/package-previews/runtime-identity.ts'
import { type SealedPackagePreviewMocks } from '#worker/package-previews/mock-outbound.ts'
import {
	loadPackageAppProfileGrantNeeds,
	readOnlyPackageStorageIdsOf,
} from '#worker/package-runtime/package-app-profile.ts'
import { assertWithinComputeInclude } from '#worker/entitlements/service.ts'
import {
	pushServerTiming,
	recordServerTimingPhase,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import { createDynamicWorkerCompatibilityOptions } from '#worker/dynamic-worker-compatibility.ts'
import {
	gatePackageAppUsage,
	type PackageAppUsageRead,
} from './package-app-usage-breaker.ts'
import { createPackageSecretRefKey } from '#mcp/secrets/package-secret-ref.ts'
import { newRunCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import { type CredentialNeed } from '#worker/credentials/credential-needs.ts'
import { createCredentialClientRuntimeSource } from '#worker/mcp/execute-modules/credential-client-source.ts'
import { secretAuthorityHeaderName } from '#mcp/secrets/secret-authority.ts'
import { gatewayRunLogWarningHeaderNames } from '#mcp/secrets/path-segment-encoding-warning.ts'
import {
	buildPackageAppPath,
	buildPackageAppSubdomainPath,
	type PackageAppMount,
} from '@kody-internal/shared/public-urls.ts'
import { listPackageAppOrigins } from '#worker/app-base-url.ts'
import { createPackageAppSetCookieScrubHostSource } from '#worker/package-runtime/package-app-set-cookie.ts'
import { packageAppCookiePrefix } from '#worker/package-runtime/package-app-cookie-prefix.ts'
import {
	resolveCanonicalPackageAppLocation,
	resolvePackageAppRunLocation,
	resolvePackageAppRunLocations,
} from '#worker/package-app-public-url.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import {
	packageAppSyntheticHeaderName,
	packageAppSyntheticHeaderValue,
} from './package-app-synthetic.ts'
import { packageAppVisitorHeaderName } from './package-app-visitor-header.ts'
import {
	createPackageAppRequestVisit,
	endPackageAppVisit,
	packageAppAnonymousVisitTicketPrefix,
	packageAppVisitTicketHeaderName,
	type PackageAppRequestVisit,
	type PackageAppVisitAudience,
} from './package-app-visit-ticket.ts'
import { prewarmPackageAppRunsAs } from './package-app-authority.ts'
import {
	findLivePackageAppOauthGrant,
	notePackageAppOauthGrantUse,
} from '#app/package-app-oauth-grants.ts'
import { loadPackageAppCapabilityAllowance } from './package-app-capability-allowances.ts'
import {
	buildPackageAppAssetBasePath,
	buildPackageAppClientModuleUrl,
	type PackageAppClientArtifact,
	resolvePackageAppClientArtifact,
} from './package-app-assets.ts'
import {
	createPackageAppBillingId,
	packageAppRuntimeVersion,
} from '#mcp/dynamic-worker-id.ts'
import { stripKodyRuntimeModules } from './runtime-source-modules.ts'
import { recordUniqueDynamicWorkerDay } from '#worker/usage/dynamic-worker-day.ts'
import { usageConnectionKey } from '#worker/usage/record-usage.ts'
import {
	createNullPackagesInvokeRewriteHostSource,
	modulesContainUnboundPackagesInvokeAccess,
} from './unbound-runtime-helpers.ts'
import { modulesReferenceKodyMcp } from './package-app-mcp-preload.ts'
import { createGatewayResponseUnwrapSource } from '#mcp/sandbox-rpc-outcome.ts'
import {
	createRandomPackageBindingToken,
	packageAppBindingTokenFor,
} from './package-app-binding-token.ts'

const packageAppEntrypointName = 'PackageAppWorker'

import {
	PackageAppRuntimeBridge,
	PackageAppRuntimeBridgeRpc,
} from './package-app-bridge.ts'
import { packageAppSandboxBridgeMethods } from './package-app-bridge-methods.ts'
import {
	buildKodyDevMockSecret,
	isProfileDeniedCredentialResult,
	requirePackageAppPreview,
	type PackageAppRuntimeBridgeProps,
} from './package-app-bridge-shared.ts'

export {
	buildKodyDevMockSecret,
	isProfileDeniedCredentialResult,
	PackageAppRuntimeBridge,
	PackageAppRuntimeBridgeRpc,
	packageAppSandboxBridgeMethods,
}

const packageAppRuntimeBindingName = 'KODY_RUNTIME'

function createPackageAppWorkerSource(input: {
	mainModule: string
	preview?: boolean
	prodPreview?: boolean
	previewDispatch?: boolean
	rewriteNullPackagesInvoke: boolean
	preloadMcpServerNames: boolean
	/** Package ids that get a trusted per-package binding (the run grant set). */
	packageBindingIds: Array<string>
	/** Per-build bridge capability; lives only in this module's private scope. */
	packageBindingToken: string
	/**
	 * Owning org slug. The shared worker reads `X-Kody-Visitor` per request
	 * for identity-only `metaGetCurrentUser` when there is no visit ticket.
	 * A ticket means the visitor acts as themselves and the bridge answers.
	 */
	identityOnlyOrgSlug: string | null
	/**
	 * Package-app apex hostnames (canonical + legacy). Used to strip Set-Cookie
	 * Domain attributes that would cover the shared apex or another tenant.
	 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
	 */
	packageAppApexHostnames: Array<string>
	packageAppCookiePrefix: string
	/** `kody dev --clock` offset; zero leaves the module text unchanged. */
	clockOffsetMs?: number
	/**
	 * Local `kody dev` stack only: a thrown handler error rides the internal
	 * 500 as `{ name, message, stack }` JSON so serve can hand it to the dev
	 * proxy. Hosted Kody keeps an empty body.
	 */
	exposeDevErrors?: boolean
}) {
	const mcpServerNamesExpr = input.preloadMcpServerNames
		? 'await runtimeBridge.listMcpServerNames().catch(() => [])'
		: '() => runtimeBridge.listMcpServerNames().catch(() => [])'
	return `
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import * as __kodyWorkers from 'cloudflare:workers';
import { AsyncLocalStorage } from 'node:async_hooks';
import { channel as __kodyDiagnosticsChannel } from 'node:diagnostics_channel';
const __kodyTimingNow = Date.now.bind(Date);
const __kodyModuleEvalStartedAt = __kodyTimingNow();
const __kodyDispatchDiagnostics = new AsyncLocalStorage();
${kodyDevClockShimSource(input.clockOffsetMs ?? 0)}
// CPU sampling for Activity: the first fetch on this isolate (cold) and about
// ${packageAppWarmCpuSampleRate * 100}% of later ones publish a marker; the host tail stores only
// invocations that carry it. Never billed.
const __kodyCpuSampleChannel = __kodyDiagnosticsChannel(${JSON.stringify(packageAppCpuSampleChannel)});
const __kodyEnterAppSpan = __kodyWorkers.tracing?.enterSpan?.bind(__kodyWorkers.tracing);
function __kodyTraceAppPhase(name, run) {
	return __kodyEnterAppSpan ? __kodyEnterAppSpan(name, run) : run();
}
function __kodyTimeAppPhase(name, timing, key, run) {
	return __kodyTraceAppPhase(name, async () => {
		const startedAt = __kodyTimingNow();
		try {
			return await run();
		} finally {
			timing[key] = __kodyTimingNow() - startedAt;
		}
	});
}

let __kodyIsolateServedFetch = false;
function __kodyMarkCpuSample(request, cold) {
	if (!cold && Math.random() >= ${packageAppWarmCpuSampleRate}) return;
	try {
		const requestId = request.headers.get(${JSON.stringify(packageAppRequestIdHeader)});
		if (requestId) __kodyCpuSampleChannel.publish({ cold, requestId });
	} catch {}
}

const __kodyRuntimeStorageSymbol = Symbol.for('kody.runtimeStorage');
// Resolve the AsyncLocalStorage instance synchronously at module load,
// then publish it under the well-known symbol exactly once. The runtime
// virtual module reads the same symbol, so wrapper and user code are
// guaranteed to share the same ALS instance even when several requests
// race during cold start.
const __kodyRuntimeStorage = (() => {
	const globalAny = globalThis;
	const existing = globalAny[__kodyRuntimeStorageSymbol];
	if (existing) return existing;
	const created = new AsyncLocalStorage();
	globalAny[__kodyRuntimeStorageSymbol] = created;
	return created;
})();

// Do not statically import ${JSON.stringify(`./${runtimeModulePath}`)} at
// entry load. That virtual module freezes optional exports (credential, …)
// from __kodyInitialRuntime at first evaluation — before any
// __kodyRuntimeStorage.run — so credential stayed undefined forever after
// createRuntime bound it (#3886). Instead preload runtime inside ALS.run
// (before the user module) so optional exports see the bound store.
const __kodyRuntimeModuleSpecifier = ${JSON.stringify(`./${runtimeModulePath}`)};
let __kodyRunWithPackageBindingsFn = null;
function __kodyEnsureRuntimeLoaded(timing) {
	if (typeof __kodyRunWithPackageBindingsFn === 'function') return;
	return __kodyTraceAppPhase('kody.app.runtime_module', async () => {
		const startedAt = timing ? __kodyTimingNow() : 0;
		try {
			const runtimeModule = await import(__kodyRuntimeModuleSpecifier);
			__kodyRunWithPackageBindingsFn = runtimeModule.__kodyRunWithPackageBindings;
		} finally {
			if (timing) timing.runtimeImport = __kodyTimingNow() - startedAt;
		}
	});
}

// Trusted per-package bindings (GHSA-5fv3). Package identity is never a
// header, argument, or ambient value package code can set: each binding
// calls the runtime bridge with a per-build capability that lives only in
// this module's private scope, and the host binds the package id it was
// given here to the bridge / gateway call. The bindings are handed only to
// the runtime module's private scope. Intrinsics are captured at module
// load, before any package code has run in this isolate.
const __kodyReflectApplyCaptured = Reflect.apply;
const __kodyMapCaptured = Map;
const __kodyMapSetCaptured = Map.prototype.set;
const __kodyObjectFreezeCaptured = Object.freeze;
const __kodyRequestCaptured = Request;
const __kodyStringTrimCaptured = String.prototype.trim;
const __kodyPackageBindingToken = ${JSON.stringify(input.packageBindingToken)};
const __kodyPackageBindingIds = __kodyObjectFreezeCaptured(${JSON.stringify(input.packageBindingIds)});
const __kodyIdentityOnlyOrgSlug = ${JSON.stringify(input.identityOnlyOrgSlug)};
const __kodyJsonParseCaptured = JSON.parse;
const __kodyVisitTicketHeaderName = ${JSON.stringify(packageAppVisitTicketHeaderName)};
const __kodyAnonymousVisitTicketPrefix = ${JSON.stringify(packageAppAnonymousVisitTicketPrefix)};
const __kodyStringStartsWithCaptured = String.prototype.startsWith;
const __kodyVisitStorage = new AsyncLocalStorage();

export function __kodyPackageAppWaitUntil(work) {
	const waitUntil = __kodyVisitStorage.getStore()?.waitUntil ?? __kodyWorkers.waitUntil;
	return waitUntil(work);
}

function __kodyCurrentVisitTicket() {
	try {
		return __kodyVisitStorage.getStore()?.ticket ?? null;
	} catch {
		return null;
	}
}
// An anonymous ticket only scopes credential clients to this request; it
// names nobody, so the identity-only shortcut below still applies.
function __kodyTicketNamesVisitor(ticket) {
	if (typeof ticket !== 'string' || !ticket) return false;
	try {
		return !__kodyReflectApplyCaptured(__kodyStringStartsWithCaptured, ticket, [
			__kodyAnonymousVisitTicketPrefix,
		]);
	} catch {
		return true;
	}
}
function __kodyReadVisitTicket(request) {
	try {
		const ticket = request?.headers?.get(__kodyVisitTicketHeaderName);
		return typeof ticket === 'string' && ticket ? ticket : null;
	} catch {
		return null;
	}
}

// An anonymous build serves signed-in people who cannot run the app as
// anonymous visitors. The platform names them in ${packageAppVisitorHeaderName}
// (inbound X-Kody-* headers are stripped before it is set), so
// metaGetCurrentUser can say who is visiting. That answer is the only thing
// the header changes: it grants no storage, credentials, or capability.
// A ticket that names a visitor means they act as themselves; skip this
// shortcut.
function __kodyReadIdentityOnlyVisitor(request) {
	if (__kodyIdentityOnlyOrgSlug === null) return null;
	let raw = null;
	try {
		raw = request?.headers?.get(${JSON.stringify(packageAppVisitorHeaderName)}) ?? null;
	} catch {
		return null;
	}
	if (!raw) return null;
	try {
		return __kodyIdentityOnlyVisitor(__kodyJsonParseCaptured(raw));
	} catch {
		return null;
	}
}
function __kodyIdentityOnlyVisitor(parsed) {
	if (__kodyIdentityOnlyOrgSlug === null) return null;
	if (
		!parsed ||
		typeof parsed.userId !== 'string' ||
		!parsed.userId ||
		typeof parsed.username !== 'string'
	) {
		return null;
	}
	return __kodyObjectFreezeCaptured({
		user_id: parsed.userId,
		username: parsed.username,
		email: '',
		display_name: parsed.username,
		org: __kodyObjectFreezeCaptured({ slug: __kodyIdentityOnlyOrgSlug }),
		profile:
			parsed.profile &&
			typeof parsed.profile.id === 'string' &&
			typeof parsed.profile.name === 'string'
				? __kodyObjectFreezeCaptured({
						id: parsed.profile.id,
						name: parsed.profile.name,
					})
				: null,
		scopes: Array.isArray(parsed.scopes)
			? parsed.scopes.filter((scope) => typeof scope === 'string')
			: [],
	});
}
function hasScope(request, scope) {
	if (typeof scope !== 'string') return false;
	try {
		const raw = request?.headers?.get(
			${JSON.stringify(packageAppVisitorHeaderName)},
		);
		if (!raw) return false;
		const visitor = __kodyJsonParseCaptured(raw);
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
function __kodyIdentityOnlyAnswer(identity, name) {
	if (!identity || name !== 'metaGetCurrentUser') return null;
	return {
		user_id: identity.user_id,
		username: identity.username,
		email: identity.email,
		display_name: identity.display_name,
		org: { slug: identity.org.slug },
		profile: identity.profile
			? { id: identity.profile.id, name: identity.profile.name }
			: null,
		scopes: identity.scopes,
	};
}
let __kodyCapturedRuntimeBridge = null;
function __kodyCaptureRuntimeBridge(env) {
	// First capture happens on the first request, before the user module is
	// imported, so later package code cannot swap the binding it calls.
	if (__kodyCapturedRuntimeBridge == null) {
		__kodyCapturedRuntimeBridge = __kodySettledBridge(env.${packageAppRuntimeBindingName});
	}
	return __kodyCapturedRuntimeBridge;
}
${createGatewayResponseUnwrapSource()}
const __kodyProxyCaptured = Proxy;
const __kodySettledBridgeMethods = __kodyObjectFreezeCaptured(${JSON.stringify(packageAppSandboxBridgeMethods)});
const __kodyArrayIncludesCaptured = Array.prototype.includes;
// Bridge calls go through settle() so a refusal comes back as a value and is
// rethrown here instead of crossing RPC as a workerd uncaught exception.
function __kodySettledBridge(raw) {
	if (raw == null) return raw;
	const settle = raw.settle;
	return new __kodyProxyCaptured({}, {
		get(_target, name) {
			if (typeof name !== 'string' || name === 'then') return undefined;
			if (!__kodyReflectApplyCaptured(__kodyArrayIncludesCaptured, __kodySettledBridgeMethods, [name])) {
				return undefined;
			}
			return async (...args) => {
				const timing = __kodyDispatchDiagnostics.getStore();
				const storageGet = name === 'packageStorageGet' || (
					name === 'packageBoundCall' && args[0]?.op === 'packageStorage' &&
					args[0]?.name === 'packageStorageGet'
				);
				const limiterCall = name === 'appRateLimit' || (
					(name === 'packageBoundCall' && args[0]?.op === 'capability' || name === 'callCapability') &&
					args[0]?.name === 'appRateLimit'
				);
				const timed = timing && storageGet && timing.storageRpc === undefined
					? 'storageRpc'
					: timing && limiterCall && timing.limiterRpc === undefined
						? 'limiterRpc'
						: null;
				const call = () => __kodyReflectApplyCaptured(settle, raw,
					timed === 'storageRpc' ? [name, args, true] :
					timed === 'limiterRpc' ? [name, args, 'limiter'] : [name, args]);
				let outcome;
				if (timed) {
					timing[timed] = null;
					outcome = await __kodyTimeAppPhase(
						timed === 'storageRpc' ? 'kody.app.storage.first_get' : 'kody.app.limiter.first_call',
						timing, timed, call,
					);
					if (timed === 'storageRpc') timing.storage = outcome?.storageTiming;
					if (timed === 'limiterRpc') timing.limiterLease = outcome?.limiterLease;
				} else {
					outcome = await call();
				}
				if (outcome?.ok === true) return outcome.value;
				throw outcome?.error;
			};
		},
	});
}
function __kodyCreateAppPackageBindings(bridge, identity) {
	const map = new __kodyMapCaptured();
	for (let index = 0; index < __kodyPackageBindingIds.length; index += 1) {
		const packageId = __kodyPackageBindingIds[index];
		const token = __kodyPackageBindingToken;
		const boundCapability = async (callInput) => {
			const visitTicket = __kodyCurrentVisitTicket();
			const identityAnswer = __kodyTicketNamesVisitor(visitTicket)
				? null
				: __kodyIdentityOnlyAnswer(identity, callInput?.name);
			if (identityAnswer) return identityAnswer;
			return await bridge.packageBoundCall({
				token,
				packageId,
				op: 'capability',
				name: callInput?.name,
				args: callInput?.args ?? {},
				visitTicket,
			});
		};
		let mcp = null;
		const binding = __kodyObjectFreezeCaptured({
			// Package-locked MCP servers check the caller's package, so this
			// package's kody.mcp goes through its own binding too.
			kodyMcp: () => {
				if (mcp == null) {
					mcp = createKodyProxy(
						{ callCapability: boundCapability },
						() => bridge.listMcpServerNames().catch(() => []),
					).mcp;
				}
				return mcp;
			},
			fetch: async (requestInput, init) =>
				await __kodyUnwrapGatewayResponse(
					await bridge.packageBoundFetch(
						token,
						packageId,
						new __kodyRequestCaptured(requestInput, init),
						__kodyCurrentVisitTicket(),
						__kodyChangedIntrinsics(),
					),
				),
			kodyCall: async (name, args) => await boundCapability({ name, args }),
			// credential() for this package only (GHSA-5fv3).
			credentialCall: async (name, args) =>
				await bridge.packageBoundCall({
					token,
					packageId,
					op: 'credentialClient',
					name,
					args: args ?? {},
					visitTicket: __kodyCurrentVisitTicket(),
				}),
			// packageStorage() for this package only (GHSA-5fv3).
			packageStorageCall: async (method, args) =>
				await bridge.packageBoundCall({
					token,
					packageId,
					op: 'packageStorage',
					name: method,
					args: args ?? {},
					visitTicket: __kodyCurrentVisitTicket(),
				}),
			// events.dispatch as this package only.
			packageEventDispatch: async (input) =>
				await bridge.packageBoundCall({
					token,
					packageId,
					op: 'packageEvent',
					args: input ?? {},
					visitTicket: __kodyCurrentVisitTicket(),
				}),
			packageSecretGet: async (alias) => {
				const result = await bridge.packageBoundCall({
					token,
					packageId,
					op: 'packageSecretGet',
					alias,
					visitTicket: __kodyCurrentVisitTicket(),
				});
				return typeof result?.value === 'string' ? result.value : '';
			},
			packageSecretHas: async (alias) => {
				const result = await bridge.packageBoundCall({
					token,
					packageId,
					op: 'packageSecretHas',
					alias,
					visitTicket: __kodyCurrentVisitTicket(),
				});
				return result?.has === true;
			},
		});
		__kodyReflectApplyCaptured(__kodyMapSetCaptured, map, [packageId, binding]);
	}
	return map;
}
async function __kodyRunUserCode(env, callback, identity = null, timing = null) {
	await __kodyEnsureRuntimeLoaded(timing);
	const bindings = __kodyCreateAppPackageBindings(__kodyCaptureRuntimeBridge(env), identity);
	if (typeof __kodyRunWithPackageBindingsFn !== 'function') {
		return await callback();
	}
	return await __kodyRunWithPackageBindingsFn(bindings, callback);
}

const __kodyEvaluateFetchPatchedSymbol = Symbol.for('kody.evaluateFetchPatched');
${captureReportedCallerSource}
if (!globalThis[__kodyEvaluateFetchPatchedSymbol]) {
	const __kodyNativeFetch = globalThis.fetch.bind(globalThis);
	globalThis.fetch = (input, init) => {
		const headers = new Headers(
			init?.headers ??
				(input && typeof input === 'object' && 'headers' in input
					? input.headers
					: undefined),
		);
		// Identity never rides on a header (GHSA-5fv3); strip any forgery.
		headers.delete(${JSON.stringify(secretAuthorityHeaderName)});
		headers.delete(__kodyVisitTicketHeaderName);
		headers.delete(${JSON.stringify(reportedCallerHeader)});
		const reportedCaller = __kodyCaptureReportedCaller();
		if (reportedCaller) headers.set(${JSON.stringify(reportedCallerHeader)}, reportedCaller);
		const visitTicket = __kodyCurrentVisitTicket();
		if (visitTicket) headers.set(__kodyVisitTicketHeaderName, visitTicket);
		// Leave x-kody-credential-client alone: globalOutbound KodyFetchGateway
		// matches it against the run binding on its props and places the
		// credential. Stripping it would send an unauthenticated upstream
		// request; throwing would block legitimate credential().fetch.
		return __kodyNativeFetch(input, { ...init, headers }).then(__kodyUnwrapGatewayResponse).then((response) => {
			for (const name of ${JSON.stringify(gatewayRunLogWarningHeaderNames)}) {
				const warning = response.headers.get(name);
				if (warning) console.warn(warning);
			}
			return response;
		});
	};
	globalThis[__kodyEvaluateFetchPatchedSymbol] = true;
}
${createIntrinsicChangeDetectorSource()}

function buildFacetName(rawFacetName) {
	return typeof rawFacetName === 'string' && rawFacetName.trim().length > 0
		? rawFacetName.trim()
		: 'main';
}

function fnv1a32(input) {
	let hash = 2166136261;
	for (let i = 0; i < input.length; i += 1) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

function buildFacetClassExportName(rawFacetName) {
	const canonicalName = buildFacetName(rawFacetName);
	const sanitizedFacetName = canonicalName.replace(/[^a-zA-Z0-9_]/g, '_');
	const hashSuffix = fnv1a32(canonicalName).toString(16).padStart(8, '0');
	return canonicalName === 'main'
		? 'App'
		: \`App_\${sanitizedFacetName}_\${hashSuffix}\`;
}

function createKodyProxy(runtimeBridge, mcpServerNamesOrLoader, identity = null) {
	const isProxyLookupKey = (name) =>
		typeof name !== 'string' || name === 'then';
	const createOpenNamespaceProxy = (getValue) =>
		new Proxy({}, {
			get(_target, name) {
				if (isProxyLookupKey(name)) return undefined;
				return getValue(name);
			},
			has(_target, name) {
				return !isProxyLookupKey(name);
			},
			getOwnPropertyDescriptor(_target, name) {
				if (isProxyLookupKey(name)) return undefined;
				return {
					configurable: true,
					enumerable: true,
					writable: true,
					value: getValue(name),
				};
			},
		});
	// Workerd destructures \`const { home } = kody.mcp\` via ownKeys then
	// GOPD. Advertise connected server names so home is not undefined.
	// Empty/missing names stay open (GOPD still returns getValue) so a
	// listing failure does not hide Get. Only a non-empty list restricts
	// has/GOPD. Tool namespaces stay fully open.
	//
	// Entrypoints that statically reference kody.mcp preload names before
	// author code runs (array argument). Hello-world / non-MCP apps pass a
	// loader instead so listMcpServerNames runs only on first kody.mcp touch.
	const mcpNamesState = { known: [], restrict: false };
	let mcpNamesLoadPromise = null;
	const applyMcpServerNames = (names) => {
		mcpNamesState.known = [
			...new Set(
				(Array.isArray(names) ? names : []).filter(
					(name) => typeof name === 'string' && name.length > 0,
				),
			),
		];
		mcpNamesState.restrict = mcpNamesState.known.length > 0;
		return mcpNamesState.known;
	};
	const ensureMcpServerNames = () => {
		if (mcpNamesLoadPromise) return mcpNamesLoadPromise;
		if (Array.isArray(mcpServerNamesOrLoader)) {
			applyMcpServerNames(mcpServerNamesOrLoader);
			mcpNamesLoadPromise = Promise.resolve(mcpNamesState.known);
			return mcpNamesLoadPromise;
		}
		const loader =
			typeof mcpServerNamesOrLoader === 'function'
				? mcpServerNamesOrLoader
				: async () => [];
		mcpNamesLoadPromise = Promise.resolve()
			.then(() => loader())
			.then((names) => applyMcpServerNames(names))
			.catch(() => applyMcpServerNames([]));
		return mcpNamesLoadPromise;
	};
	if (Array.isArray(mcpServerNamesOrLoader)) {
		ensureMcpServerNames();
	}
	const createMcpServerNamespaceProxy = (getValue) =>
		new Proxy({}, {
			get(_target, name) {
				if (isProxyLookupKey(name)) return undefined;
				void ensureMcpServerNames();
				return getValue(name);
			},
			has(_target, name) {
				if (isProxyLookupKey(name)) return false;
				if (!mcpNamesState.restrict) return true;
				return mcpNamesState.known.includes(name);
			},
			ownKeys() {
				return [...mcpNamesState.known];
			},
			getOwnPropertyDescriptor(_target, name) {
				if (isProxyLookupKey(name)) return undefined;
				if (mcpNamesState.restrict && !mcpNamesState.known.includes(name)) {
					return undefined;
				}
				return {
					configurable: true,
					enumerable: true,
					writable: true,
					value: getValue(name),
				};
			},
		});
	const mcp = createMcpServerNamespaceProxy((serverName) =>
		createOpenNamespaceProxy((toolName) => async (args = {}) =>
			await runtimeBridge.callCapability({
				name: \`mcp:\${serverName}:\${toolName}\`,
				args,
				visitTicket: __kodyCurrentVisitTicket(),
			}),
		),
	);
	const touchMcp = () => {
		void ensureMcpServerNames();
		return mcp;
	};
	return new Proxy({}, {
		get(_target, property) {
			if (typeof property !== 'string' || property === 'then') return undefined;
			if (property === 'mcp') return touchMcp();
			if (property.startsWith('mcp:')) {
				throw new Error(
					\`MCP server tool "\${property}" is not available as a flat kody function. Use kody.mcp[serverName].toolName(input) instead.\`,
				);
			}
			if (property === 'appRateLimit') {
				return async (args = {}) => await runtimeBridge.appRateLimit(args);
			}
			if (property === 'appSpendGet') {
				return async () => await runtimeBridge.appSpendGet();
			}
			if (property === 'appPublisherGet') {
				return async () => await runtimeBridge.appPublisherGet();
			}
			return async (args = {}) => {
				const visitTicket = __kodyCurrentVisitTicket();
				const identityAnswer = __kodyTicketNamesVisitor(visitTicket)
					? null
					: __kodyIdentityOnlyAnswer(identity, property);
				if (identityAnswer) return identityAnswer;
				return await runtimeBridge.callCapability({
					name: property,
					args,
					visitTicket,
				});
			};
		},
		has(_target, property) {
			return property === 'mcp';
		},
		ownKeys() {
			return ['mcp'];
		},
		getOwnPropertyDescriptor(_target, property) {
			if (property !== 'mcp') return undefined;
			return {
				configurable: true,
				enumerable: true,
				writable: true,
				value: touchMcp(),
			};
		},
	});
}

function createRealtimeProxy(runtimeBridge) {
	return {
		emit: async (sessionId, data) =>
			await runtimeBridge.realtimeEmit({
				sessionId,
				data,
			}),
		broadcast: async (input = {}) =>
			await runtimeBridge.realtimeBroadcast({
				data: input.data,
				topic: input.topic,
				facet: input.facet,
			}),
		listSessions: async (input = {}) =>
			await runtimeBridge.realtimeListSessions({
				topic: input.topic,
				facet: input.facet,
			}),
		disconnect: async (sessionId, input = {}) =>
			await runtimeBridge.realtimeDisconnect({
				sessionId,
				code: input.code,
				reason: input.reason,
			}),
	};
}

function createPackageSecretsProxy(runtimeBridge) {
	// Run-identity secrets only; package-bound secrets go through the
	// trusted per-package binding. Alias trimmed with a captured intrinsic.
	const secretArgs = (alias) => ({
		alias,
		visitTicket: __kodyCurrentVisitTicket(),
	});
	return {
		get: async (alias) => {
			const normalizedAlias =
				typeof alias === 'string' ? __kodyReflectApplyCaptured(__kodyStringTrimCaptured, alias, []) : ''
			if (!normalizedAlias) {
				throw new Error('packageSecrets.get requires a non-empty alias.')
			}
			const result = await runtimeBridge.packageSecretGet(
				secretArgs(normalizedAlias),
			)
			if (typeof result?.value !== 'string') {
				throw new Error(
					'packageSecretGet returned invalid response for alias "' +
						normalizedAlias +
						'".',
				)
			}
			return result.value
		},
		has: async (alias) => {
			const normalizedAlias =
				typeof alias === 'string' ? __kodyReflectApplyCaptured(__kodyStringTrimCaptured, alias, []) : ''
			if (!normalizedAlias) {
				throw new Error('packageSecrets.has requires a non-empty alias.')
			}
			const result = await runtimeBridge.packageSecretHas(
				secretArgs(normalizedAlias),
			)
			if (typeof result?.has !== 'boolean') {
				throw new Error(
					'packageSecretHas returned invalid response for alias "' +
						normalizedAlias +
						'".',
				)
			}
			return result.has
		},
	};
}

function createWorkflowsProxy(runtimeBridge) {
	const isoRunAtPattern =
		/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?(?:Z|[+-]\\d{2}:\\d{2})$/;
	const normalizeOptionalString = (input, fieldName) => {
		const value = input?.[fieldName];
		return typeof value === 'string' && value.trim() ? value : null;
	};
	const normalizeRunAt = (input) => {
		const value = input?.runAt;
		if (value === undefined || value === null || value === '') {
			return null;
		}
		const date =
			value instanceof Date
				? value
				: typeof value === 'string'
					? isoRunAtPattern.test(value)
						? new Date(value)
						: null
					: null;
		if (!date || Number.isNaN(date.getTime())) {
			throw new Error(
				'workflows.create requires a valid runAt ISO-8601 date-time string or Date.',
			);
		}
		return date;
	};
	return {
		create: async (input) => {
			if (!input || typeof input !== 'object' || Array.isArray(input)) {
				throw new Error('workflows.create requires a workflow input object.');
			}
			const exportName = normalizeOptionalString(input, 'exportName');
			const code = normalizeOptionalString(input, 'code');
			if ((exportName ? 1 : 0) + (code ? 1 : 0) !== 1) {
				throw new Error('workflows.create requires exactly one of exportName or code.');
			}
			const workflowName = normalizeOptionalString(input, 'workflowName');
			const packageId = normalizeOptionalString(input, 'packageId');
			const runAt = normalizeRunAt(input);
			const idempotencyKey = normalizeOptionalString(input, 'idempotencyKey');
			const payload = {
				...(runAt ? { runAt } : {}),
				...(idempotencyKey ? { idempotencyKey } : {}),
				...(input.params === undefined ? {} : { params: input.params }),
				...(workflowName ? { workflowName } : {}),
				...(packageId ? { packageId } : {}),
				...(exportName ? { exportName } : {}),
				...(code ? { code } : {}),
				...(input.execution === undefined ? {} : { execution: input.execution }),
			};
			return await runtimeBridge.workflowCreate(
				payload,
				__kodyCurrentVisitTicket(),
			);
		},
	};
}

function createEventsProxy(runtimeBridge) {
	return {
		dispatch: async (input) =>
			await runtimeBridge.packageEventDispatch(
				input ?? {},
				__kodyCurrentVisitTicket(),
			),
	};
}

function createAuthenticatedFetchHelper(runtimeBridge) {
	return async function createAuthenticatedFetch(providerName) {
		return async (input, init) => {
			const relativeUrl =
				typeof input === 'string' && input.startsWith('/') ? input : undefined;
			const request = new Request(relativeUrl ? 'https://preview.invalid' : input, init);
			return await __kodyUnwrapGatewayResponse(await runtimeBridge.authenticatedFetch({
				providerName,
				visitTicket: __kodyCurrentVisitTicket(),
				request,
				relativeUrl,
			}));
		};
	}
}

function createInternalDurableObjectState(runtimeBridge, storageId) {
	const listToMap = async (options = {}) => {
		const result = await runtimeBridge.storageList({
			storageId,
			visitTicket: __kodyCurrentVisitTicket(),
			...options,
		});
		return new Map((result?.entries ?? []).map((entry) => [entry.key, entry.value]));
	};
	return {
		id: {
			toString() {
				return storageId;
			},
		},
		blockConcurrencyWhile: async (fn) => await fn(),
		waitUntil() {},
		storage: {
			get: async (key) =>
				(await runtimeBridge.storageGet({
					storageId,
					visitTicket: __kodyCurrentVisitTicket(),
					key,
				})).value,
			put: async (key, value) =>
				await runtimeBridge.storageSet({
					storageId,
					visitTicket: __kodyCurrentVisitTicket(),
					key,
					value,
				}),
			delete: async (key) =>
				await runtimeBridge.storageDelete({
					storageId,
					visitTicket: __kodyCurrentVisitTicket(),
					key,
				}),
			deleteAll: async () =>
				await runtimeBridge.storageClear({
					storageId,
					visitTicket: __kodyCurrentVisitTicket(),
				}),
			list: async (options = {}) => await listToMap(options),
			sql: {
				databaseSize: 0,
			},
		},
	};
}

function createDurableObjectNamespace(runtimeBridge, runtimeEnv, packageId, exportName, ExportedClass) {
	return {
		idFromName(name) {
			return \`\${packageId}:\${exportName}:\${String(name)}\`;
		},
		get(id) {
			const storageId = String(id);
			return {
				fetch: async (request) => {
					const state = createInternalDurableObjectState(runtimeBridge, storageId);
					// Package-internal Durable Objects are an implementation detail.
					// Build an instance shape with the fields user code typically reads
					// (\`ctx\` and \`env\`) without requiring a native DurableObjectState.
					const instance = Object.create(ExportedClass.prototype);
					instance.ctx = state;
					instance.env = runtimeEnv;
					if (typeof instance.fetch !== 'function') {
						throw new Error(\`Package Durable Object "\${exportName}" must implement fetch().\`);
					}
					return await instance.fetch(request);
				},
			};
		},
	};
}

function createPackageAppEnv(env, userModule, runtimeBridge) {
	const packageContext = env.__kodyPackageContext ?? null;
	const packageId = packageContext?.packageId ?? '';
	const runtimeEnv = {
		__proto__: null,
		__kodyPackageContext: packageContext,
		__kodyPackageApps: env.__kodyPackageApps,
		${packageAppRuntimeBindingName}: runtimeBridge,
	};
	for (const [exportName, exported] of Object.entries(userModule)) {
		if (exportName !== 'default' && typeof exported === 'function') {
			const namespace = createDurableObjectNamespace(
				runtimeBridge,
				runtimeEnv,
				packageId,
				exportName,
				exported,
			);
			runtimeEnv[exportName] = namespace;
			runtimeEnv[exportName.toUpperCase()] = namespace;
		}
	}
	return runtimeEnv;
}

${createCredentialClientRuntimeSource()}

// \`call\` is a package's trusted binding call (GHSA-5fv3). Without one the
// public bridge acts as the app package, so no package id is sent.
function createCredentialRuntime(runtimeBridge, call) {
	return __kodyCreateCredentialRuntime((name, args) =>
		typeof call === 'function'
			? call(name, args ?? {})
			: runtimeBridge.credentialClientCall({
				name,
				args: args ?? {},
				visitTicket: __kodyCurrentVisitTicket(),
			}),
	);
}

function createRuntime(runtimeBridge, packageContext, packageApps, mcpServerNamesOrLoader, identity = null) {
	const packageId = packageContext?.packageId ?? '';
	const packageSecrets =
		packageId.length > 0
			? createPackageSecretsProxy(runtimeBridge, packageId)
			: {
					get: async () => {
						throw new Error(
							'packageSecrets.get requires a package runtime context.',
						)
					},
					has: async () => {
						throw new Error(
							'packageSecrets.has requires a package runtime context.',
						)
					},
				}
	const credentialRuntime = createCredentialRuntime(runtimeBridge);
	return {
		kody: createKodyProxy(runtimeBridge, mcpServerNamesOrLoader, identity),
		hasScope,
		hasVisitorCredential: (request, key) =>
			typeof key === 'string' && hasScope(request, \`need:\${key}\`),
		storage: undefined,
		__kodyPackageSecrets: (secretsPackageId) =>
			createPackageSecretsProxy(runtimeBridge, secretsPackageId),
		__kodyPackageStorage: (storagePackageId, storageOptions = {}) => storageOptions.readOnly === true ? ({
			id: 'package:' + encodeURIComponent(storagePackageId),
			readOnly: true,
			get: async (key) =>
				(
					await runtimeBridge.packageStorageGet({
						packageId: storagePackageId,
						key,
						readOnly: true,
					})
				).value,
			list: async (options = {}) =>
				await runtimeBridge.packageStorageList({
					...options,
					packageId: storagePackageId,
					readOnly: true,
				}),
			sql: async (query, params = []) =>
				await runtimeBridge.packageStorageSql({
					packageId: storagePackageId,
					query,
					params,
					writable: false,
					readOnly: true,
				}),
		}) : ({
			id: 'package:' + encodeURIComponent(storagePackageId),
			get: async (key) =>
				(
					await runtimeBridge.packageStorageGet({
						packageId: storagePackageId,
						key,
					})
				).value,
			list: async (options = {}) =>
				await runtimeBridge.packageStorageList({
					...options,
					packageId: storagePackageId,
				}),
			sql: async (query, params = []) =>
				await runtimeBridge.packageStorageSql({
					packageId: storagePackageId,
					query,
					params,
					writable: true,
				}),
			sqlBatch: async (statements) =>
				await runtimeBridge.packageStorageSqlBatch({
					packageId: storagePackageId,
					statements,
				}),
			set: async (key, value) =>
				await runtimeBridge.packageStorageSet({
					packageId: storagePackageId,
					key,
					value,
				}),
			delete: async (key) =>
				await runtimeBridge.packageStorageDelete({
					packageId: storagePackageId,
					key,
				}),
			clear: async () =>
				await runtimeBridge.packageStorageClear({
					packageId: storagePackageId,
				}),
		}),
		createAuthenticatedFetch: createAuthenticatedFetchHelper(runtimeBridge),
		${input.preview && !input.prodPreview ? '__kodyPreviewAuthenticatedFetch: createAuthenticatedFetchHelper(runtimeBridge),' : ''}
		realtime: createRealtimeProxy(runtimeBridge),
		packageSecrets,
		credential: credentialRuntime.credential,
		credentials: credentialRuntime.credentials,
		__kodyCredentialRuntimeFor: (_boundPackageId, call) =>
			createCredentialRuntime(runtimeBridge, call),
		workflows: createWorkflowsProxy(runtimeBridge),
		packages: null,
		events: createEventsProxy(runtimeBridge),
		packageContext,
		packageApps,
	};
}

function createFacetStorageId(packageContext, facetName) {
	const packageId = packageContext?.packageId ?? 'package';
	return \`\${packageId}:facet:\${buildFacetName(facetName)}\`;
}

function serializeRuntimeError(error) {
	return {
		name: error && typeof error.name === 'string' ? error.name : 'Error',
		message:
			error && typeof error.message === 'string'
				? error.message
				: String(error),
	};
}

${createNullPackagesInvokeRewriteHostSource({
	enabled: input.rewriteNullPackagesInvoke,
})}
${createPackageAppSetCookieScrubHostSource({
	packageAppApexHostnames: input.packageAppApexHostnames,
	cookiePrefix: input.packageAppCookiePrefix,
})}

// Objects and errors read as JSON or name: message instead of [object Object].
function formatConsoleLogArg(value) {
	if (typeof value === 'string') return value;
	if (value instanceof Error) {
		return (value.name || 'Error') + ': ' + value.message;
	}
	if (value !== null && typeof value === 'object') {
		try {
			return JSON.stringify(value) ?? String(value);
		} catch {
			return String(value);
		}
	}
	return String(value);
}

${
	input.preview
		? `
const previewLogScope = new AsyncLocalStorage();
const previewConsole = globalThis.console;
globalThis.console = Object.create(previewConsole);
for (const level of ['debug', 'info', 'log', 'warn', 'error']) {
	globalThis.console[level] = (...args) => {
		const capture = previewLogScope.getStore();
		if (capture) capture(level, args);
		else previewConsole[level](...args);
	};
}
`
		: ''
}

function createConsoleLogCapture() {
	const logs = [];
	const previousConsole = globalThis.console;
	const push = (level, args) => {
		${input.preview ? 'if (logs.length >= 16) return;' : ''}
		logs.push({
			level,
			message: args.map(formatConsoleLogArg).join(' ')${input.preview ? '.slice(0, 512)' : ''},
		});
	};
	const captureConsole = {
		...previousConsole,
		debug: (...args) => {
			push('debug', args);
			previousConsole.debug(...args);
		},
		info: (...args) => {
			push('info', args);
			previousConsole.info(...args);
		},
		log: (...args) => {
			push('log', args);
			previousConsole.log(...args);
		},
		warn: (...args) => {
			push('warn', args);
			previousConsole.warn(...args);
		},
		error: (...args) => {
			push('error', args);
			previousConsole.error(...args);
		},
	};
	return {
		logs,
		// Records into this run's log only (redacted with the run record), even
		// while another request owns the global console; never forwarded to
		// Worker console output.
		recordError(...args) {
			push('error', args);
		},
		install() {
			${input.preview ? '' : 'globalThis.console = captureConsole;'}
		},
		restore() {
			${input.preview ? '' : 'globalThis.console = previousConsole;'}
		},${
			input.preview
				? `
		run(fn) {
			return previewLogScope.run(push, fn);
		},`
				: ''
		}
	};
}

function collectQueryParamNames(url) {
	return [...new Set(url.searchParams.keys())];
}

function isSyntheticPackageAppRequest(request) {
	return request.headers.get(${JSON.stringify(packageAppSyntheticHeaderName)}) === ${JSON.stringify(packageAppSyntheticHeaderValue)};
}

${
	input.preview
		? `
function bindPreviewRunBridge(runtimeBridge) {
	return {
		packageRuntimeRunStart: (run) => runtimeBridge.packageRuntimeRunStart(run, __kodyPackageBindingToken),
		packageRuntimeRunFinish: (run) => runtimeBridge.packageRuntimeRunFinish(run, __kodyPackageBindingToken),
	};
}
`
		: ''
}

async function startRuntimeRun(runtimeBridge, input) {
	try {
		return await runtimeBridge.packageRuntimeRunStart(input);
	} catch (error) {
		console.warn('package-app-run-record-start-failed', error);
		return null;
	}
}

function finishRuntimeRun(runtimeBridge, executionCtx, input) {
	// Begin is a WorkerEntrypoint RPC even though beginRunRecord itself is
	// synchronous. Await it only inside waitUntil, chained before finish, so
	// the HTTP/realtime response is not blocked on minting the handle.
	executionCtx.waitUntil(
		(async () => {
			const run = await input.run;
			await runtimeBridge.packageRuntimeRunFinish({
				...input,
				run,
			});
		})(),
	);
}

function trackVisitWork(runtimeBridge, executionCtx, ticket, timing = null) {
	const signal = async (state) =>
		runtimeBridge.packageRuntimeVisitWork(__kodyPackageBindingToken, ticket, state);
	let started;
	let closed = false;
	const pending = new Set();
	const waitUntil = (work) => {
		const promise = Promise.resolve(work);
		if (!ticket || closed) {
			void promise.catch(() => {});
			throw new Error('Package app waitUntil requires an active visit.');
		}
		if (!started) {
			const startedAt = timing ? __kodyTimingNow() : 0;
			started = __kodyTraceAppPhase('kody.app.visit_start_rpc', () => signal('started')).then(
				() => {
					if (timing) timing.visitStartRpc = __kodyTimingNow() - startedAt;
					return true;
				},
				(error) => {
					if (timing) timing.visitStartRpc = __kodyTimingNow() - startedAt;
					console.warn('package-app-visit-work-start-failed', error);
					return false;
				},
			);
		}
		pending.add(promise);
		const remove = () => pending.delete(promise);
		promise.then(remove, remove);
		executionCtx.waitUntil(started.then((live) => live ? promise : undefined));
	};
	const ctx = new Proxy(executionCtx, {
		get(target, key) {
			if (key === 'waitUntil') return waitUntil;
			const value = Reflect.get(target, key, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
	let finished = false;
	const finish = () => {
		if (finished) return started;
		finished = true;
		if (!started) {
			closed = true;
			return;
		}
		executionCtx.waitUntil((async () => {
			const live = await started;
			if (live) {
				while (pending.size) await Promise.allSettled(pending);
			}
			closed = true;
			if (live) await signal('settled');
		})().catch((error) => console.warn('package-app-visit-work-cleanup-failed', error)));
		return started;
	};
	const markResponseWait = () => {
		if (!timing || !started) return;
		const waitStartedAt = __kodyTimingNow();
		return () => { timing.visitStartResponseWait = __kodyTimingNow() - waitStartedAt; };
	};
	return {
		ctx,
		waitUntil,
		finish,
		markResponseWait,
		async withResponse(response) {
			const markWaited = markResponseWait();
			if (!ticket || !response.body || response.webSocket || response.status === 101) {
				await finish();
				markWaited?.();
				return response;
			}
			// Register before the host can mark the response complete.
			await started;
			markWaited?.();
			const reader = response.body.getReader();
			return new Response(new ReadableStream({
				async pull(controller) {
					try {
						const { done, value } = await reader.read();
						if (done) {
							await finish();
							controller.close();
						} else {
							controller.enqueue(value);
						}
					} catch (error) {
						await finish();
						throw error;
					}
				},
				async cancel(reason) {
					try {
						await reader.cancel(reason);
					} finally {
						await finish();
					}
				},
			}), response);
		},
	};
}

// When the caller disconnects, the runtime cancels this invocation and only
// waitUntil work keeps running. Holding the handler in waitUntil lets it
// finish and record its outcome. A handler still running after the grace is
// reported instead of leaving the run without an outcome.
function serveThroughCallerDisconnect(executionCtx, request, input) {
	const startedAt = Date.now();
	const handled = input.handle();
	let settled = false;
	const done = handled.then(
		() => {
			settled = true;
		},
		() => {
			settled = true;
		},
	);
	executionCtx.waitUntil(done);
	const onDisconnect = () => {
		if (settled) return;
		input.onDisconnect(Date.now() - startedAt);
		let graceTimer;
		const grace = new Promise((resolve) => {
			graceTimer = setTimeout(resolve, input.graceMs);
		});
		executionCtx.waitUntil(
			Promise.race([done, grace]).then(() => {
				clearTimeout(graceTimer);
				if (!settled) input.onGraceExpired();
			}),
		);
	};
	const signal = request.signal;
	if (signal?.aborted) {
		onDisconnect();
	} else {
		signal?.addEventListener('abort', onDisconnect, { once: true });
	}
	return handled;
}

function resolveRealtimeHandler(userModule, facetName) {
	const facetExportName = buildFacetClassExportName(facetName);
	if (typeof userModule[facetExportName] === 'function') {
		return {
			kind: 'class',
			exported: userModule[facetExportName],
		};
	}
	if (typeof userModule.handleRealtimeEvent === 'function') {
		return {
			kind: 'function',
			exported: userModule.handleRealtimeEvent,
		};
	}
	const candidate = userModule.default ?? userModule;
	if (candidate && typeof candidate.onRealtimeEvent === 'function') {
		return {
			kind: 'bound-method',
			exported: candidate,
		};
	}
	if (typeof candidate === 'function' && typeof candidate.prototype?.onRealtimeEvent === 'function') {
		return {
			kind: 'class',
			exported: candidate,
		};
	}
	return null;
}

async function readRuntimeRunId(runtimeRun) {
	try {
		const run = await runtimeRun;
		return run && typeof run.id === 'string' ? run.id : null;
	} catch (error) {
		console.warn('package-app-run-record-read-failed', error);
		return null;
	}
}

function withoutAuthorRuntimeErrorHeader(response) {
	if (!response?.headers?.has(${JSON.stringify(packageAppRuntimeErrorHeader)})) {
		return response;
	}
	try {
		const headers = new Headers(response.headers);
		headers.delete(${JSON.stringify(packageAppRuntimeErrorHeader)});
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	} catch (error) {
		// Body may be locked/disturbed; still drop the internal marker so serve
		// does not treat an authored 5xx as a runtime throw.
		const fallbackHeaders = new Headers(response.headers);
		fallbackHeaders.delete(${JSON.stringify(packageAppRuntimeErrorHeader)});
		return new Response(null, {
			status: response.status,
			statusText: response.statusText,
			headers: fallbackHeaders,
		});
	}
}

function tagPackageAppRuntimeRun(response, runtimeRunId) {
	if (!runtimeRunId || !response || response.status < 500) return response;
	try {
		const headers = new Headers(response.headers);
		headers.delete(${JSON.stringify(packageAppRuntimeErrorHeader)});
		headers.set(${JSON.stringify(packageAppRuntimeRunIdHeader)}, runtimeRunId);
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	} catch (error) {
		const fallbackHeaders = new Headers(response.headers);
		fallbackHeaders.delete(${JSON.stringify(packageAppRuntimeErrorHeader)});
		fallbackHeaders.set(${JSON.stringify(packageAppRuntimeRunIdHeader)}, runtimeRunId);
		return new Response(null, {
			status: response.status,
			statusText: response.statusText,
			headers: fallbackHeaders,
		});
	}
}

export class ${packageAppEntrypointName} extends WorkerEntrypoint {
	async fetch(request) {
		const startedAt = __kodyTimingNow();
		__kodyTraceAppPhase('kody.app.wrapper_entry', (span) => {
			if (span?.isTraced) {
				const requestId = request.headers.get(${JSON.stringify(packageAppRequestIdHeader)});
				if (requestId) span.setAttribute('kody.request_id', requestId);
			}
		});
		const cold = !__kodyIsolateServedFetch;
		__kodyIsolateServedFetch = true;
		__kodyMarkCpuSample(request, cold);
		const timing = { userModule: null, handler: null, wrapperToUserFetch: null };
		const diagnostics = {};
		const response = await __kodyTraceAppPhase('kody.app.request', (span) => {
			if (span?.isTraced) {
				span.setAttribute('kody.app.cold', cold);
				const requestId = request.headers.get(${JSON.stringify(packageAppRequestIdHeader)});
				if (requestId) span.setAttribute('kody.request_id', requestId);
			}
			return __kodyDispatchDiagnostics.run(diagnostics, () => this.#serveAppRequest(request, timing, startedAt));
		});
		if (!response || response.webSocket || response.status === 101) return response;
		try {
			const tagged = new Response(response.body, response);
			tagged.headers.set(
				${JSON.stringify(packageAppDispatchTimingHeader)},
				(cold ? '1,' : '0,') + startedAt + ',' +
				(timing.userModule ?? '') + ',' + (timing.handler ?? '') + ';' +
				(cold && __kodyModuleEvalStartedAt > 0 && startedAt >= __kodyModuleEvalStartedAt
					? startedAt - __kodyModuleEvalStartedAt : '') + ',' +
				(diagnostics.storageRpc ?? '') + ',' + (diagnostics.storage?.bridgeToDoMs ?? '') + ',' +
				(diagnostics.storage?.doReadMs ?? '') + ',' + (diagnostics.limiterRpc ?? '') +
				',' + (diagnostics.limiterLease ?? '') + ';' +
				(timing.wrapperToUserFetch ?? '') + ';' +
				[timing.runtimeImport, timing.visitStartRpc, timing.visitStartResponseWait].join(','),
			);
			return tagged;
		} catch {
			return response;
		}
	}

	async #serveAppRequest(request, timing, startedAt) {
		const runtimeBridge = __kodySettledBridge(this.env.${packageAppRuntimeBindingName});
		const requestUrl = new URL(request.url);
		// Read before any package code runs. Ticket and visitor stay in ALS
		// for this request only; they never enter module scope.
		const visitTicket = __kodyReadVisitTicket(request);
		const identityOnlyVisitor = __kodyTicketNamesVisitor(visitTicket)
			? null
			: __kodyReadIdentityOnlyVisitor(request);
		const runtimeRun = startRuntimeRun(${input.preview ? 'bindPreviewRunBridge(runtimeBridge)' : 'runtimeBridge'}, {
			surface: 'app_fetch',
			name: requestUrl.pathname,
			visitTicket,
			metadata: {
				method: request.method,
				queryParamNames: collectQueryParamNames(requestUrl),
				...(isSyntheticPackageAppRequest(request) ? { synthetic: true } : {}),
			},
		});
		const consoleCapture = createConsoleLogCapture();
		const runtime = createRuntime(
			runtimeBridge,
			this.env.__kodyPackageContext ?? null,
			this.env.__kodyPackageApps ?? null,
			${mcpServerNamesExpr},
			identityOnlyVisitor,
		);
		let runFinished = false;
		const finishRun = (finish) => {
			if (runFinished) return;
			runFinished = true;
			finishRuntimeRun(${input.preview ? 'bindPreviewRunBridge(runtimeBridge)' : 'runtimeBridge'}, this.ctx, {
				run: runtimeRun,
				...finish,
				logs: consoleCapture.logs,
			});
		};
		return await serveThroughCallerDisconnect(this.ctx, request, {
			graceMs: ${packageAppCallerDisconnectGraceMs},
			onDisconnect: (elapsedMs) => {
				console.warn(
					'package-app-caller-disconnected ' +
						JSON.stringify({
							elapsedMs,
							graceMs: ${packageAppCallerDisconnectGraceMs},
						}),
				);
			},
			onGraceExpired: () => {
				console.error(${JSON.stringify(packageAppCallerDisconnectGraceExpiredLog)});
				finishRun({
					status: 'error',
					error: {
						name: ${JSON.stringify(packageInvocationClientDisconnectedErrorName)},
						message: ${JSON.stringify(packageAppCallerDisconnectGraceExpiredMessage)},
					},
				});
			},
			handle: async () => {
		let visitWork;
		try {
			visitWork = trackVisitWork(runtimeBridge, this.ctx, visitTicket, timing);
			consoleCapture.install();
			const response = await ${input.preview ? 'consoleCapture.run(() => ' : ''}__kodyVisitStorage.run({ ticket: visitTicket, waitUntil: visitWork.waitUntil }, async () => await __kodyRuntimeStorage.run(runtime, async () => await __kodyRunUserCode(this.env, async () => {
				const userModule = await __kodyTimeAppPhase('kody.app.user_module', timing, 'userModule', () => import(${JSON.stringify(`./${input.mainModule}`)}));
				const runtimeEnv = createPackageAppEnv(this.env, userModule, runtimeBridge);
				const candidate = userModule.default ?? userModule;
				const fetchHandler =
					typeof candidate === 'function'
						? candidate
						: candidate && typeof candidate.fetch === 'function'
							? candidate.fetch.bind(candidate)
							: null;
				if (!fetchHandler) {
					throw new Error('Package apps must default export a fetch handler or an object with fetch().');
				}
				return await __kodyTimeAppPhase('kody.app.handler', timing, 'handler', () => {
					timing.wrapperToUserFetch = Math.max(0, __kodyTimingNow() - startedAt);
					return fetchHandler(request, runtimeEnv, visitWork.ctx);
				});
			}, identityOnlyVisitor, timing)))${input.preview ? ')' : ''};
			// Authors (or proxied upstreams) must not set the internal throw
			// marker; only the catch path below may attach it.
			let outgoing = withoutAuthorRuntimeErrorHeader(response);
			// Strip Set-Cookie Domain that would cover the package-app apex or
			// another tenant. Warn into consoleCapture so Activity shows it.
			const scrubbedCookies = __kodyScrubPackageAppSetCookieDomains(
				outgoing,
				requestUrl.hostname,
			);
			outgoing = scrubbedCookies.response;
			if (scrubbedCookies.stripped.length > 0) {
				// Activity capture stringifies args; keep details as one JSON string.
				console.warn(
					'package-app-set-cookie-domain-stripped ' +
						JSON.stringify({
							hostname: requestUrl.hostname,
							pathname: requestUrl.pathname,
							stripped: scrubbedCookies.stripped,
					}),
				);
			}
			if (scrubbedCookies.dropped.length > 0) {
				console.warn(
					${JSON.stringify(`${packageAppCookieNameDroppedLabel} `)} +
						JSON.stringify({
							hostname: requestUrl.hostname,
							pathname: requestUrl.pathname,
							dropped: scrubbedCookies.dropped,
						}),
				);
			}
			if (outgoing && outgoing.status >= 500) {
				const runtimeRunId = await readRuntimeRunId(runtimeRun);
				console.error('package-app-runtime-http-error', {
					runtimeRunId,
					httpStatus: outgoing.status,
				});
				outgoing = tagPackageAppRuntimeRun(outgoing, runtimeRunId);
			}
			finishRun({
				status: ${input.preview ? "response.status >= 500 ? 'error' : 'success'" : "'success'"},
				metadata: {
					httpStatus: response.status,
				},
			});
			if (request.method === 'HEAD') {
				const markWaited = visitWork.markResponseWait();
				await visitWork.finish();
				markWaited?.();
				return outgoing;
			}
			return await visitWork.withResponse(outgoing);
		} catch (error) {
			const markWaited = visitWork?.markResponseWait();
			await visitWork?.finish();
			markWaited?.();
			const enrichedError = enrichUnboundPackagesInvokeError(error);
			const runtimeRunId = await readRuntimeRunId(runtimeRun);
			const serializedError = serializeRuntimeError(enrichedError);
			consoleCapture.recordError(
				'package-app-runtime-threw',
				serializedError.name + ': ' + serializedError.message,
				JSON.stringify({ runtimeRunId }),
			);
			finishRun({
				status: 'error',
				error: serializedError,
			});
			// Dynamic Worker fetch does not preserve custom Error properties.
			// Return a tagged 500 so the serve path can log runtimeRunId and
			// render the package-entrypoint error page.
			const headers = new Headers({
				[${JSON.stringify(packageAppRuntimeErrorHeader)}]: '1',
			});
			if (runtimeRunId) {
				headers.set(${JSON.stringify(packageAppRuntimeRunIdHeader)}, runtimeRunId);
			}
			${
				input.exposeDevErrors === true
					? `headers.set('content-type', 'application/json');
			return new Response(
				JSON.stringify({
					...serializedError,
					stack:
						enrichedError && typeof enrichedError.stack === 'string'
							? enrichedError.stack
							: '',
				}),
				{ status: 500, headers },
			);`
					: 'return new Response(null, { status: 500, headers });'
			}
		} finally {
			consoleCapture.restore();
		}
			},
		});
	}

	${
		input.previewDispatch
			? `
	async invokePreview(input) {
		const runtimeBridge = __kodySettledBridge(this.env.${packageAppRuntimeBindingName});
		const runBridge = bindPreviewRunBridge(runtimeBridge);
		const capture = createConsoleLogCapture();
		const runtime = createRuntime(runtimeBridge, this.env.__kodyPackageContext ?? null, this.env.__kodyPackageApps ?? null, ${mcpServerNamesExpr});
		let result;
		let visitWork;
		try {
			const ticket = input.visitTicket ?? null;
			visitWork = await trackVisitWork(runtimeBridge, this.ctx, ticket);
			result = await capture.run(() => __kodyVisitStorage.run({ ticket, waitUntil: visitWork.waitUntil }, () => __kodyRuntimeStorage.run(runtime, () => __kodyRunUserCode(this.env, async () => {
				const module = await import(${JSON.stringify(`./${input.mainModule}`)});
				const value = await module.__kodyPreviewDispatch(input.path, input.params);
				const json = JSON.stringify(value ?? null);
				if (!json || new TextEncoder().encode(json).length > 102400)
					throw new Error('Preview result must be JSON under the size limit.');
				return json;
			}))));
		} catch (error) {
			const serialized = serializeRuntimeError(error);
			capture.recordError(serialized.name + ': ' + serialized.message);
		} finally {
			visitWork?.finish();
		}
		const status = result === undefined ? 'error' : 'success';
		await runBridge.packageRuntimeRunFinish({
			run: { id: input.runId, surface: input.surface },
			status,
			logs: capture.logs,
		});
		return { status, ...(result !== undefined && { result }) };
	}
	`
			: ''
	}

	async handleRealtimeEvent(payload) {
		const runtimeBridge = __kodySettledBridge(this.env.${packageAppRuntimeBindingName});
		const visitTicket =
			payload && typeof payload.__kodyVisitTicket === 'string'
				? payload.__kodyVisitTicket
				: null;
		const { __kodyVisitTicket: _visitTicket, ...userPayload } = payload ?? {};
		const identityOnlyVisitor = ${input.preview ? '__kodyIdentityOnlyVisitor(userPayload.visitor)' : 'null'};
		const runtimeRun = startRuntimeRun(${input.preview ? 'bindPreviewRunBridge(runtimeBridge)' : 'runtimeBridge'}, {
			surface: 'app_realtime',
			name: buildFacetName(payload?.facet),
			visitTicket,
			sessionId: payload?.sessionId,
			metadata: {
				facet: payload?.facet,
				topic: payload?.topic,
			},
		});
		const consoleCapture = createConsoleLogCapture();
		const runtime = createRuntime(
			runtimeBridge,
			this.env.__kodyPackageContext ?? null,
			this.env.__kodyPackageApps ?? null,
			${mcpServerNamesExpr},
			identityOnlyVisitor,
		);
		let visitWork;
		try {
			visitWork = trackVisitWork(runtimeBridge, this.ctx, visitTicket);
			consoleCapture.install();
			const result = await ${input.preview ? 'consoleCapture.run(() => ' : ''}__kodyVisitStorage.run({ ticket: visitTicket, waitUntil: visitWork.waitUntil }, async () => await __kodyRuntimeStorage.run(runtime, async () => await __kodyRunUserCode(this.env, async () => {
				const userModule = await import(${JSON.stringify(`./${input.mainModule}`)});
				const runtimeEnv = createPackageAppEnv(this.env, userModule, runtimeBridge);
				const resolved = resolveRealtimeHandler(userModule, userPayload?.facet);
				if (!resolved) {
					return { actions: [] };
				}
				if (resolved.kind === 'function') {
					return await resolved.exported(userPayload, runtimeEnv, visitWork.ctx);
				}
				if (resolved.kind === 'bound-method') {
					return await resolved.exported.onRealtimeEvent(userPayload, runtimeEnv, visitWork.ctx);
				}
				const state = createInternalDurableObjectState(
					runtimeBridge,
					createFacetStorageId(this.env.__kodyPackageContext ?? null, userPayload?.facet),
				);
				const instance = Object.create(resolved.exported.prototype);
				instance.ctx = state;
				instance.env = runtimeEnv;
				if (typeof instance.onRealtimeEvent !== 'function') {
					throw new Error(\`Package app facet "\${buildFacetName(userPayload?.facet)}" must implement onRealtimeEvent().\`);
				}
				return await instance.onRealtimeEvent(userPayload, runtimeEnv, visitWork.ctx);
			}, identityOnlyVisitor)))${input.preview ? ')' : ''};
			finishRuntimeRun(${input.preview ? 'bindPreviewRunBridge(runtimeBridge)' : 'runtimeBridge'}, this.ctx, {
				run: runtimeRun,
				status: 'success',
				logs: consoleCapture.logs,
			});
			return result;
		} catch (error) {
			const enrichedError = enrichUnboundPackagesInvokeError(error);
			const serializedError = serializeRuntimeError(enrichedError);
			consoleCapture.recordError(
				'package-app-runtime-threw',
				serializedError.name + ': ' + serializedError.message,
			);
			finishRuntimeRun(${input.preview ? 'bindPreviewRunBridge(runtimeBridge)' : 'runtimeBridge'}, this.ctx, {
				run: runtimeRun,
				status: 'error',
				error: serializedError,
				logs: consoleCapture.logs,
			});
			throw enrichedError;
		} finally {
			await visitWork?.finish();
			consoleCapture.restore();
		}
	}
}
`.trim()
}

type PackageAppWorkerOptions = Parameters<Env['APP_LOADER']['load']>[0]

/**
 * Request-independent part of a package app worker build: modules, compat
 * settings, plain env values, and the props the request-bound bindings carry.
 * The loopback bindings themselves (`KODY_RUNTIME` and the `KodyFetchGateway`
 * globalOutbound) are request-bound I/O objects, so they are minted per
 * request by `materializePackageAppWorkerOptions` instead of being cached.
 * The billing worker ID, when available, comes from the user modules before
 * the generated waitUntil shim is added.
 * Permanent: a platform compatibility setting, not a legacy path.
 */
type PackageAppWorkerTemplate = {
	options: Omit<PackageAppWorkerOptions, 'env' | 'globalOutbound'> & {
		env: Record<string, unknown>
	}
	bridgeProps: PackageAppRuntimeBridgeProps
	gatewayProps: FetchGatewayProps
	billingWorkerId: string | null
}

type PackageAppWorkerBuild = {
	workerId: string | null
	template: PackageAppWorkerTemplate
}

// Caches the request-independent build (bundle lookup + hydration + wrapper +
// binding props). Never cache loader stubs or loopback bindings: both are
// bound to the request that created them. A cached `KODY_RUNTIME` /
// `KodyFetchGateway` fetcher made the loader fail with "Cannot perform I/O on
// behalf of a different request" whenever it (re)loaded the dynamic isolate
// from any request other than the one that built the options.
const packageAppWorkerOptionsCache =
	createPublishedPackagePromiseCache<PackageAppWorkerBuild>()

/**
 * Mint the request-bound loopback bindings for one loader call. Call it inside
 * the `APP_LOADER.get` callback (or right before `APP_LOADER.load`) so the
 * bindings belong to the request that loads the isolate. Visitor identity,
 * request context, and the credential binding come from `requestVisit`, never
 * from the cached template. A warm isolate may skip this factory; ticketless
 * bridge and gateway paths stay anonymous and do not inherit frozen props.
 */
export function materializePackageAppWorkerOptions(
	template: PackageAppWorkerTemplate,
	requestVisit?: PackageAppRequestVisit | null,
	tails?: Array<Fetcher> | null,
): PackageAppWorkerOptions {
	const credentialClientBinding =
		requestVisit?.credentialClientBinding ?? newRunCredentialClientBinding()
	const visitor = requestVisit?.visitor ?? null
	const request = requestVisit?.request ?? null
	const email = requestVisit?.email ?? template.bridgeProps.email
	const displayName =
		requestVisit?.displayName ?? template.bridgeProps.displayName
	const gatewayProps: FetchGatewayProps = {
		...template.gatewayProps,
		email,
		request,
		credentialClientBinding,
	}
	const bridgeProps: PackageAppRuntimeBridgeProps = {
		...template.bridgeProps,
		visitor,
		email,
		displayName,
		credentialClientBinding,
		gatewayProps,
		visitTicket: requestVisit?.ticket ?? null,
	}
	const bridge = requireLocalPackageAppRuntimeBridge()({ props: bridgeProps })
	return {
		...template.options,
		env: {
			...template.options.env,
			[packageAppRuntimeBindingName]: bridge,
		},
		globalOutbound: template.bridgeProps.anonymousPreviewShare
			? null
			: template.bridgeProps.preview && !template.bridgeProps.preview.target
				? template.bridgeProps.previewMocks
					? bridge
					: null
				: (workerExports?.KodyFetchGateway?.({ props: gatewayProps }) ?? null),
		...(tails && tails.length > 0 ? { tails } : {}),
	} as PackageAppWorkerOptions
}

/**
 * Last-resort path for a package app without a stable worker id. Every call
 * starts a new billed Dynamic Worker, so it logs and alerts each time.
 */
function loadPackageAppWithoutWorkerId(input: {
	env: Env
	packageId: string
	workerOptions: Parameters<Env['APP_LOADER']['load']>[0]
}) {
	console.error('package-app-served-without-worker-id', {
		packageId: input.packageId,
	})
	Sentry.withScope((scope) => {
		scope.setLevel('error')
		scope.setFingerprint(['package-app-served-without-worker-id'])
		scope.setTag('package_app.worker_id', 'missing')
		Sentry.captureMessage('Package app served without a worker id')
	})
	return input.env.APP_LOADER.load(input.workerOptions)
}

export async function createPackageAppWorkerId(input: {
	cacheKey: string
	workerOptions: Pick<
		PackageAppWorkerOptions,
		'modules' | 'compatibilityDate' | 'compatibilityFlags' | 'mainModule'
	>
	/** Daily rotating binding token (hashed, so UTC-day rotation mints a fresh isolate without embedding harness bytes). */
	packageBindingToken?: string | null
}) {
	// Typed modules (`data`, `wasm`, ...) hash by their tagged bytes so every
	// package app keeps a stable loader id. Returning null here would push the
	// app onto `APP_LOADER.load()`, one billed Dynamic Worker per request.
	// Kody-owned runtime modules and the generated main wrapper are excluded
	// from the hash and governed by `packageAppRuntimeVersion`, so ordinary
	// Kody deploys reuse warm isolates without busting the LOADER id.
	const userModules = stripKodyRuntimeModules(
		(input.workerOptions.modules ?? {}) as WorkerLoaderModules,
	)
	const moduleEntries = await Promise.all(
		Object.entries(userModules)
			.filter(([modulePath]) => modulePath !== input.workerOptions.mainModule)
			.map(
				async ([modulePath, moduleValue]) =>
					[
						modulePath,
						typeof moduleValue === 'string'
							? moduleValue
							: `sha256:${await sha256Hex(
									workerLoaderModuleBytes(moduleValue as WorkerLoaderModule),
								)}`,
					] as const,
			),
	)
	const sortedModuleEntries = [...moduleEntries].sort(([left], [right]) =>
		left.localeCompare(right),
	)
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(
			JSON.stringify([
				'package-app-worker@v2',
				packageAppRuntimeVersion,
				input.cacheKey,
				input.packageBindingToken ?? null,
				input.workerOptions.compatibilityDate ?? null,
				input.workerOptions.compatibilityFlags ?? [],
				input.workerOptions.mainModule,
				sortedModuleEntries,
			]),
		),
	)
	const hash = btoa(String.fromCharCode(...new Uint8Array(digest)))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '')
	return `package-app-${hash.slice(0, 43)}`
}

/**
 * Keys the cached build: owner, package, commit, and mount. Visitor identity
 * is per-request (header + visit ticket), so it is not part of the key.
 * Separate mounts (app origin, subdomain, custom domain) still get separate
 * workers because base URL, app base path, and hosted URL stay in the key.
 */
export function createPackageAppWorkerCacheKey(input: {
	userId: OwnerId
	orgSlug: string | null
	packageId: string
	kodyId: string
	sourceId: string
	publishedCommit: string | null
	baseUrl: string
	appBasePath: string
	hostedUrl: string
	preview?: PackagePreviewRuntimeIdentity
	anonymousPreviewShare?: boolean
}) {
	if (!input.publishedCommit) {
		return null
	}
	return JSON.stringify([
		input.userId,
		input.orgSlug,
		input.packageId,
		input.kodyId,
		input.sourceId,
		input.publishedCommit,
		input.baseUrl,
		input.appBasePath,
		input.hostedUrl,
		...(input.preview ? [input.preview.id, input.preview.artifactDigest] : []),
		...(input.anonymousPreviewShare ? ['anonymous-preview-share'] : []),
	])
}

function packageAppVisitorOf(
	callerContext: McpCallerContext,
	servingUsername?: string,
): { orgSlug: string | null; visitor: RuntimePackageAppVisitor | null } {
	const request = callerContext.request
	if (!request) {
		return { orgSlug: servingUsername ?? null, visitor: null }
	}
	if (!request.actor) {
		throw new Error('A package app acts only as its visitor.')
	}
	return {
		orgSlug: request.org.slug,
		visitor: {
			userId: request.actor.userId,
			username: request.actor.username ?? '',
			role: request.membership?.role ?? null,
		},
	}
}

/**
 * The owning org's slug on the shared worker, so the wrapper may answer
 * `metaGetCurrentUser` from the platform visitor header when there is no
 * visit ticket (identity-only or anonymous). A ticket skips that shortcut.
 */
function identityOnlyOrgSlugOf(input: {
	runtime: { servingUsername?: string }
	savedPackage: { name: string }
	preview?: PackagePreviewRuntimeIdentity
}): string {
	return input.preview
		? getUsernameFromPackageName(input.savedPackage.name)
		: (input.runtime.servingUsername ?? '')
}

function getUsernameFromPackageName(packageName: string) {
	const separatorIndex = packageName.indexOf('/')
	if (!packageName.startsWith('@') || separatorIndex <= 1) {
		throw new Error(
			`Saved package name "${packageName}" must include a username scope.`,
		)
	}
	return packageName.slice(1, separatorIndex)
}

function packageAppPublicBasePath(input: {
	mount: PackageAppMount | undefined
	username: string
	kodyId: string
}): string {
	switch (input.mount) {
		case 'user-subdomain':
			return buildPackageAppSubdomainPath({ kodyId: input.kodyId })
		case 'custom-hostname':
			// Customer hosts serve the app at `/`, so assets live at `/_assets`.
			return ''
		case 'username-path':
		case undefined:
			return buildPackageAppPath({
				username: input.username,
				kodyId: input.kodyId,
			})
		default: {
			input.mount satisfies never
			throw new Error(`Unknown package app mount: ${String(input.mount)}`)
		}
	}
}

async function buildPackageAppPublicContext(input: {
	env: Env
	baseUrl: string
	savedPackage: { id: string; kodyId: string; name: string }
	preview?: PackagePreviewRuntimeIdentity
	runtime: {
		servingUsername?: string
		hostedOrigin?: string
		mount?: PackageAppMount
	}
}) {
	const cookiePrefix = await packageAppCookiePrefix(packageAppRuntimeId(input))
	const hosted = hostedPackageAppPublicLocation(input)
	if (hosted) return { ...hosted, cookiePrefix }
	// Background/synthetic callers get the canonical hosted URL, the same one
	// non-app runs read in packageContext.
	const canonical = await resolveCanonicalPackageAppLocation({
		env: input.env,
		baseUrl: input.baseUrl,
		packageName: input.savedPackage.name,
	})
	return { ...canonical, cookiePrefix }
}

function packageAppRuntimeId(input: {
	savedPackage: { id: string }
	preview?: PackagePreviewRuntimeIdentity
}) {
	return input.preview ? `preview:${input.preview.id}` : input.savedPackage.id
}

function packageAppVisitRuntimeId(
	input: Parameters<typeof packageAppRuntimeId>[0],
) {
	const id = packageAppRuntimeId(input)
	return input.preview?.target === 'prod'
		? `${id}:${input.preview.artifactDigest}`
		: id
}

export type SealedPackageAppPreview = PackagePreviewRuntimeIdentity & {
	bundle: RuntimeBundle & { hydrated: HydratedKodyRuntimeModules }
	client: PackageAppClientArtifact | null
	manifest: AuthoredPackageJson
	mocks?: SealedPackagePreviewMocks
	mockIntegrationApiBaseUrls: Readonly<Record<string, string>>
	dispatch?: boolean
	credentialNeeds?: ReadonlyArray<CredentialNeed>
}

function hostedPackageAppPublicLocation(input: {
	savedPackage: { name: string }
	runtime: {
		servingUsername?: string
		hostedOrigin?: string
		mount?: PackageAppMount
	}
}) {
	const username =
		input.runtime.servingUsername ??
		getUsernameFromPackageName(input.savedPackage.name)
	// Public URLs use the name leaf (Kent: slug = leaf). Keep kodyId on the
	// package context as identity; only the path segment switches to the leaf.
	const urlSlug = getPackageNameLeaf(input.savedPackage.name)
	if (input.runtime.hostedOrigin) {
		// Request-scoped: the mount the request actually arrived on. On a
		// per-user subdomain the username lives in the hostname, so the app is
		// mounted at `/packages/{slug}`; inline serving keeps the
		// `/@{username}` path prefix.
		const appBasePath = packageAppPublicBasePath({
			mount: input.runtime.mount,
			username,
			kodyId: urlSlug,
		})
		return {
			appBasePath,
			hostedUrl: `${input.runtime.hostedOrigin.replace(/\/+$/, '')}${appBasePath}`,
		}
	}
	return null
}

function resolvePackageAppManifest(input: {
	manifest?: AuthoredPackageJson
	source?: EntitySourceRow
	sourceFiles?: Record<string, string>
	savedPackage: {
		manifestPath: string
	}
}) {
	if (input.manifest) {
		return input.manifest
	}
	const packageJsonContent = input.sourceFiles?.['package.json']
	if (!packageJsonContent) {
		throw new Error('Saved package is missing package.json.')
	}
	return parseAuthoredPackageJson({
		content: packageJsonContent,
		manifestPath:
			input.source?.manifest_path ?? input.savedPackage.manifestPath,
		mode: 'published',
	})
}

async function resolvePersistablePackageSource(input: {
	env: Env
	userId: OwnerId
	source?: EntitySourceRow
	sourceId: string
}) {
	if (input.source?.user_id === input.userId && input.source.repo_id) {
		return input.source
	}
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.user_id !== input.userId) {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
		throw new Error(`Saved package source "${input.sourceId}" was not found.`)
	}
	return toServingSourceView(source)
}

async function resolvePackageAppBundledArtifact(input: {
	env: Env
	userId: OwnerId
	source?: EntitySourceRow
	manifest: AuthoredPackageJson
	savedPackage: {
		id: string
		kodyId: string
		sourceId: string
		publishedCommit: string | null
		manifestPath: string
		sourceRoot: string
	}
	loadSourceFiles?: () => Promise<Record<string, string>>
	sourceFiles?: Record<string, string>
	/** The commit `loadSourceFiles` reads when it trails the serving commit. */
	pinnedCommit?: string | null
	baseUrl: string
}): Promise<RuntimeBundle> {
	const appEntry = getPackageAppEntryPath(input.manifest)
	if (!appEntry) {
		throw new Error(
			`Saved package "${input.savedPackage.kodyId}" does not define kody.app.entry.`,
		)
	}
	const sourceForCache = input.source ?? {
		id: input.savedPackage.sourceId,
		published_commit: input.savedPackage.publishedCommit,
		manifest_path: input.savedPackage.manifestPath,
		source_root: input.savedPackage.sourceRoot,
	}
	const inMemoryCacheKey = createPublishedPackageAppBundleCacheKey({
		userId: input.userId,
		source: sourceForCache,
		entryPoint: appEntry,
	})
	if (!input.savedPackage.publishedCommit) {
		const sourceFiles = await resolvePackageAppSourceFiles(input)
		assertPublishedSourceCanRebuildWithoutInstallingDeps({
			sourceFiles,
			bundleLabel: `Saved package app "${input.savedPackage.kodyId}"`,
		})
		return await buildKodyAppBundle({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			sourceFiles,
			entryPoint: appEntry,
			rootPackageId: input.savedPackage.id,
			cacheKey: inMemoryCacheKey,
		})
	}
	const loadedArtifact = await loadPublishedBundleArtifactByIdentity({
		env: input.env,
		userId: input.userId,
		sourceId: input.savedPackage.sourceId,
		kind: 'app',
		artifactName: null,
		entryPoint: appEntry,
		commit: input.savedPackage.publishedCommit,
	})
	const currentArtifact =
		loadedArtifact?.artifact &&
		isPublishedBundleArtifactCurrentForCommit({
			artifact: loadedArtifact.artifact,
			rowPublishedCommit: loadedArtifact.row?.publishedCommit,
			currentPublishedCommit: input.savedPackage.publishedCommit,
		})
			? loadedArtifact.artifact
			: null
	// A pre-fix bundle that inlines other packages may need one rebuild so
	// each package's fetch acts as that package (GHSA-5fv3-qv7j-rqf5).
	if (
		currentArtifact &&
		!(await isUnrepairablePreBindingArtifact(currentArtifact))
	) {
		return servePublishedAppArtifact(currentArtifact)
	}
	// Only a caller that passes no source at all keeps serving the published
	// bundle (logged so the unbound bundle is visible). A source load that
	// fails propagates instead of silently serving an unrepaired bundle.
	if (currentArtifact && !input.sourceFiles && !input.loadSourceFiles) {
		console.warn(
			JSON.stringify({
				event: 'pre_binding_bundle_served_without_source',
				sourceId: input.savedPackage.sourceId,
				surface: 'app',
			}),
		)
		return servePublishedAppArtifact(currentArtifact)
	}
	const sourceFiles = await resolvePackageAppSourceFiles(input)
	if (
		currentArtifact &&
		!(await publishedArtifactNeedsPackageBindingRebuild({
			artifact: currentArtifact,
			sourceFiles,
		}))
	) {
		return servePublishedAppArtifact(currentArtifact)
	}
	assertPublishedSourceCanRebuildWithoutInstallingDeps({
		sourceFiles,
		bundleLabel: `Saved package app "${input.savedPackage.kodyId}"`,
	})
	// The caller's manifest and source row may come from the freshness-cached
	// invoke contract and trail a republish by up to the freshness TTL, while
	// the source-file load above is always current. Re-derive the app entry
	// from those files and persist against a freshly loaded source row so the
	// bundle identity matches the commit being built.
	const rebuildAppEntry = resolvePackageAppEntryFromSourceFiles({
		sourceFiles,
		savedPackage: input.savedPackage,
	})
	const compiled = await buildKodyAppBundle({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceFiles,
		entryPoint: rebuildAppEntry,
		rootPackageId: input.savedPackage.id,
		cacheKey: inMemoryCacheKey,
		recordCredentialImports: true,
	})
	const persistableSource = await resolvePersistablePackageSource({
		env: input.env,
		userId: input.userId,
		sourceId: input.savedPackage.sourceId,
	})
	// A visitor pinned to an older approved commit must not save its rebuild
	// as the newer commit's bundle.
	if (
		input.pinnedCommit &&
		input.pinnedCommit !== servingCommitForSource(persistableSource)
	) {
		return compiled
	}
	await persistPublishedBundleArtifact({
		env: input.env,
		userId: input.userId,
		source: persistableSource,
		kind: 'app',
		artifactName: null,
		entryPoint: rebuildAppEntry,
		mainModule: compiled.mainModule,
		modules: compiled.modules,
		dependencies: compiled.dependencies,
		dynamicDependencies: compiled.dynamicDependencies,
		credentialImports: compiled.credentialImports,
		packageContext: {
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			sourceId: input.savedPackage.sourceId,
		},
	})
	return compiled
}

function resolvePackageAppEntryFromSourceFiles(input: {
	sourceFiles: Record<string, string>
	savedPackage: { kodyId: string; manifestPath: string }
}) {
	const appEntry = getPackageAppEntryPath(
		resolvePackageAppManifest({
			sourceFiles: input.sourceFiles,
			savedPackage: input.savedPackage,
		}),
	)
	if (!appEntry) {
		throw new Error(
			`Saved package "${input.savedPackage.kodyId}" does not define kody.app.entry.`,
		)
	}
	return appEntry
}

async function resolvePackageAppSourceFiles(input: {
	sourceFiles?: Record<string, string>
	loadSourceFiles?: () => Promise<Record<string, string>>
}) {
	if (input.sourceFiles) {
		return input.sourceFiles
	}
	if (!input.loadSourceFiles) {
		throw new Error(
			'Saved package source files are required to rebuild the app.',
		)
	}
	return await input.loadSourceFiles()
}

/**
 * Buckets the app grant recorded for this commit lets the app read but not
 * write. Publish records that grant from the app entry graph's capability
 * set, so this is the scanner's answer: only proven `readOnlyPackageStorage()`
 * use drops `package:write`. No recorded grant means no read-only bucket. A
 * failed lookup throws so a read-only app never builds without its limits.
 */
async function loadPackageAppReadOnlyStorageIds(input: {
	env: Env
	orgId: string
	packageId: string
	publishedCommit: string | null
}): Promise<Array<string>> {
	if (
		!input.publishedCommit ||
		typeof input.env.APP_DB?.prepare !== 'function'
	) {
		return []
	}
	try {
		const grants = await loadPackageAppProfileGrantNeeds({
			db: input.env.APP_DB,
			orgId: input.orgId,
			packageId: input.packageId,
			commit: input.publishedCommit,
		})
		return readOnlyPackageStorageIdsOf(grants ?? [])
	} catch (error) {
		if (/no such table/i.test(String(error))) return []
		throw error
	}
}

function startPackageAppBuildReads(input: {
	env: Env
	userId: OwnerId
	savedPackage: { id: string; publishedCommit: string | null }
}) {
	const { env, savedPackage } = input
	const capabilityAllowance =
		typeof env.APP_DB?.prepare === 'function'
			? loadPackageAppCapabilityAllowance(env.APP_DB, {
					packageId: savedPackage.id,
					publishedCommit: savedPackage.publishedCommit,
				})
			: Promise.resolve([] as Array<string>)
	const readOnlyStorageIds = loadPackageAppReadOnlyStorageIds({
		env,
		orgId: input.userId,
		packageId: savedPackage.id,
		publishedCommit: savedPackage.publishedCommit,
	})
	capabilityAllowance.catch(() => {}) // Observed by the build if admitted.
	readOnlyStorageIds.catch(() => {}) // Observed by the build if admitted.
	return { capabilityAllowance, readOnlyStorageIds }
}

type PackageAppBuildRead = {
	cacheKey: string
	reads: ReturnType<typeof startPackageAppBuildReads>
	rawTemplate?: Promise<unknown>
}

/** Start request-independent package-app build reads before manifest work. */
export function prefetchPackageAppBuild(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	savedPackage: { id: string; kodyId: string; name: string; sourceId: string }
	publishedCommit: string
	runtime: {
		servingUsername: string
		hostedOrigin: string
		mount: PackageAppMount
	}
}): PackageAppBuildRead | undefined {
	let hosted: ReturnType<typeof hostedPackageAppPublicLocation>
	try {
		hosted = hostedPackageAppPublicLocation(input)
	} catch {
		return undefined
	}
	if (!hosted) return
	const cacheKey = createPackageAppWorkerCacheKey({
		...hosted,
		userId: input.userId,
		orgSlug: input.runtime.servingUsername,
		packageId: input.savedPackage.id,
		kodyId: input.savedPackage.kodyId,
		sourceId: input.savedPackage.sourceId,
		publishedCommit: input.publishedCommit,
		baseUrl: input.baseUrl,
	})
	if (!cacheKey || packageAppWorkerOptionsCache.get(cacheKey)) return
	const reads = startPackageAppBuildReads({
		...input,
		savedPackage: {
			...input.savedPackage,
			publishedCommit: input.publishedCommit,
		},
	})
	const rawTemplate = hasPublishedRuntimeArtifacts(input.env)
		? readRawPackageAppWorkerTemplate({
				env: input.env,
				sourceId: input.savedPackage.sourceId,
				publishedCommit: input.publishedCommit,
			})
		: undefined
	rawTemplate?.catch(() => {}) // Observed by the template reader if admitted.
	return { cacheKey, reads, ...(rawTemplate && { rawTemplate }) }
}

async function buildPackageAppWorkerOptionsUncached(
	input: {
		env: Env
		baseUrl: string
		userId: OwnerId
		savedPackage: {
			id: string
			kodyId: string
			name: string
			sourceId: string
			publishedCommit: string | null
			manifestPath: string
			sourceRoot: string
		}
		source?: EntitySourceRow
		manifest?: AuthoredPackageJson
		loadSourceFiles?: () => Promise<Record<string, string>>
		sourceFiles?: Record<string, string>
		pinnedCommit?: string | null
		runtime: {
			callerContext: ReturnType<typeof createMcpCallerContext>
			servingUsername?: string
			hostedOrigin?: string
			mount?: PackageAppMount
		}
		serverTiming?: Array<ServerTimingEntry>
		buildRead?: PackageAppBuildRead
		preview?: SealedPackageAppPreview
		anonymousPreviewShare?: boolean
	},
	/**
	 * The build cache key when this build is cached under a stable worker id;
	 * null for a one-off load.
	 */
	bindingCacheKey: string | null,
): Promise<PackageAppWorkerTemplate> {
	const publicContext = await buildPackageAppPublicContext(input)
	const manifest = resolvePackageAppManifest({
		manifest: input.preview?.manifest ?? input.manifest,
		source: input.source,
		sourceFiles: input.sourceFiles,
		savedPackage: input.savedPackage,
	})
	const prefetch =
		input.buildRead?.cacheKey === bindingCacheKey ? input.buildRead : undefined
	const reads = input.preview
		? {
				capabilityAllowance: Promise.resolve([]),
				readOnlyStorageIds: Promise.resolve([]),
			}
		: (prefetch?.reads ?? startPackageAppBuildReads(input))
	const capabilityAllowancePending = reads.capabilityAllowance.catch(
		(error: unknown) => {
			if (!/no such table/i.test(String(error))) {
				console.warn('package-app-capability-allowance-load-failed', error)
			}
			return [] as Array<string>
		},
	)
	const readOnlyStorageIdsPending = reads.readOnlyStorageIds
	const rootLocation =
		input.runtime.hostedOrigin && !input.preview
			? resolvePackageAppRunLocation({
					env: input.env,
					baseUrl: input.baseUrl,
					savedPackage: { name: input.savedPackage.name, hasApp: true },
				})
			: Promise.resolve({
					hostedUrl: publicContext.hostedUrl,
					appBasePath: publicContext.appBasePath,
				})
	rootLocation.catch(() => {}) // Awaited after hydration to preserve error order.
	const published = input.preview
		? null
		: await pushServerTiming(input.serverTiming, 'appTemplate', () =>
				tracePackageAppPhase('kody.app.published_template', () =>
					readPublishedPackageAppWorkerTemplate({
						env: input.env,
						userId: input.userId,
						manifest,
						savedPackage: input.savedPackage,
						...(prefetch?.rawTemplate && { rawApp: prefetch.rawTemplate }),
					}),
				),
			)
	const [bundled, clientArtifact, capabilityAllowance] = await Promise.all([
		input.preview?.bundle ??
			published?.bundled ??
			tracePackageAppPhase('kody.app.bundle_artifacts', () =>
				resolvePackageAppBundledArtifact({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					source: input.source,
					manifest,
					savedPackage: input.savedPackage,
					loadSourceFiles: input.loadSourceFiles,
					sourceFiles: input.sourceFiles,
					pinnedCommit: input.pinnedCommit,
				}),
			),
		input.preview
			? input.preview.client
			: published && published.client !== undefined
				? published.client
				: resolvePackageAppClientArtifact({
						env: input.env,
						userId: input.userId,
						manifest,
						savedPackage: input.savedPackage,
						loadSourceFiles: input.loadSourceFiles,
						sourceFiles: input.sourceFiles,
					}),
		capabilityAllowancePending,
	])
	// Platform-served static surface. The client module URL carries the
	// content hash, so pages read it from packageContext instead of
	// hardcoding a file name that changes on every publish.
	const assetContext = {
		assetBasePath: buildPackageAppAssetBasePath(publicContext.appBasePath),
		clientModuleUrl: clientArtifact
			? buildPackageAppClientModuleUrl({
					hostedUrl: publicContext.hostedUrl,
					mainModule: clientArtifact.mainModule,
				})
			: null,
	}
	const mainModule = 'package-app-entry.js'
	const {
		modules: hydratedModules,
		dynamicDependencyPackageIds,
		dynamicDependencyPackageNames,
		reportedCallerModules,
	} = input.preview?.bundle.hydrated ??
	(await hydrateKodyRuntimeModules({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		modules: bundled.modules,
	}))
	const packageStorageGrantIds = [
		...collectPackageStorageGrantIds({
			packageContext: {
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				sourceId: input.savedPackage.sourceId,
			},
			dependencies: bundled.dependencies,
			dynamicDependencyPackageIds,
		}),
	]
	const packageApps = input.preview
		? { [input.savedPackage.id]: await rootLocation }
		: await resolvePackageAppRunLocations({
				env: input.env,
				baseUrl: input.baseUrl,
				packageIds: packageStorageGrantIds,
				root: { packageId: input.savedPackage.id, location: rootLocation },
			})
	// Per-build capability for the trusted per-package bindings (GHSA-5fv3).
	// Embedded only in the wrapper's module scope and the bridge props. A
	// cached build derives it from its cache key so a rebuild after cache
	// expiry produces the same module text and worker id; a one-off build
	// gets a random one.
	const packageBindingToken = bindingCacheKey
		? await packageAppBindingTokenFor({
				secretStoreKey: input.env.SECRET_STORE_KEY,
				cacheKey: bindingCacheKey,
			})
		: createRandomPackageBindingToken()
	let billingWorkerId: string | null = null
	if (!input.preview && bindingCacheKey && input.savedPackage.publishedCommit) {
		const { [mainModule]: _mainModule, ...userModules } =
			stripKodyRuntimeModules(hydratedModules)
		billingWorkerId = await createPackageAppBillingId({
			userId: input.userId,
			storageContext: {
				sessionId: null,
				appId: packageAppRuntimeId(input),
				packageId: input.savedPackage.id,
				storageId: null,
			},
			packageId: packageAppRuntimeId(input),
			publishedCommit: input.savedPackage.publishedCommit,
			userModules,
		})
	}
	const modules = {
		...(await withPackageAppWaitUntilModule(hydratedModules, mainModule)),
		[mainModule]: createPackageAppWorkerSource({
			preview: Boolean(input.preview),
			prodPreview: input.preview?.target === 'prod',
			previewDispatch: input.preview?.dispatch,
			mainModule: bundled.mainModule,
			packageBindingIds: packageStorageGrantIds,
			packageBindingToken,
			rewriteNullPackagesInvoke:
				await modulesContainUnboundPackagesInvokeAccess(hydratedModules),
			preloadMcpServerNames: modulesReferenceKodyMcp(bundled.modules),
			identityOnlyOrgSlug: identityOnlyOrgSlugOf(input),
			packageAppApexHostnames: listPackageAppOrigins({
				env: input.env,
			}).map((origin) => origin.hostname),
			packageAppCookiePrefix: publicContext.cookiePrefix,
			clockOffsetMs: kodyDevClockOffsetMs(input.env),
			exposeDevErrors: isKodyDevStack(input.env),
		}),
	}
	// The cached template is identity-free: no visitor, request context, or
	// credential binding. Those are minted per request and ride the visit
	// ticket so a shared isolate cannot reuse the first request's authority.
	const packageSecretRefKey = createPackageSecretRefKey()
	const visitAudience: PackageAppVisitAudience = {
		host: visitHostOf(publicContext.hostedUrl, input.baseUrl),
		packageId: packageAppVisitRuntimeId(input),
		kodyId: input.savedPackage.kodyId,
		sourceId: input.savedPackage.sourceId,
		publishedCommit: input.savedPackage.publishedCommit,
	}
	const { orgSlug: visitorGrantOrgSlug } = packageAppVisitorOf(
		input.runtime.callerContext,
		input.runtime.servingUsername,
	)
	const visitorGrantScope = visitorGrantOrgSlug
		? { orgSlug: visitorGrantOrgSlug, kodyId: input.savedPackage.kodyId }
		: null
	const gatewayProps: FetchGatewayProps = {
		baseUrl: input.baseUrl,
		userId: input.userId,
		email: null,
		request: null,
		reportedCallerModules: {
			...bundled.reportedCallerModules,
			...reportedCallerModules,
		},
		storageContext: {
			sessionId: null,
			appId: input.savedPackage.id,
			packageId: input.savedPackage.id,
			storageId: null,
		},
		grantedSecretAuthorityPackageIds: packageStorageGrantIds,
		packageSecretRefKey,
		visitAudience,
		packageAppAuthority: {
			scope: {
				orgId: input.userId,
				packageId: input.savedPackage.id,
				...(input.preview?.target === 'prod' && {
					preview: {
						id: input.preview.id,
						artifactDigest: input.preview.artifactDigest,
						target: input.preview.target,
					},
				}),
			},
			grantScope: input.preview ? null : visitorGrantScope,
		},
	}
	// Fail the build (host-setup) when this script cannot mint the bridge,
	// instead of failing later inside the loader callback.
	requireLocalPackageAppRuntimeBridge()
	return {
		options: {
			...createDynamicWorkerCompatibilityOptions(),
			mainModule,
			modules,
			env: {
				__kodyPackageContext: {
					packageId: input.savedPackage.id,
					kodyId: input.savedPackage.kodyId,
					sourceId: input.savedPackage.sourceId,
					publishedCommit: input.savedPackage.publishedCommit,
					...publicContext,
					...assetContext,
				},
				__kodyPackageApps: packageApps,
			},
		},
		bridgeProps: {
			baseUrl: input.baseUrl,
			anonymousPreviewShare: input.anonymousPreviewShare,
			...(input.preview && {
				preview: {
					id: input.preview.id,
					artifactDigest: input.preview.artifactDigest,
					target: input.preview.target,
					storageGeneration: input.preview.storageGeneration,
				},
				previewMocks: input.preview.mocks,
				previewMockIntegrationApiBaseUrls:
					input.preview.mockIntegrationApiBaseUrls,
				previewCredentialNeeds: input.preview.credentialNeeds,
			}),
			userId: input.userId,
			orgSlug: packageAppVisitorOf(
				input.runtime.callerContext,
				input.runtime.servingUsername,
			).orgSlug,
			visitor: null,
			email: '',
			displayName: `package:${input.savedPackage.id}`,
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			sourceId: input.savedPackage.sourceId,
			publishedCommit: input.savedPackage.publishedCommit,
			packageStorageGrantIds,
			readOnlyPackageStorageIds: (await readOnlyStorageIdsPending).filter(
				(id) => packageStorageGrantIds.includes(id),
			),
			credentialClientBinding: '',
			packageSecretRefKey,
			packageBindingToken,
			gatewayProps,
			visitTicket: null,
			visitAudience,
			declaredCapabilities: effectivePackageAppCapabilities({
				manifest,
				dependencies: bundled.dependencies,
			}),
			...(capabilityAllowance.length ? { capabilityAllowance } : {}),
			appPackage: { name: manifest.name, version: manifest.version ?? null },
			dependencyPackageNames: collectDependencyPackageNames({
				dependencies: bundled.dependencies,
				dynamicDependencyPackageNames,
			}),
			visitorNeeds: { ...manifest.kody.app?.visitorNeeds },
		},
		gatewayProps,
		billingWorkerId,
	}
}

/** Route literal cloudflare:workers imports through the visit-aware waitUntil shim. */
async function withPackageAppWaitUntilModule(
	modules: WorkerLoaderModules,
	mainModule: string,
): Promise<WorkerLoaderModules> {
	let shimPath = '.__kody_virtual__/package-app-workers.js'
	while (Object.hasOwn(modules, shimPath)) shimPath = `_${shimPath}`
	const out = { ...modules }
	let usesShim = false
	await Promise.all(
		Object.entries(modules).map(async ([path, module]) => {
			const source = typeof module === 'string' ? module : module.js
			if (!source?.includes('cloudflare:workers')) return
			const imports = (await collectLiteralImportNodes(source))
				.filter(({ specifier }) => specifier === 'cloudflare:workers')
				.sort((a, b) => b.start - a.start)
			if (imports.length === 0) return
			const specifier = JSON.stringify(
				path.includes('/')
					? createRelativeImportSpecifier(path, shimPath)
					: `./${shimPath}`,
			)
			let rewritten = source
			for (const { start, end } of imports) {
				rewritten = rewritten.slice(0, start) + specifier + rewritten.slice(end)
			}
			out[path] =
				typeof module === 'string' ? rewritten : { ...module, js: rewritten }
			usesShim = true
		}),
	)
	if (usesShim) {
		const entry = JSON.stringify(
			createRelativeImportSpecifier(shimPath, mainModule),
		)
		out[shimPath] =
			`export * from 'cloudflare:workers'; export { __kodyPackageAppWaitUntil as waitUntil } from ${entry};`
	}
	return out
}

/**
 * The publish-time template (see `readPackageAppWorkerTemplate`) for the
 * served commit. Null when publish stored none (packages published before
 * templates), a read fails, or the stored bundle predates lexical package
 * `fetch`; the caller then resolves bundle and client the old way.
 */
async function readPublishedPackageAppWorkerTemplate(input: {
	env: Env
	userId: OwnerId
	manifest: AuthoredPackageJson
	savedPackage: { sourceId: string; publishedCommit: string | null }
	rawApp?: Promise<unknown>
}): Promise<{
	bundled: ReturnType<typeof servePublishedAppArtifact> | null
	client: { mainModule: string } | null | undefined
} | null> {
	const publishedCommit = input.savedPackage.publishedCommit
	const appEntry = getPackageAppEntryPath(input.manifest)
	if (!publishedCommit || !appEntry) return null
	if (!hasPublishedRuntimeArtifacts(input.env)) return null
	try {
		const parts = await loadPublishedPackageAppWorkerTemplate({
			env: input.env,
			userId: input.userId,
			sourceId: input.savedPackage.sourceId,
			publishedCommit,
			appEntry,
			clientEntry: getPackageAppClientEntryPath(input.manifest),
			...(input.rawApp && { rawApp: input.rawApp }),
		})
		const app =
			parts.app && !(await isUnrepairablePreBindingArtifact(parts.app))
				? servePublishedAppArtifact(parts.app)
				: null
		return { bundled: app, client: parts.client }
	} catch (error) {
		console.warn('package-app-template-read-failed', {
			sourceId: input.savedPackage.sourceId,
			error: error instanceof Error ? error.message : String(error),
		})
		return null
	}
}

function servePublishedAppArtifact(artifact: PublishedBundleArtifact) {
	return {
		mainModule: artifact.mainModule,
		modules: artifact.modules,
		reportedCallerModules: reportedCallerModulesForArtifact(artifact),
		dependencies: artifact.dependencies,
		dynamicDependencies: artifact.dynamicDependencies,
	}
}

function collectDependencyPackageNames(input: {
	dependencies: Array<{
		packageId?: string
		packageName?: string
		kodyId: string
	}>
	dynamicDependencyPackageNames: Record<string, string> | undefined
}) {
	const names: Record<string, string> = {
		...input.dynamicDependencyPackageNames,
	}
	for (const dependency of input.dependencies) {
		if (!dependency.packageId) continue
		names[dependency.packageId] =
			dependency.packageName?.trim() ||
			names[dependency.packageId] ||
			dependency.kodyId
	}
	return names
}

function visitHostOf(hostedUrl: string, baseUrl: string) {
	try {
		return new URL(hostedUrl).origin
	} catch {
		try {
			return new URL(baseUrl).origin
		} catch {
			return baseUrl
		}
	}
}

export async function buildPackageAppWorker(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	savedPackage: {
		id: string
		kodyId: string
		name: string
		sourceId: string
		publishedCommit: string | null
		manifestPath: string
		sourceRoot: string
	}
	source?: EntitySourceRow
	manifest?: AuthoredPackageJson
	loadSourceFiles?: () => Promise<Record<string, string>>
	sourceFiles?: Record<string, string>
	pinnedCommit?: string | null
	usageRead?: PackageAppUsageRead
	buildRead?: PackageAppBuildRead
	preview?: SealedPackageAppPreview
	anonymousPreviewShare?: boolean
	runtime: {
		callerContext: ReturnType<typeof createMcpCallerContext>
		servingUsername?: string
		hostedOrigin?: string
		mount?: PackageAppMount
		/**
		 * An outside-org visitor whose live grant covers this app's executor
		 * needs. Gets an executor-only visit ticket; see
		 * `createPackageAppRequestVisit`.
		 */
		executorVisit?: {
			visitor: RuntimePackageAppVisitor
			grantId: string
			scopes: ReadonlyArray<string>
		} | null
		openedCredentialClientCount?: number
		needsAnonymousCredentialVisit?: boolean
		deferAnonymousTicket?: boolean
	}
	/** LOADER mint surface. HTTP serve is `app_fetch`; realtime passes `app_realtime`. */
	surface?: 'app_fetch' | 'app_realtime'
	requestId?: string | null
	/**
	 * Offload the unique-worker-day claim from the HTTP/realtime critical
	 * path. Defaults to the invocation `waitUntil` from `cloudflare:workers`.
	 */
	waitUntil?: (promise: Promise<unknown>) => void
	/**
	 * Optional Server-Timing bag from `servePackageAppRequest`. Records
	 * `usageGate` and `appLoader` (options cache + `APP_LOADER.get` / `load`).
	 */
	serverTiming?: Array<ServerTimingEntry>
}) {
	// Apps run package code and read package storage without a daily counter,
	// so they take the include → credits → stop gate. The breaker runs it after
	// the response and refuses only once a denial has opened it.
	const request = input.runtime.callerContext.request
	// A visit from another org to an internal app is gated on the visiting
	// org's usage, since that org pays for its metered work (ADR 0095).
	const billing = request?.billing ?? null
	const billedOrgId = billedOrgIdOf(request, input.userId)
	if (input.preview) {
		await requirePackageAppPreview({ ...input, preview: input.preview })
	} else
		await pushServerTiming(input.serverTiming, 'usageGate', async () => {
			await gatePackageAppUsage({
				env: input.env,
				ownerId: billedOrgId,
				actorId: request?.actor?.userId ?? null,
				...(input.usageRead && { prefetched: input.usageRead }),
				waitUntil: input.waitUntil ?? scheduleWorkerWaitUntil,
				check: () =>
					assertWithinComputeInclude({
						db: input.env.APP_DB,
						env: input.env,
						userId: billedOrgId,
						orgBudget: request
							? {
									orgId: billing ? billedOrgId : request.org.id,
									orgSlug: billing ? null : request.org.slug,
									actorUserId: request.actor?.userId ?? null,
									actorUsername: request.actor?.username ?? null,
								}
							: undefined,
					}),
			})
		})
	return await pushServerTiming(input.serverTiming, 'appLoader', async () => {
		const publicContext = await pushServerTiming(
			input.serverTiming,
			'appLoaderContext',
			() => buildPackageAppPublicContext(input),
		)
		const { orgSlug, visitor } = packageAppVisitorOf(
			input.runtime.callerContext,
			input.runtime.servingUsername,
		)
		const visitorGrant =
			!input.preview && visitor && orgSlug
				? await pushServerTiming(input.serverTiming, 'visitorGrant', () =>
						findLivePackageAppOauthGrant({
							db: input.env.APP_DB,
							personId: visitor.userId,
							orgUsername: orgSlug.toLowerCase(),
							kodyId: input.savedPackage.kodyId,
						}).catch((error: unknown) => {
							console.warn('package-app-visitor-grant-lookup-failed', error)
							return null
						}),
					)
				: null
		const waitUntil = input.waitUntil ?? scheduleWorkerWaitUntil
		if (visitorGrant) {
			waitUntil(
				notePackageAppOauthGrantUse({
					db: input.env.APP_DB,
					grant: visitorGrant,
				}).catch((error: unknown) => {
					console.warn('package-app-grant-last-used-failed', error)
				}),
			)
		}
		const visitPending = pushServerTiming(
			input.serverTiming,
			'appLoaderVisit',
			() =>
				createPackageAppRequestVisit({
					env: input.env,
					visitor: input.preview && !input.preview.target ? null : visitor,
					owner: {
						userId: input.userId,
						orgSlug:
							input.preview?.target === 'prod'
								? identityOnlyOrgSlugOf(input)
								: orgSlug,
						email: input.runtime.callerContext.user?.email ?? '',
						displayName:
							input.runtime.callerContext.user?.displayName ??
							`package:${input.savedPackage.id}`,
					},
					audience: {
						host: visitHostOf(publicContext.hostedUrl, input.baseUrl),
						packageId: packageAppVisitRuntimeId(input),
						kodyId: input.savedPackage.kodyId,
						sourceId: input.savedPackage.sourceId,
						publishedCommit: input.savedPackage.publishedCommit,
					},
					request:
						input.preview && !input.preview.target
							? null
							: (input.runtime.callerContext.request ?? null),
					grantId:
						visitorGrant?.id ?? input.runtime.executorVisit?.grantId ?? null,
					scopes: visitorGrant?.scopes ??
						input.runtime.executorVisit?.scopes ?? ['profile'],
					executorVisitor: input.preview
						? null
						: (input.runtime.executorVisit?.visitor ?? null),
					requireAnonymousTicket:
						Boolean(input.preview) ||
						input.runtime.needsAnonymousCredentialVisit === true ||
						(input.runtime.openedCredentialClientCount ?? 0) > 0,
					deferAnonymousTicket:
						!input.preview && input.runtime.deferAnonymousTicket,
				}),
		)
		const buildWithVisit = async <Build>(build: Promise<Build>) => {
			try {
				return await Promise.all([build, visitPending])
			} catch (error) {
				waitUntil(
					visitPending.then(
						(visit) => endPackageAppVisit(input.env.APP_DB, visit.nonce, visit),
						// A failed mint has no nonce to clean up; Promise.all reports it.
						() => {},
					),
				)
				throw error
			}
		}
		const cacheKey = createPackageAppWorkerCacheKey({
			userId: input.userId,
			orgSlug: input.preview
				? identityOnlyOrgSlugOf(input)
				: (input.runtime.servingUsername ?? null),
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			sourceId: input.savedPackage.sourceId,
			publishedCommit: input.savedPackage.publishedCommit,
			baseUrl: input.baseUrl,
			preview: input.preview,
			anonymousPreviewShare: input.anonymousPreviewShare,
			...publicContext,
		})
		const surface = input.surface ?? 'app_fetch'
		if (!cacheKey) {
			const [template, requestVisit] = await buildWithVisit(
				buildPackageAppWorkerOptionsUncached(input, null),
			)
			return {
				stub: input.env.APP_LOADER.load(
					materializePackageAppWorkerOptions(template, requestVisit),
				),
				entrypointName: packageAppEntrypointName,
				visit: requestVisit,
			}
		}
		let builtHere = false
		const [build, requestVisit] = await buildWithVisit(
			pushServerTiming(input.serverTiming, 'appLoaderTemplate', () =>
				packageAppWorkerOptionsCache.getOrCreate({
					cacheKey,
					create: async () => {
						builtHere = true
						const template = await buildPackageAppWorkerOptionsUncached(
							input,
							cacheKey,
						)
						const workerId = await createPackageAppWorkerId({
							cacheKey,
							workerOptions: template.options,
							packageBindingToken: template.bridgeProps.packageBindingToken,
						})
						return {
							workerId,
							template,
						}
					},
				}),
			),
		)
		await pushServerTiming(input.serverTiming, 'appLoaderWasmPolicy', () =>
			assertWorkerModulesWasmAllowed(input.env, build.template.options.modules),
		)
		// Acquire the request-bound stub before claiming the day. A failed
		// `APP_LOADER.get()` must not persist a (day, workerId) that a retry
		// would then skip without a `dynamic_worker_day` event. The loopback
		// bindings are minted in this request: the loader may (re)load the
		// isolate from any request that reuses the cached build.
		// The wrapper reports isolate warmth once fetch runs.
		input.serverTiming?.push({
			name: 'appBuild',
			durationMs: 0,
			desc: builtHere ? 'built' : 'cached',
		})
		// Sampled CPU for Activity rides a tail on the isolate. Gated like the
		// execute tail: local workerd reports zero CPU. The tail changes the
		// WorkerCode, so it gets its own loader id; billing keeps build.workerId.
		const usageTailProps = input.preview
			? null
			: packageAppUsageTailProps({
					userId: input.userId,
					workerId: build.workerId,
					savedPackage: input.savedPackage,
				})
		const warmLoaderId =
			build.workerId && usageTailProps
				? `${build.workerId}${packageAppUsageTailLoaderIdSuffix}`
				: build.workerId
		// `kody dev --cold`: a new loader id per request forces a fresh isolate.
		const loaderId =
			warmLoaderId && kodyDevColdIsolates(input.env)
				? `${warmLoaderId}-cold-${crypto.randomUUID()}`
				: warmLoaderId
		if (!input.preview)
			prewarmPackageAppRunsAs({
				env: input.env,
				scope: {
					orgId: input.userId,
					packageId: input.savedPackage.id,
				},
			})
		const loaderCallback: { start?: number; end?: number } = {}
		const loadOptions = () =>
			tracePackageAppRequestPhase(
				'kody.app.loader.callback',
				input.requestId,
				(span) => {
					const timings = input.serverTiming
					if (timings) loaderCallback.start = Date.now()
					try {
						const tails = usageTailProps
							? [createPackageAppUsageTail(usageTailProps)]
							: null
						const startedAt = timings ? Date.now() : 0
						try {
							const options = materializePackageAppWorkerOptions(
								build.template,
								requestVisit,
								tails,
							)
							if (span?.isTraced) {
								span.setAttribute('kody.app.loader.bridge', true)
								span.setAttribute(
									'kody.app.loader.global_outbound',
									options.globalOutbound != null,
								)
								span.setAttribute('kody.app.loader.tail', tails != null)
								span.setAttribute(
									'kody.app.loader.module_count',
									Object.keys(options.modules ?? {}).length,
								)
								span.setAttribute(
									'kody.app.loader.compatibility_flags',
									options.compatibilityFlags ?? [],
								)
							}
							return options
						} finally {
							if (timings)
								recordServerTimingPhase(timings, {
									name: 'appLoaderBindingFactory',
									startedAt,
									endedAt: Date.now(),
								})
						}
					} finally {
						if (timings && loaderCallback.start !== undefined) {
							loaderCallback.end = Date.now()
							recordServerTimingPhase(timings, {
								name: 'appLoaderCallback',
								startedAt: loaderCallback.start,
								endedAt: loaderCallback.end,
							})
						}
					}
				},
			)
		const stub = loaderId
			? tracePackageAppRequestPhase(
					'kody.app.loader.get',
					input.requestId,
					() => input.env.APP_LOADER.get(loaderId, loadOptions),
				)
			: loadPackageAppWithoutWorkerId({
					env: input.env,
					packageId: input.savedPackage.id,
					workerOptions: materializePackageAppWorkerOptions(
						build.template,
						requestVisit,
					),
				})
		const billedWorkerId = build.template.billingWorkerId ?? build.workerId
		if (!input.preview && billedWorkerId) {
			schedulePackageAppUniqueWorkerDay({
				env: input.env,
				userId: input.userId,
				workerId: billedWorkerId,
				surface,
				packageId: input.savedPackage.id,
				packageAppVisitorUserId:
					visitor?.userId ?? input.runtime.callerContext.user?.userId ?? '',
				packageAppVisitorProfileId: visitor?.profile?.id,
				connectionKey: usageConnectionKey(input.runtime.callerContext.request),
				waitUntil: input.waitUntil,
			})
		}
		return {
			// Stubs are request-bound, so acquire a fresh one per request. The
			// stable worker id (owner + package + commit + mount) lets the
			// loader reuse a warm isolate. Visitor authority rides the ticket.
			stub,
			entrypointName: packageAppEntrypointName,
			visit: requestVisit,
			loaderCallback,
		}
	})
}

function packageAppUsageTailProps(input: {
	userId: OwnerId
	workerId: string | null
	savedPackage: { id: string; name?: string | null }
}): DynamicWorkerUsageTailProps | null {
	// Telemetry only writes the owner's RunLog; it never depends on metering.
	if (!input.workerId) return null
	if (!workerExports || !('DynamicWorkerUsageTail' in workerExports)) {
		return null
	}
	return {
		userId: input.userId,
		workerId: input.workerId,
		packageApp: {
			packageId: input.savedPackage.id,
			packageName: input.savedPackage.name ?? null,
		},
	}
}

function createPackageAppUsageTail(props: DynamicWorkerUsageTailProps) {
	return (
		workerExports as unknown as {
			DynamicWorkerUsageTail: (options: {
				props: DynamicWorkerUsageTailProps
			}) => Fetcher
		}
	).DynamicWorkerUsageTail({ props })
}

function schedulePackageAppUniqueWorkerDay(input: {
	env: Env
	userId: OwnerId
	workerId: string
	surface: 'app_fetch' | 'app_realtime'
	packageId: string
	packageAppVisitorUserId: string
	packageAppVisitorProfileId?: string
	connectionKey: string
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const tracked = recordUniqueDynamicWorkerDay({
		env: input.env,
		userId: input.userId,
		workerId: input.workerId,
		surface: input.surface,
		packageId: input.packageId,
		packageAppVisitorUserId: input.packageAppVisitorUserId,
		packageAppVisitorProfileId: input.packageAppVisitorProfileId,
		connectionKey: input.connectionKey,
	}).catch((error: unknown) => {
		console.warn('package-app-dynamic-worker-day-record-failed', error)
	})
	const sink = input.waitUntil ?? scheduleWorkerWaitUntil
	sink(tracked)
}

/**
 * A package app acts as its visitor, bound to the org that owns the app, with
 * the visitor's live role there. An anonymous visitor (internet-visible app)
 * has no user, so the context carries no request and every bridge call that
 * needs an actor fails closed.
 */
export async function createPackageAppCallerContext(input: {
	baseUrl: string
	owner: {
		userId: OwnerId
		/** The owning org's package scope, which is its slug. */
		username: string
		email: string
		displayName?: string
	}
	visitor: RuntimePackageAppVisitor | null
	packageId: string
	/** Set for a visit from another org to an internal app (ADR 0095). */
	billing?: RequestBilling | null
}) {
	const { visitor } = input
	const callerContext = createMcpCallerContext({
		baseUrl: input.baseUrl,
		executionOrigin: 'background',
		user: visitor
			? {
					userId: visitor.userId,
					email: input.owner.email,
					username: visitor.username,
					displayName: input.owner.displayName ?? `package:${input.packageId}`,
				}
			: null,
		orgBinding: visitor
			? {
					org: { id: input.owner.userId, slug: input.owner.username },
					role: visitor.role,
				}
			: undefined,
		// An agent's visit stays narrowed to its token scopes and profile chain
		// for everything the app does as the visitor.
		...(visitor?.credential?.profileId
			? {
					profileId: visitor.credential.profileId,
					profileChain: visitor.credential.profileChain ?? null,
					profileOrgId: visitor.credential.profileOrgId ?? null,
				}
			: {}),
		...(visitor?.credential?.scopes
			? { scopes: visitor.credential.scopes }
			: {}),
		storageContext: {
			sessionId: null,
			appId: input.packageId,
			packageId: input.packageId,
			storageId: null,
		},
		source: { kind: 'package-app' },
	})
	return withRequestBilling(callerContext, input.billing)
}
