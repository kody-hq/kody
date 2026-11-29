// effect-edge: PackageAppRuntimeBridge is a WorkerEntrypoint whose RPC methods and Promise callbacks must return Promises
import * as Cause from 'effect/Cause'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	OutboundCallError,
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import { assertWorkerModulesWasmAllowed } from './package-wasm-modules.ts'
import type { WorkerLoaderModule } from '#worker/worker-loader-types.ts'
import {
	sha256Hex,
	workerLoaderModuleBytes,
} from '#worker/publish-offload/module-hashes.ts'
import {
	createIntrinsicChangeDetectorSource,
	normalizeChangedIntrinsicNames,
} from '#worker/package-runtime/intrinsic-change-detector-source.ts'
import {
	servingCommitForSource,
	toServingSourceView,
	toUnheldSourceView,
} from '#worker/repo/serving-commit.ts'
import {
	kodyDevClockOffsetMs,
	kodyDevClockShimSource,
	kodyDevColdIsolates,
	kodyDevStorageLatencyMs,
	withKodyDevStorageLatency,
} from '#worker/package-runtime/kody-dev-simulation.ts'
import {
	isUnrepairablePreBindingArtifact,
	publishedArtifactNeedsPackageBindingRebuild,
} from './pre-binding-artifact-repair.ts'
import { effectivePackageAppCapabilities } from './package-app-effective-capabilities.ts'
import {
	hasPublishedRuntimeArtifacts,
	type PublishedBundleArtifact,
	readPackageAppWorkerTemplate,
} from './published-runtime-artifacts.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	billedOrgIdOf,
	type RequestBilling,
} from '@kody-internal/shared/request-context.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import { withRequestBilling } from './package-app-billing.ts'
import {
	WorkerEntrypoint,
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
	packageAppRequestIdHeader,
	packageAppRuntimeErrorHeader,
	packageAppRuntimeRunIdHeader,
} from '#worker/package-runtime/package-app-diagnostics.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { requestLineage } from '#worker/request-context/request-context.ts'
import {
	getPackageAppClientEntryPath,
	getPackageAppEntryPath,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import type {
	AuthoredPackageJson,
	PackageAppVisitorNeed,
} from '#worker/package-registry/types.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { collectPackageStorageGrantIds } from '#mcp/run-kody-registry.ts'
import { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import { createHostIntegrationAuthority } from '#mcp/capabilities/integrations/host-integration-authority.ts'
import { readIntegrationRuntimeConfig } from '#mcp/capabilities/integrations/integration-runtime-config.ts'
import { listVisibleEnabledMcpServerRefsCached } from '#worker/mcp-client/settings-service.ts'
import {
	createAuthenticatedFetch,
	INTEGRATION_RUNTIME_CONFIG_TOOL_NAME,
} from '#mcp/execute-modules/kody-runtime-utils.ts'
import {
	buildKodyAppBundle,
	createPublishedPackageAppBundleCacheKey,
	hydrateKodyRuntimeModules,
} from './module-graph.ts'
import { runtimeModulePath } from './module-graph-paths.ts'
import { assertPublishedSourceCanRebuildWithoutInstallingDeps } from './published-source-dependencies.ts'
import {
	isPublishedBundleArtifactCurrentForCommit,
	loadPublishedBundleArtifactByIdentity,
	persistPublishedBundleArtifact,
} from './published-bundle-artifacts.ts'
import { createPublishedPackagePromiseCache } from '#worker/package-registry/published-package-cache.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import type { FetchGatewayProps } from '#mcp/fetch-gateway.ts'
import { buildPackageStorageId } from '#worker/storage-ids.ts'
import {
	createPackageStorageAccessDeniedMessage,
	createPackageStorageOwnerOnlyMessage,
	createStorageBytesEntitlementRunCache,
	writeStorageWithinEntitlement,
	storageSqlNeedsWriteEntitlement,
	storageRunnerRpc,
} from '#worker/storage-runner.ts'
import {
	assertWithinComputeInclude,
	estimateEntitlementStorageEntryByteDelta,
	estimateEntitlementStorageSqlWriteBytes,
} from '#worker/entitlements/service.ts'
import {
	pushServerTiming,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import { createDynamicWorkerCompatibilityOptions } from '#worker/dynamic-worker-compatibility.ts'
import { packageRealtimeSessionRpc } from './realtime-session.ts'
import { gatePackageAppUsage } from './package-app-usage-breaker.ts'
import {
	createDynamicCallableWorkflow,
	type PackageWorkflowCreateInput,
} from './package-workflows.ts'
import { isPackageSecretAccessUnavailableError } from '#mcp/secrets/package-access.ts'
import {
	createPackageSecretRefKey,
	issuePackageSecretRef,
} from '#mcp/secrets/package-secret-ref.ts'
import { buildSecretPlaceholder } from '#mcp/secrets/placeholders.ts'
import {
	attestedPackageStamp,
	attestedPackageStampFromCaller,
} from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import { newRunCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import {
	CredentialClientError,
	loadRunCredentialNeedEntries,
} from '#worker/credentials/credential-client.ts'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import {
	createCredentialClientRuntimeSource,
	credentialClientToolNames,
} from '#worker/mcp/execute-modules/credential-client-source.ts'
import {
	createCredentialClientKodyTools,
	resolveCallerCredentialPackageId,
} from '#worker/mcp/credential-client-tools.ts'
import type { AdditionalKodyTools } from '#worker/mcp/runtime-helper-manifest.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import {
	runAsSandboxCall,
	runWithCurrentSecretAuthority,
	runWithSecretAuthorityScope,
	secretAuthorityHeaderName,
	takeSecretAuthorityFromCapabilityArgs,
} from '#mcp/secrets/secret-authority.ts'
import {
	createExecutionSecretRedactor,
	type ExecutionSecretRedactor,
} from '#mcp/secrets/execution-secret-redactor.ts'
import { gatewayRunLogWarningHeaderNames } from '#mcp/secrets/path-segment-encoding-warning.ts'
import { beginRunRecord, finishRunRecord } from '#worker/run-records/service.ts'
import type {
	RunRecordHandle,
	RunRecordLogInput,
	RunTerminalStatus,
} from '#worker/run-records/types.ts'
import {
	buildPackageAppPath,
	buildPackageAppSubdomainPath,
	type PackageAppMount,
} from '@kody-internal/shared/public-urls.ts'
import { listPackageAppOrigins } from '#worker/app-base-url.ts'
import { createPackageAppSetCookieScrubHostSource } from '#worker/package-runtime/package-app-set-cookie.ts'
import { packageAppCookiePrefix } from '#worker/package-runtime/package-app-cookie-prefix.ts'
import { checkPackageAppRateLimit } from '#worker/package-runtime/package-app-rate-limit.ts'
import { packageAppSpendGet } from '#worker/package-runtime/package-app-spend.ts'
import {
	resolveCanonicalPackageAppLocation,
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
	packageAppAnonymousVisitTicketPrefix,
	packageAppVisitTicketHeaderName,
	type PackageAppRequestVisit,
	type PackageAppVisitAudience,
	type PackageAppVerifiedVisit,
	verifyPackageAppVisitTicket,
	withPackageAppVisitTicket,
} from './package-app-visit-ticket.ts'
import {
	createPackageAppCredentialAuthority,
	createPackageAppVisitorCredentialRequest,
	loadPackageAppRunsAs,
	packageAppIdentityCapabilityName,
	packageAppVisitorConsents,
	packageAppVisitorNeedCallName,
	PackageAppRunsAsUnavailableError,
	PackageAppVisitorConsentError,
	type PackageAppAuthorityScope,
	type PackageAppRunsAs,
	type PackageAppRunsAsSource,
	type PackageAppVisitorGrantScope,
} from './package-app-authority.ts'
import {
	PackageAppCapabilityNotDeclaredError,
	PackageAppCapabilityUnavailableError,
	type PackageAppAuthorityRejectionKind,
	schedulePackageAppAuthorityRejection,
} from './package-app-authority-rejections.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { PackageAppSiteAccessDeniedError } from '#mcp/capabilities/triggered-site-access.ts'
import {
	findLivePackageAppOauthGrant,
	notePackageAppOauthGrantUse,
} from '#app/package-app-oauth-grants.ts'
import { scopesIncludeEmail } from '#app/package-app-oauth-scopes.ts'
import { loadPackageAppCapabilityAllowance } from './package-app-capability-allowances.ts'
import { resolveDisplayName } from '#worker/identity/username.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	buildPackageAppAssetBasePath,
	buildPackageAppClientModuleUrl,
	resolvePackageAppClientArtifact,
} from './package-app-assets.ts'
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

/** Bridge methods the package-app sandbox calls through `settle`. */
export const packageAppSandboxBridgeMethods = [
	'appPublisherGet',
	'appRateLimit',
	'appSpendGet',
	'authenticatedFetch',
	'callCapability',
	'credentialClientCall',
	'listMcpServerNames',
	'packageBoundCall',
	'packageBoundFetch',
	'packageEventDispatch',
	'packageRuntimeRunFinish',
	'packageRuntimeRunStart',
	'packageSecretGet',
	'packageSecretHas',
	'packageStorageClear',
	'packageStorageDelete',
	'packageStorageGet',
	'packageStorageList',
	'packageStorageSet',
	'packageStorageSql',
	'realtimeBroadcast',
	'realtimeDisconnect',
	'realtimeEmit',
	'realtimeListSessions',
	'storageClear',
	'storageDelete',
	'storageGet',
	'storageList',
	'storageSet',
	'workflowCreate',
] as const satisfies ReadonlyArray<keyof PackageAppRuntimeBridge>

type PackageAppSandboxBridgeMethod =
	(typeof packageAppSandboxBridgeMethods)[number]

/**
 * A refusal of the app's hidden publisher profile, which its owner can fix.
 * Through a profile, a missing permission means the publisher lost it.
 */
function isProfileDenial(error: unknown, profileBacked: boolean) {
	if (error instanceof PackageAppSiteAccessDeniedError) return true
	if (!(error instanceof AuthorizationError)) return false
	if (error.code === 'profile_grant' || error.code === 'profile_inactive') {
		return true
	}
	return profileBacked && error.code === 'missing_permission'
}

function isPackageAppSandboxBridgeMethod(
	name: unknown,
): name is PackageAppSandboxBridgeMethod {
	return (
		typeof name === 'string' &&
		(packageAppSandboxBridgeMethods as ReadonlyArray<string>).includes(name)
	)
}
const packageAppRuntimeBindingName = 'KODY_RUNTIME'

function createPackageAppWorkerSource(input: {
	mainModule: string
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
}) {
	const mcpServerNamesExpr = input.preloadMcpServerNames
		? 'await runtimeBridge.listMcpServerNames().catch(() => [])'
		: '() => runtimeBridge.listMcpServerNames().catch(() => [])'
	return `
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { AsyncLocalStorage } from 'node:async_hooks';
import { channel as __kodyDiagnosticsChannel } from 'node:diagnostics_channel';
${kodyDevClockShimSource(input.clockOffsetMs ?? 0)}
// CPU sampling for Activity: the first fetch on this isolate (cold) and about
// ${packageAppWarmCpuSampleRate * 100}% of later ones publish a marker; the host tail stores only
// invocations that carry it. Never billed.
const __kodyCpuSampleChannel = __kodyDiagnosticsChannel(${JSON.stringify(packageAppCpuSampleChannel)});
let __kodyIsolateServedFetch = false;
function __kodyMarkCpuSample(request) {
	const cold = !__kodyIsolateServedFetch;
	__kodyIsolateServedFetch = true;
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
async function __kodyEnsureRuntimeLoaded() {
	if (typeof __kodyRunWithPackageBindingsFn === 'function') return;
	const runtimeModule = await import(__kodyRuntimeModuleSpecifier);
	__kodyRunWithPackageBindingsFn = runtimeModule.__kodyRunWithPackageBindings;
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
		const parsed = __kodyJsonParseCaptured(raw);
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
	} catch {
		return null;
	}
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
	return new __kodyProxyCaptured({}, {
		get(_target, name) {
			if (typeof name !== 'string' || name === 'then') return undefined;
			if (!__kodyReflectApplyCaptured(__kodyArrayIncludesCaptured, __kodySettledBridgeMethods, [name])) {
				return raw[name];
			}
			return async (...args) => {
				const outcome = await raw.settle(name, args);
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
async function __kodyRunUserCode(env, callback, identity = null) {
	await __kodyEnsureRuntimeLoaded();
	const bindings = __kodyCreateAppPackageBindings(__kodyCaptureRuntimeBridge(env), identity);
	if (typeof __kodyRunWithPackageBindingsFn !== 'function') {
		return await callback();
	}
	return await __kodyRunWithPackageBindingsFn(bindings, callback);
}

const __kodyEvaluateFetchPatchedSymbol = Symbol.for('kody.evaluateFetchPatched');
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
		return async (input, init) =>
			await runtimeBridge.authenticatedFetch({
				providerName,
				visitTicket: __kodyCurrentVisitTicket(),
				request: {
					url:
						typeof input === 'string'
							? input
							: input instanceof URL
								? input.toString()
								: input.url,
					method:
						input instanceof Request
							? input.method
							: init?.method ?? 'GET',
					headers: Object.fromEntries(
						new Headers(input instanceof Request ? input.headers : init?.headers).entries(),
					),
					body:
						input instanceof Request
							? await input.text()
							: typeof init?.body === 'string'
								? init.body
								: undefined,
				},
			});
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

function createPackageAppEnv(env, userModule) {
	const runtimeBridge = __kodySettledBridge(env.${packageAppRuntimeBindingName});
	const packageContext = env.__kodyPackageContext ?? null;
	const packageId = packageContext?.packageId ?? '';
	const runtimeEnv = Object.create(env);
	// Package code reaching env.KODY_RUNTIME gets the same settled view, so a
	// refused call still rejects here without a workerd uncaught exception.
	runtimeEnv.${packageAppRuntimeBindingName} = runtimeBridge;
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
		__kodyPackageStorage: (storagePackageId) => ({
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

function createConsoleLogCapture() {
	const logs = [];
	const previousConsole = globalThis.console;
	const push = (level, args) => {
		logs.push({
			level,
			message: args.map((value) => String(value)).join(' '),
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
		install() {
			globalThis.console = captureConsole;
		},
		restore() {
			globalThis.console = previousConsole;
		},
	};
}

function collectQueryParamNames(url) {
	return [...new Set(url.searchParams.keys())];
}

function isSyntheticPackageAppRequest(request) {
	return request.headers.get(${JSON.stringify(packageAppSyntheticHeaderName)}) === ${JSON.stringify(packageAppSyntheticHeaderValue)};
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
		__kodyMarkCpuSample(request);
		const runtimeBridge = __kodySettledBridge(this.env.${packageAppRuntimeBindingName});
		const requestUrl = new URL(request.url);
		// Read before any package code runs. Ticket and visitor stay in ALS
		// for this request only; they never enter module scope.
		const visitTicket = __kodyReadVisitTicket(request);
		const identityOnlyVisitor = __kodyTicketNamesVisitor(visitTicket)
			? null
			: __kodyReadIdentityOnlyVisitor(request);
		const runtimeRun = startRuntimeRun(runtimeBridge, {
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
			finishRuntimeRun(runtimeBridge, this.ctx, {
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
		try {
			consoleCapture.install();
			const response = await __kodyVisitStorage.run({ ticket: visitTicket }, async () => await __kodyRuntimeStorage.run(runtime, async () => await __kodyRunUserCode(this.env, async () => {
				const userModule = await import(${JSON.stringify(`./${input.mainModule}`)});
				const runtimeEnv = createPackageAppEnv(this.env, userModule);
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
				return await fetchHandler(request, runtimeEnv, this.ctx);
			}, identityOnlyVisitor)));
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
					'package-app-set-cookie-name-dropped ' +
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
				status: 'success',
				metadata: {
					httpStatus: response.status,
				},
			});
			return outgoing;
		} catch (error) {
			const enrichedError = enrichUnboundPackagesInvokeError(error);
			const runtimeRunId = await readRuntimeRunId(runtimeRun);
			console.error('package-app-runtime-threw', { runtimeRunId });
			finishRun({
				status: 'error',
				error: serializeRuntimeError(enrichedError),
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
			return new Response(null, { status: 500, headers });
		} finally {
			consoleCapture.restore();
		}
			},
		});
	}

	async handleRealtimeEvent(payload) {
		const runtimeBridge = __kodySettledBridge(this.env.${packageAppRuntimeBindingName});
		const visitTicket =
			payload && typeof payload.__kodyVisitTicket === 'string'
				? payload.__kodyVisitTicket
				: null;
		const { __kodyVisitTicket: _visitTicket, ...userPayload } = payload ?? {};
		const runtimeRun = startRuntimeRun(runtimeBridge, {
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
		);
		try {
			consoleCapture.install();
			const result = await __kodyVisitStorage.run({ ticket: visitTicket }, async () => await __kodyRuntimeStorage.run(runtime, async () => await __kodyRunUserCode(this.env, async () => {
				const userModule = await import(${JSON.stringify(`./${input.mainModule}`)});
				const runtimeEnv = createPackageAppEnv(this.env, userModule);
				const resolved = resolveRealtimeHandler(userModule, userPayload?.facet);
				if (!resolved) {
					return { actions: [] };
				}
				if (resolved.kind === 'function') {
					return await resolved.exported(userPayload, runtimeEnv, this.ctx);
				}
				if (resolved.kind === 'bound-method') {
					return await resolved.exported.onRealtimeEvent(userPayload, runtimeEnv, this.ctx);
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
				return await instance.onRealtimeEvent(userPayload, runtimeEnv, this.ctx);
			})));
			finishRuntimeRun(runtimeBridge, this.ctx, {
				run: runtimeRun,
				status: 'success',
				logs: consoleCapture.logs,
			});
			return result;
		} catch (error) {
			const enrichedError = enrichUnboundPackagesInvokeError(error);
			finishRuntimeRun(runtimeBridge, this.ctx, {
				run: runtimeRun,
				status: 'error',
				error: serializeRuntimeError(enrichedError),
				logs: consoleCapture.logs,
			});
			throw enrichedError;
		} finally {
			consoleCapture.restore();
		}
	}
}
`.trim()
}

type PackageAppRuntimeBridgeProps = {
	baseUrl: string
	/** The org that owns the app. */
	userId: OwnerId
	orgSlug: string | null
	/**
	 * Rematerialized per request, never cached on the template. A call that
	 * passes a visit ticket uses the ticket instead of this field.
	 */
	visitor: RuntimePackageAppVisitor | null
	email: string
	displayName: string
	packageId: string
	kodyId: string
	sourceId: string
	publishedCommit: string | null
	packageStorageGrantIds: Array<string>
	/**
	 * Request-scoped credential-client binding shared with KodyFetchGateway.
	 * Minted per request, never stored on the cached template.
	 */
	credentialClientBinding: string
	/** Per-run HMAC key for package-scoped secret placeholders (GHSA-5fv3). */
	packageSecretRefKey: string
	/**
	 * Per-build capability held only in the app wrapper's module scope
	 * (GHSA-5fv3). `packageBoundCall` / `packageBoundFetch` act as a granted
	 * package only when called with it; package code cannot read it.
	 */
	packageBindingToken: string
	/** Gateway props for per-package bound fetches (`boundPackageId` added per call). */
	gatewayProps: FetchGatewayProps | null
	/**
	 * This request's visit ticket, when rematerialized. The wrapper still
	 * passes the ticket on every bound call so a warm isolate cannot reuse
	 * another visitor's ticket.
	 */
	visitTicket?: string | null
	/** Audience used to verify a visit ticket on this app and commit. */
	visitAudience?: PackageAppVisitAudience | null
	/**
	 * `kody.app.capabilities`: the only Kody capabilities that run as the
	 * app's runs-as person.
	 */
	declaredCapabilities: Array<string>
	/**
	 * Capabilities this published commit may call without declaring them
	 * (`package_app_capability_allowances`). Never carries to a new publish.
	 */
	capabilityAllowance?: Array<string>
	/** The app's package.json name and version, for not-declared errors. */
	appPackage?: { name: string; version: string | null }
	/**
	 * Imported package names by saved-package UUID (bundle metadata), so a
	 * not-declared error can name the package that made the call.
	 */
	dependencyPackageNames?: Record<string, string>
	/** `kody.app.visitorNeeds`, by key: each is its own consent scope. */
	visitorNeeds: Record<string, PackageAppVisitorNeed>
}

function redactRunRecordLogs(
	logs: Array<RunRecordLogInput> | undefined,
	secretRedactor: ExecutionSecretRedactor,
): Array<RunRecordLogInput> | undefined {
	if (!logs) return logs
	return logs.map((entry) => {
		if (typeof entry === 'string') {
			return secretRedactor.redactLogMessage(entry)
		}
		return {
			...entry,
			message: secretRedactor.redactLogMessage(entry.message),
		}
	})
}

function redactRunRecordError(
	error: unknown,
	secretRedactor: ExecutionSecretRedactor,
): unknown {
	if (error === undefined) return undefined
	return secretRedactor.redactUnknown(error)
}

type AppStorageInput = { storageId: string; visitTicket?: string | null }

/**
 * `kody dev` is a true mock: every package secret is a placeholder and the
 * secret store is never read, so no real value can reach a local app or its
 * outbound requests. Third-party calls go to the mock server instead.
 */
function isKodyDevMockSecrets(env: Env) {
	return env.KODY_DEV_MOCK_SECRETS?.trim() === 'true'
}

export function buildKodyDevMockSecret(alias: string) {
	return `kody-dev-mock-secret:${alias.trim()}`
}

const squashCause = (cause: Cause.Cause<unknown>) => {
	const error = Cause.squash(cause)
	return error instanceof OutboundCallError ? outboundCause(error) : error
}

export class PackageAppRuntimeBridge extends WorkerEntrypoint<
	Env,
	PackageAppRuntimeBridgeProps
> {
	private readonly credentialClientTools = new Map<
		string,
		Promise<AdditionalKodyTools>
	>()
	private readonly secretRedactor: ExecutionSecretRedactor =
		createExecutionSecretRedactor()

	/**
	 * Sandbox entry for the allowlisted bridge methods. A rejection comes back
	 * as a value the sandbox rethrows, so expected denials do not cross RPC as
	 * workerd uncaught exceptions (#4534). Same authority as calling the
	 * method directly.
	 */
	settle(
		method: string,
		args: Array<unknown>,
	): Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				if (!isPackageAppSandboxBridgeMethod(method)) {
					return {
						ok: false,
						error: new Error(`Unknown package app bridge method "${method}".`),
					}
				}
				const call = self[method] as (...input: Array<unknown>) => unknown
				return yield* legacy('settle.call', () =>
					Promise.resolve(call.apply(self, Array.isArray(args) ? args : [])),
				).pipe(
					Effect.map((value) => ({ ok: true as const, value })),
					Effect.catch((error) =>
						Effect.succeed({ ok: false as const, error }),
					),
				)
			}),
		)
	}

	private authorityScope(): PackageAppAuthorityScope {
		return {
			orgId: this.ctx.props.userId,
			packageId: this.ctx.props.packageId,
		}
	}

	/** The app's runs-as person in the owning org, with their live role. */
	private createRunsAsCallerContext(
		runsAs: Extract<PackageAppRunsAs, { status: 'ready' }>,
		storageId: string | null,
		billing: RequestBilling | null | undefined,
	) {
		const callerContext = createMcpCallerContext({
			baseUrl: this.ctx.props.baseUrl,
			executionOrigin: 'background',
			user: {
				userId: runsAs.personId,
				email: runsAs.email,
				username: runsAs.username,
				displayName: runsAs.displayName,
			},
			orgBinding: {
				org: { id: this.ctx.props.userId, slug: runsAs.request.org.slug },
				role: runsAs.role,
			},
			storageContext: {
				sessionId: null,
				appId: this.ctx.props.packageId,
				packageId: this.ctx.props.packageId,
				storageId,
			},
			source: { kind: 'package-app' },
			profileId: runsAs.request.credential.profileId ?? null,
			profileChain: runsAs.request.credential.profileChain ?? null,
			profileOrgId: runsAs.request.credential.profileOrgId ?? null,
		})
		return withRequestBilling(callerContext, billing)
	}

	/** Never throws: an unreadable visit ticket counts as anonymous. */
	private noteHardRejection(
		callName: string,
		visitTicket: string | null | undefined,
		kind: PackageAppAuthorityRejectionKind = 'capability_not_declared',
	) {
		const self = this
		return Effect.gen(function* () {
			const visitor: RuntimePackageAppVisitor | null = yield* self
				.visitorFor(visitTicket)
				.pipe(Effect.catchCause(() => Effect.succeed(null)))
			schedulePackageAppAuthorityRejection({
				env: self.env,
				event: {
					ownerId: self.ctx.props.userId,
					packageId: self.ctx.props.packageId,
					callName,
					kind,
					visitorId: visitor?.userId ?? null,
				},
				waitUntil: (promise) => self.ctx.waitUntil(promise),
			})
		})
	}

	/** A lookup failure fails the call. Never runs as the visitor. */
	private loadRunsAs(): Effect.Effect<PackageAppRunsAs, unknown> {
		const self = this
		return loadPackageAppRunsAs({
			env: self.env,
			scope: self.authorityScope(),
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = squashCause(cause)
					console.error(
						JSON.stringify({
							event: 'package_app_runs_as_lookup_failed',
							packageId: self.ctx.props.packageId,
							error: error instanceof Error ? error.name : 'unknown',
						}),
					)
					return yield* Effect.fail(
						new PackageAppRunsAsUnavailableError('lookup-failed', {
							cause: error,
						}),
					)
				}),
			),
		)
	}

	private requireRunsAs() {
		const self = this
		return Effect.gen(function* () {
			const runsAs = yield* self.loadRunsAs()
			if (runsAs.status !== 'ready') {
				return yield* Effect.fail(
					new PackageAppRunsAsUnavailableError(runsAs.reason),
				)
			}
			return runsAs
		})
	}

	/**
	 * Run one bridge call as the app's runs-as person (ADR 0068 amendment
	 * 2026-10-24). Authority failures throw; a call refused as not declared
	 * also leaves a hard-rejection row. Visitor identity and consented
	 * visitor-data calls stay on their own paths.
	 */
	private runWithAuthority<T>(input: {
		callName: string
		storageId: string | null
		/** This request's visit ticket, as the wrapper passed it. */
		visitTicket: string | null | undefined
		run: (callerContext: McpCallerContext) => Effect.Effect<T, unknown>
	}): Effect.Effect<T, unknown> {
		const self = this
		return Effect.gen(function* () {
			const runsAs = yield* self.requireRunsAs()
			const billing = (yield* self.requireActingVisit(input.visitTicket))
				?.billing
			return yield* input
				.run(self.createRunsAsCallerContext(runsAs, input.storageId, billing))
				.pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = squashCause(cause)
							if (error instanceof PackageAppCapabilityNotDeclaredError) {
								yield* self.noteHardRejection(input.callName, input.visitTicket)
							} else if (
								isProfileDenial(
									error,
									runsAs.request.credential.profileId != null,
								)
							) {
								yield* self.noteHardRejection(
									input.callName,
									input.visitTicket,
									'profile_denied',
								)
							}
							return yield* Effect.failCause(cause)
						}),
					),
				)
		})
	}

	private requireVisit(ticket: string | null | undefined) {
		const self = this
		return Effect.gen(function* () {
			if (typeof ticket !== 'string' || ticket === '') return null
			const audience = self.ctx.props.visitAudience
			if (!audience) {
				throw new Error('Package app visit ticket is not valid.')
			}
			return yield* verifyPackageAppVisitTicket({
				env: self.env,
				ticket,
				audience,
			})
		})
	}

	/**
	 * The visit every path except executor credentials acts on. An
	 * executor-only ticket (an outside-org visitor) or an anonymous ticket
	 * counts as no visit, so storage, capabilities and identity stay
	 * anonymous (plus identity).
	 */
	private requireActingVisit(ticket: string | null | undefined) {
		const self = this
		return Effect.gen(function* () {
			const visit = yield* self.requireVisit(ticket)
			return visit?.visitor && !visit.executorOnly ? visit : null
		})
	}

	/** Who is visiting this request, from the ticket. Identity, not authority. */
	private visitorFor(
		ticket: string | null | undefined,
	): Effect.Effect<RuntimePackageAppVisitor | null, unknown> {
		const self = this
		return Effect.gen(function* () {
			const visit = yield* self.requireActingVisit(ticket)
			return visit?.visitor ?? null
		})
	}

	private createCallerContext(
		storageId: string | null,
		ticket?: string | null,
	) {
		const self = this
		return Effect.gen(function* () {
			const visit = yield* self.requireActingVisit(ticket)
			const visitor = visit?.visitor ?? null
			const email = visit?.owner.email ?? self.ctx.props.email
			const displayName = visit?.owner.displayName ?? self.ctx.props.displayName
			const orgSlug = visit?.owner.orgSlug ?? self.ctx.props.orgSlug
			const callerContext = createMcpCallerContext({
				baseUrl: self.ctx.props.baseUrl,
				executionOrigin: 'background',
				user: visitor
					? {
							userId: visitor.userId,
							email,
							username: visitor.username,
							displayName,
						}
					: null,
				orgBinding: visitor
					? {
							org: { id: self.ctx.props.userId, slug: orgSlug },
							role: visitor.role,
						}
					: undefined,
				...(visit && 'credentialProfileId' in visit && visit.credentialProfileId
					? {
							profileId: visit.credentialProfileId,
							profileChain: visit.credentialProfileChain ?? null,
							profileOrgId: visit.credentialProfileOrgId ?? null,
						}
					: {}),
				...(visit && 'credentialScopes' in visit && visit.credentialScopes
					? { scopes: visit.credentialScopes }
					: {}),
				storageContext: {
					sessionId: null,
					appId: self.ctx.props.packageId,
					packageId: self.ctx.props.packageId,
					storageId,
				},
				source: { kind: 'package-app' },
			})
			return withRequestBilling(callerContext, visit?.billing)
		})
	}

	/**
	 * Every ticket, anonymous included, carries this request's binding. With
	 * no ticket there is no binding, and opening a client fails closed.
	 */
	private credentialBindingFor(visit: PackageAppVerifiedVisit | null) {
		return visit?.credentialClientBinding ?? ''
	}

	private getStorageRunner(
		storageId: string,
		packageAppVisitorUserId?: string,
		billedOrgId?: OwnerId,
		packageAppVisitorProfileId?: string,
	) {
		const runner = storageRunnerRpc({
			env: this.env,
			userId: this.ctx.props.userId,
			storageId,
			...(packageAppVisitorUserId !== undefined
				? { packageAppVisitorUserId }
				: {}),
			...(packageAppVisitorProfileId ? { packageAppVisitorProfileId } : {}),
			...(billedOrgId ? { meterUserId: billedOrgId } : {}),
		})
		const latencyMs = kodyDevStorageLatencyMs(this.env)
		return latencyMs > 0 ? withKodyDevStorageLatency(runner, latencyMs) : runner
	}

	private readonly storageBytesEntitlementCache =
		createStorageBytesEntitlementRunCache()

	private writeStorageAllowed<T>(
		input: { storageId: string } & Pick<
			Parameters<typeof writeStorageWithinEntitlement<T>>[0],
			'method' | 'write' | 'legacyRequested' | 'legacyWrite'
		>,
	) {
		const self = this
		return Effect.gen(function* () {
			return yield* legacy('writeStorageWithinEntitlement', () =>
				writeStorageWithinEntitlement<T>({
					env: self.env,
					userId: self.ctx.props.userId,
					email: self.ctx.props.email,
					cache: self.storageBytesEntitlementCache,
					...input,
				}),
			)
		})
	}

	/**
	 * Security model for package-app storage:
	 * - Raw `storage*` methods are namespace-locked to this app's internal
	 *   `${packageId}:…` buckets. The bridge stub is reachable from
	 *   user code via `Object.create(env)`, so these methods must never accept
	 *   arbitrary same-user ids (`package:…`, raw package ids, `job:…`).
	 * - `package:{…}` durable buckets are reached only through the
	 *   grant-validated `packageStorage*` methods (`assertPackageStorageGranted`
	 *   from bundler-controlled provenance).
	 */
	private assertAppOwnedStorageId(storageId: string) {
		const normalizedStorageId = storageId.trim()
		if (!normalizedStorageId) {
			throw new Error('Package app storage requires a non-empty storage id.')
		}
		const packageId = this.ctx.props.packageId
		if (normalizedStorageId.startsWith(`${packageId}:`)) {
			return normalizedStorageId
		}
		throw new Error(
			`Package app storage id "${normalizedStorageId}" is outside this app's namespace. ` +
				`Raw storage methods only accept ids prefixed with "${packageId}:". ` +
				'Saved-package durable buckets use packageStorage() and are gated by bundler provenance grants.',
		)
	}

	private assertPackageStorageGranted(packageId: string) {
		const normalizedPackageId = packageId.trim()
		if (!normalizedPackageId) {
			throw new Error('packageStorage requires a non-empty package id.')
		}
		const grantedPackageIds = new Set(this.ctx.props.packageStorageGrantIds)
		if (!grantedPackageIds.has(normalizedPackageId)) {
			throw new Error(
				createPackageStorageAccessDeniedMessage(normalizedPackageId),
			)
		}
		return normalizedPackageId
	}

	/**
	 * Bucket owner for a `packageStorage*` call (GHSA-5fv3). The grant set
	 * says which buckets this run may touch; only a trusted per-package
	 * binding (`boundPackageId`, set by `packageBoundCall` after the
	 * capability check) says whose code is calling. Unbound calls act as the
	 * run package, so a caller-named granted id cannot reach another
	 * package's bucket.
	 */
	private resolvePackageStorageOwner(
		requestedPackageId: unknown,
		boundPackageId: string | null,
	) {
		const packageId = this.assertPackageStorageGranted(
			typeof requestedPackageId === 'string' ? requestedPackageId : '',
		)
		const ownerPackageId =
			boundPackageId?.trim() || this.ctx.props.packageId.trim() || null
		if (packageId !== ownerPackageId) {
			throw new Error(createPackageStorageOwnerOnlyMessage(packageId))
		}
		return packageId
	}

	/**
	 * Secret authority for a bridge call. Only a trusted per-package binding
	 * (`boundPackageId`, set by `packageBoundCall` after the capability
	 * check) selects a package; otherwise the run package. Caller-supplied
	 * fields (`packageId`, `__kodySecretAuthorityPackageId`) are ignored
	 * (GHSA-5fv3).
	 */
	private resolvePackageSecretAuthorityPackageId(
		boundPackageId: string | null,
	) {
		const authorityPackageId =
			boundPackageId?.trim() || this.ctx.props.packageId.trim() || null
		if (!authorityPackageId) {
			throw new Error(
				'packageSecrets requires a matching server-side package runtime context.',
			)
		}
		return this.assertPackageStorageGranted(authorityPackageId)
	}

	private getRealtimeSessionRpc() {
		return packageRealtimeSessionRpc({
			env: this.env,
			userId: this.ctx.props.userId,
			packageId: this.ctx.props.packageId,
			kodyId: this.ctx.props.kodyId,
			sourceId: this.ctx.props.sourceId,
			baseUrl: this.ctx.props.baseUrl,
		})
	}

	packageRuntimeRunStart(input: {
		surface: 'app_fetch' | 'app_realtime'
		name?: string | null
		sessionId?: string | null
		metadata?: Record<string, unknown> | null
		visitTicket?: string | null
	}): Promise<RunRecordHandle | null> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const callerContext = yield* self.createCallerContext(
					null,
					input.visitTicket,
				)
				return beginRunRecord({
					env: self.env,
					userId: self.ctx.props.userId,
					request: callerContext.request,
					context: {
						packageId: self.ctx.props.packageId,
						kodyId: self.ctx.props.kodyId,
						sourceId: self.ctx.props.sourceId,
						publishedCommit: self.ctx.props.publishedCommit,
						surface: input.surface,
						name: input.name,
						sessionId: input.sessionId,
						metadata: input.metadata,
					},
					waitUntil: (promise) => {
						self.ctx.waitUntil(promise)
					},
				})
			}),
		)
	}

	packageRuntimeRunFinish(input: {
		run: RunRecordHandle | null
		status: RunTerminalStatus
		error?: unknown
		logs?: Array<RunRecordLogInput>
		metadata?: Record<string, unknown>
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const logs = redactRunRecordLogs(input.logs, self.secretRedactor)
				const error = redactRunRecordError(input.error, self.secretRedactor)
				const handle =
					input.run && input.metadata
						? {
								...input.run,
								context: {
									...input.run.context,
									metadata: {
										...input.run.context.metadata,
										...input.metadata,
									},
								},
							}
						: input.run
				const finishPromise = finishRunRecord({
					env: self.env,
					handle,
					status: input.status,
					error,
					logs,
				}).catch((finishError: unknown) => {
					console.warn('package-app-run-record-finish-failed', finishError)
				})
				self.ctx.waitUntil(finishPromise)
				return { ok: true }
			}),
		)
	}

	listMcpServerNames(): Promise<Array<string>> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* legacy('listVisibleEnabledMcpServerRefsCached', () =>
					listVisibleEnabledMcpServerRefsCached({
						env: self.env,
						userId: self.ctx.props.userId,
						packageId: self.ctx.props.packageId,
					}),
				).pipe(
					Effect.map((refs) => refs.map((ref) => ref.name)),
					Effect.catchCause(() => Effect.succeed([] as Array<string>)),
				)
			}),
		)
	}

	callCapability(input: {
		name: string
		args?: unknown
		visitTicket?: string | null
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.callCapabilityAs(null, input, input.visitTicket)
			}),
		)
	}

	/**
	 * Trusted per-package binding entry (GHSA-5fv3). The app wrapper calls it
	 * with the per-build capability it alone holds; the package id it names
	 * must be in the run grant set. Package code reaching `env.KODY_RUNTIME`
	 * cannot present the capability, so it can only act as the run package.
	 */
	packageBoundCall(input: {
		token: string
		packageId: string
		op:
			| 'capability'
			| 'packageSecretGet'
			| 'packageSecretHas'
			| 'packageStorage'
			| 'packageEvent'
			| 'credentialClient'
		name?: string
		args?: unknown
		alias?: string
		visitTicket?: string | null
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const packageId = yield* self.assertPackageBindingCapability(
					input?.token,
					input?.packageId,
				)
				const visitTicket = input.visitTicket
				switch (input.op) {
					case 'capability':
						return yield* self.callCapabilityAs(
							packageId,
							{
								name: String(input.name ?? ''),
								args: input.args,
							},
							visitTicket,
						)
					case 'packageSecretGet':
						return yield* self.packageSecretGetAs(
							packageId,
							String(input.alias ?? ''),
							visitTicket,
						)
					case 'packageSecretHas':
						return yield* self.packageSecretHasAs(
							packageId,
							String(input.alias ?? ''),
							visitTicket,
						)
					case 'packageStorage':
						return yield* self.packageStorageCallAs(
							packageId,
							String(input.name ?? ''),
							input.args,
							visitTicket,
						)
					case 'packageEvent':
						return yield* self.packageEventDispatchAs(
							packageId,
							input.args,
							visitTicket,
						)
					case 'credentialClient':
						return yield* self.credentialClientCallAs(
							packageId,
							{
								name: String(input.name ?? ''),
								args: input.args,
							},
							visitTicket,
						)
					default:
						throw new Error('Unknown package binding operation.')
				}
			}),
		)
	}

	packageBoundFetch(
		token: string,
		packageId: string,
		request: Request,
		visitTicket?: string | null,
		changedIntrinsics?: unknown,
	) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const boundPackageId = yield* self.assertPackageBindingCapability(
					token,
					packageId,
				)
				const gatewayProps = self.ctx.props.gatewayProps
				if (!gatewayProps || !workerExports?.KodyFetchGateway) {
					return yield* legacy('fetch', () => fetch(request))
				}
				const visit = yield* self.requireVisit(visitTicket)
				const forwarded =
					typeof visitTicket === 'string'
						? withPackageAppVisitTicket(request, visitTicket)
						: request
				return workerExports
					.KodyFetchGateway({
						props: {
							...gatewayProps,
							boundPackageId,
							request: visit
								? ((yield* self.createCallerContext(null, visitTicket))
										.request ?? null)
								: null,
							credentialClientBinding: self.credentialBindingFor(visit),
							changedIntrinsics:
								normalizeChangedIntrinsicNames(changedIntrinsics),
						},
					})
					.fetch(forwarded)
			}),
		)
	}

	private assertPackageBindingCapability(token: unknown, packageId: unknown) {
		const self = this
		return Effect.gen(function* () {
			const expected = self.ctx.props.packageBindingToken
			if (
				typeof token !== 'string' ||
				!expected ||
				!(yield* legacy('timingSafeEqualString', () =>
					timingSafeEqualString(token, expected),
				))
			) {
				throw new Error('Package binding capability is invalid.')
			}
			const normalized = typeof packageId === 'string' ? packageId.trim() : ''
			if (!normalized) {
				throw new Error('Package binding requires a package id.')
			}
			return self.assertPackageStorageGranted(normalized)
		})
	}

	/**
	 * Names the app manifest that was checked and, for a call bound to an
	 * imported package, that package. Read from bridge props only.
	 */
	private capabilityNotDeclared(name: string, boundPackageId: string | null) {
		const { appPackage, dependencyPackageNames, packageId } = this.ctx.props
		const bound = boundPackageId?.trim() || null
		const callingPackage =
			bound && bound !== packageId.trim()
				? (dependencyPackageNames?.[bound] ?? null)
				: null
		return new PackageAppCapabilityNotDeclaredError(name, {
			app: appPackage ?? null,
			callingPackage,
		})
	}

	private callCapabilityAs(
		boundPackageId: string | null,
		input: { name: string; args?: unknown },
		visitTicket?: string | null,
	) {
		const self = this
		return Effect.gen(function* () {
			const name = input.name.trim()
			// Discard any caller-supplied authority field (GHSA-5fv3).
			const { args } = takeSecretAuthorityFromCapabilityArgs([input.args ?? {}])
			const capabilityArgs = (args[0] ?? {}) as Record<string, unknown>
			if (name === packageAppIdentityCapabilityName) {
				return yield* self.visitorIdentityAnswer(
					boundPackageId,
					capabilityArgs,
					visitTicket,
				)
			}
			if (name === packageAppVisitorNeedCallName) {
				return yield* self.callVisitorNeed(
					boundPackageId,
					capabilityArgs,
					visitTicket,
				)
			}
			if (name === INTEGRATION_RUNTIME_CONFIG_TOOL_NAME) {
				return yield* self.integrationRuntimeConfig(capabilityArgs, visitTicket)
			}
			// Host functions, not capabilities: no declaration needed, and they
			// stay scoped to the app package even when an import calls them.
			if (name === 'appRateLimit')
				return yield* legacy('appRateLimit', () =>
					self.appRateLimit(capabilityArgs),
				)
			if (name === 'appSpendGet')
				return yield* legacy('appSpendGet', () => self.appSpendGet())
			if (name === 'appPublisherGet')
				return yield* legacy('appPublisherGet', () => self.appPublisherGet())
			const declared = new Set([
				...(self.ctx.props.declaredCapabilities ?? []),
				...(self.ctx.props.capabilityAllowance ?? []),
			])
			return yield* self.runWithAuthority({
				callName: name,
				storageId: null,
				visitTicket,
				run: (callerContext) =>
					Effect.gen(function* () {
						if (!declared.has(name)) {
							throw self.capabilityNotDeclared(name, boundPackageId)
						}
						return yield* self.invokeCapability(boundPackageId, callerContext, {
							name,
							args: capabilityArgs,
							unavailable: (missing) =>
								new PackageAppCapabilityUnavailableError(missing),
						})
					}),
			})
		})
	}

	/**
	 * `createAuthenticatedFetch(name)` reads non-secret integration config
	 * through this host-side helper. It is internal, not a capability, so it
	 * needs no `kody.app.capabilities` entry.
	 */
	private integrationRuntimeConfig(
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		const self = this
		return Effect.gen(function* () {
			return yield* self.runWithAuthority({
				callName: INTEGRATION_RUNTIME_CONFIG_TOOL_NAME,
				storageId: null,
				visitTicket,
				run: (callerContext) =>
					Effect.gen(function* () {
						const { capabilityMap } = yield* legacy(
							'getCapabilityRegistryForContext',
							() =>
								getCapabilityRegistryForContext({
									env: self.env,
									callerContext,
								}),
						)
						const integrationGet = capabilityMap.integrationGet
						if (!integrationGet) {
							throw new Error(
								'Integration config is not available to this app.',
							)
						}
						return yield* legacy('readIntegrationRuntimeConfig', () =>
							readIntegrationRuntimeConfig({
								env: self.env,
								callerContext,
								integrationGet,
								packageStamp: attestedPackageStampFromCaller({
									storageContext: callerContext.storageContext,
								}).packageStamp,
								args,
							}),
						)
					}),
			})
		})
	}

	private invokeCapability(
		boundPackageId: string | null,
		callerContext: McpCallerContext,
		input: {
			name: string
			args: Record<string, unknown>
			unavailable?: (name: string) => Error
		},
	) {
		const self = this
		return Effect.gen(function* () {
			const { capabilityMap } = yield* legacy(
				'getCapabilityRegistryForContext',
				() =>
					getCapabilityRegistryForContext({
						env: self.env,
						callerContext,
					}),
			)
			const capability = capabilityMap[input.name]
			if (!capability) {
				throw (
					input.unavailable?.(input.name) ??
					new Error(`Package app capability "${input.name}" is not available.`)
				)
			}
			const invoke = () =>
				capability.handler(input.args, { env: self.env, callerContext })
			const grantedPackageIds = new Set(self.ctx.props.packageStorageGrantIds)
			return yield* legacy('runAsSandboxCall', () =>
				runAsSandboxCall(
					boundPackageId?.trim()
						? null
						: {
								surface: 'app',
								pattern: 'shared_capability',
								loadedPackageIds: [...grantedPackageIds],
							},
					() =>
						runWithSecretAuthorityScope(grantedPackageIds, () =>
							runWithCurrentSecretAuthority(boundPackageId, invoke),
						),
				),
			)
		})
	}

	/**
	 * `metaGetCurrentUser` names the visitor, never the runs-as person:
	 * identity is information, not authority. In a visit, "current user" is
	 * the visitor, with their own display name and members' role. Email is
	 * the visitor's own address, and only when they shared it (the `email`
	 * consent scope) or the app belongs to their own personal org. Otherwise
	 * it is empty. The publisher's identity is `kody.appPublisherGet()`.
	 */
	private visitorIdentityAnswer(
		boundPackageId: string | null,
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		const self = this
		return Effect.gen(function* () {
			const visit = yield* self.requireVisit(visitTicket)
			if (visit?.executorOnly) {
				// An outside-org visitor gets the identity-only answer, never more.
				return {
					user_id: visit.visitor.userId,
					username: visit.visitor.username,
					email: '',
					display_name: visit.visitor.username,
					org: { slug: self.ctx.props.orgSlug ?? '' },
					profile: visit.visitor.profile
						? { id: visit.visitor.profile.id, name: visit.visitor.profile.name }
						: null,
					scopes: [...visit.scopes],
				}
			}
			const visitor = visit?.visitor ?? null
			const base = (yield* self.invokeCapability(
				boundPackageId,
				yield* self.createCallerContext(null, visitTicket),
				{ name: packageAppIdentityCapabilityName, args },
			)) as Record<string, unknown>
			if (!visitor) return base
			const person = yield* loadPackageAppVisitorPerson(
				self.env.APP_DB,
				visitor,
			)
			const ownApp = person?.personalOrgId === self.ctx.props.userId
			const shared =
				ownApp ||
				Boolean(
					person?.email &&
					(yield* self.findVisitorGrant(visitor).pipe(
						Effect.map((grant) =>
							Boolean(grant && scopesIncludeEmail(grant.scopes)),
						),
						Effect.catchCause(() => Effect.succeed(false)),
					)),
				)
			return {
				...base,
				user_id: visitor.userId,
				username: visitor.username,
				email: shared ? (person?.email ?? '') : '',
				display_name: person?.displayName ?? visitor.username,
				role: visitor.role,
				profile: visitor.profile
					? { id: visitor.profile.id, name: visitor.profile.name }
					: null,
			}
		})
	}

	/** The app's runs-as person (the publisher unless an Owner chose someone). */
	appPublisherGet(): Promise<{
		user_id: string
		username: string
		email: string
		display_name: string
		org: { slug: string }
		source: PackageAppRunsAsSource
	}> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const runsAs = yield* self.loadRunsAs()
				if (runsAs.status !== 'ready') {
					throw new PackageAppRunsAsUnavailableError(runsAs.reason)
				}
				return {
					user_id: runsAs.personId,
					username: runsAs.username,
					email: runsAs.email,
					display_name: runsAs.displayName,
					org: { slug: self.ctx.props.orgSlug ?? '' },
					source: runsAs.source,
				}
			}),
		)
	}

	private findVisitorGrant(visitor: RuntimePackageAppVisitor) {
		const self = this
		return Effect.gen(function* () {
			const { orgSlug, kodyId } = self.ctx.props
			if (!orgSlug) return null
			return yield* legacy('findLivePackageAppOauthGrant', () =>
				findLivePackageAppOauthGrant({
					db: self.env.APP_DB,
					personId: visitor.userId,
					orgUsername: orgSlug.toLowerCase(),
					kodyId,
				}),
			)
		})
	}

	/**
	 * `kody.visitorNeed({ need, args })`: run a declared visitor need as the
	 * signed-in visitor, on their own data. Needs a live Sign in with Kody
	 * grant that covers the need's scope, checked on every call. Any failure
	 * is an error; it never falls back to the runs-as person.
	 */
	private callVisitorNeed(
		boundPackageId: string | null,
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		const self = this
		return Effect.gen(function* () {
			const key = typeof args.need === 'string' ? args.need.trim() : ''
			const need = Object.hasOwn(self.ctx.props.visitorNeeds, key)
				? self.ctx.props.visitorNeeds[key]
				: undefined
			if (!need) {
				throw new PackageAppVisitorConsentError(
					`"${key}" is not a visitor need this app declares in kody.app.visitorNeeds.`,
				)
			}
			if (need.credential) {
				yield* self.assertVisitorCredentialIsExecutorSupplied(
					need.credential,
					visitTicket,
				)
			}
			if (!need.capability) {
				throw new PackageAppVisitorConsentError(
					`Visitor need "${key}" is a credential need. Open it with credential.visitor("${key}").`,
				)
			}
			const visitorContext = yield* self.visitorConsentCallerContext(
				key,
				visitTicket,
			)
			const needArgs =
				args.args !== null &&
				typeof args.args === 'object' &&
				!Array.isArray(args.args)
					? (args.args as Record<string, unknown>)
					: {}
			return yield* self.invokeCapability(boundPackageId, visitorContext, {
				name: need.capability,
				args: needArgs,
			})
		})
	}

	/**
	 * The visitor, acting on their own data for one consented need. The grant
	 * is read live on every call so a revoke takes effect on the next one.
	 */
	private visitorConsentCallerContext(
		needKey: string,
		visitTicket: string | null | undefined,
		options: { executorNeed?: boolean } = {},
	) {
		const self = this
		return Effect.gen(function* () {
			const visitor = options.executorNeed
				? ((yield* self.requireVisit(visitTicket))?.visitor ?? null)
				: yield* self.visitorFor(visitTicket)
			if (!visitor) {
				throw new PackageAppVisitorConsentError(
					'This needs a visitor signed in with Kody. Anonymous visitors cannot share their own data.',
				)
			}
			const consents = yield* packageAppVisitorConsents({
				db: self.env.APP_DB,
				visitorPersonId: visitor.userId,
				grantScope: self.grantScope(),
				needKey,
				waitUntil: (promise) => self.ctx.waitUntil(promise),
			})
			if (!consents) {
				throw new PackageAppVisitorConsentError(
					`The visitor has not allowed this app to use "${needKey}". Ask them to sign in with Kody and allow it.`,
				)
			}
			return yield* self.createCallerContext(null, visitTicket)
		})
	}

	/** Facet storage meters to the visit's billed org (ADR 0095). */
	private facetBilledOrgId(visitTicket?: string | null) {
		const self = this
		return Effect.gen(function* () {
			return (yield* self.requireActingVisit(visitTicket))?.billing?.orgId
		})
	}

	storageGet(input: AppStorageInput & { key: string }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const storageId = self.assertAppOwnedStorageId(input.storageId)
				const billedOrgId = yield* self.facetBilledOrgId(input.visitTicket)
				return yield* legacy('getStorageRunner', () =>
					self.getStorageRunner(storageId, undefined, billedOrgId).getValue({
						key: input.key,
					}),
				)
			}),
		)
	}

	storageList(
		input: AppStorageInput & {
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
		},
	) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const storageId = self.assertAppOwnedStorageId(input.storageId)
				const billedOrgId = yield* self.facetBilledOrgId(input.visitTicket)
				return yield* legacy('getStorageRunner', () =>
					self.getStorageRunner(storageId, undefined, billedOrgId).listValues({
						prefix: input.prefix,
						pageSize: input.pageSize,
						startAfter: input.startAfter,
					}),
				)
			}),
		)
	}

	private sqlQueryWithEntitlement(input: {
		storageId: string
		query: string
		params?: Array<unknown>
		writable: boolean
		packageAppVisitorUserId?: string
		packageAppVisitorProfileId?: string
		billedOrgId?: OwnerId
	}) {
		const self = this
		return Effect.gen(function* () {
			// package app bridges always mark packageStorage SQL writable, so skip
			// the all-bucket fan-out for pure reads and idempotent DDL.
			const runner = self.getStorageRunner(
				input.storageId,
				input.packageAppVisitorUserId,
				input.billedOrgId,
				input.packageAppVisitorProfileId,
			)
			if (input.writable && storageSqlNeedsWriteEntitlement(input.query)) {
				return yield* self.writeStorageAllowed({
					storageId: input.storageId,
					method: 'sqlQueryWithinLimit',
					write: (maxDatabaseBytes) =>
						runner.sqlQueryWithinLimit({
							query: input.query,
							params: input.params,
							maxDatabaseBytes,
						}),
					legacyRequested: () =>
						estimateEntitlementStorageSqlWriteBytes({
							query: input.query,
							params: input.params,
						}),
					legacyWrite: () =>
						runner.sqlQuery({
							query: input.query,
							params: input.params,
							writable: input.writable,
						}),
				})
			}
			return yield* legacy('runner.sqlQuery', () =>
				runner.sqlQuery({
					query: input.query,
					params: input.params,
					writable: input.writable,
				}),
			)
		})
	}

	private setValueWithEntitlement(input: {
		storageId: string
		key: string
		value: unknown
		packageAppVisitorUserId?: string
		packageAppVisitorProfileId?: string
		billedOrgId?: OwnerId
	}) {
		const self = this
		return Effect.gen(function* () {
			const runner = self.getStorageRunner(
				input.storageId,
				input.packageAppVisitorUserId,
				input.billedOrgId,
				input.packageAppVisitorProfileId,
			)
			return yield* self.writeStorageAllowed({
				storageId: input.storageId,
				method: 'setValueWithinLimit',
				write: (maxDatabaseBytes) =>
					runner.setValueWithinLimit({
						key: input.key,
						value: input.value,
						maxDatabaseBytes,
					}),
				legacyRequested: () =>
					runEdge(
						Effect.gen(function* () {
							const existing = yield* legacy('runner.getValue', () =>
								runner.getValue({ key: input.key }),
							)
							return estimateEntitlementStorageEntryByteDelta({
								next: { key: input.key, value: input.value },
								existing:
									existing.value === null
										? null
										: { key: input.key, value: existing.value },
							})
						}),
					),
				legacyWrite: () =>
					runner.setValue({ key: input.key, value: input.value }),
			})
		})
	}

	storageSql(
		input: AppStorageInput & {
			query: string
			params?: Array<unknown>
			writable?: boolean
		},
	) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const storageId = self.assertAppOwnedStorageId(input.storageId)
				return yield* self.sqlQueryWithEntitlement({
					storageId,
					query: input.query,
					params: input.params,
					writable: input.writable ?? false,
					billedOrgId: yield* self.facetBilledOrgId(input.visitTicket),
				})
			}),
		)
	}

	storageSet(input: AppStorageInput & { key: string; value: unknown }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const storageId = self.assertAppOwnedStorageId(input.storageId)
				return yield* self.setValueWithEntitlement({
					storageId,
					key: input.key,
					value: input.value,
					billedOrgId: yield* self.facetBilledOrgId(input.visitTicket),
				})
			}),
		)
	}

	storageDelete(input: AppStorageInput & { key: string }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const storageId = self.assertAppOwnedStorageId(input.storageId)
				const billedOrgId = yield* self.facetBilledOrgId(input.visitTicket)
				return yield* legacy('getStorageRunner', () =>
					self.getStorageRunner(storageId, undefined, billedOrgId).deleteValue({
						key: input.key,
					}),
				)
			}),
		)
	}

	storageClear(input: AppStorageInput) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const storageId = self.assertAppOwnedStorageId(input.storageId)
				const billedOrgId = yield* self.facetBilledOrgId(input.visitTicket)
				return yield* legacy('getStorageRunner', () =>
					self
						.getStorageRunner(storageId, undefined, billedOrgId)
						.clearStorage(),
				)
			}),
		)
	}

	appRateLimit(input: {
		key?: unknown
		limit?: unknown
		windowSeconds?: unknown
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* checkPackageAppRateLimit({
					db: self.env.APP_DB,
					packageId: self.ctx.props.packageId,
					key: input?.key,
					limit: input?.limit,
					windowSeconds: input?.windowSeconds,
				})
			}),
		)
	}

	appSpendGet() {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* packageAppSpendGet({
					db: self.env.APP_DB,
					orgId: self.ctx.props.userId,
					packageId: self.ctx.props.packageId,
				})
			}),
		)
	}

	packageStorageGet(input: { packageId: string; key: string }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageStorageGetAs(null, input)
			}),
		)
	}

	packageStorageList(input: {
		packageId: string
		prefix?: string | null
		pageSize?: number
		startAfter?: string | null
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageStorageListAs(null, input)
			}),
		)
	}

	packageStorageSql(input: {
		packageId: string
		query: string
		params?: Array<unknown>
		writable?: boolean
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageStorageSqlAs(null, input)
			}),
		)
	}

	packageStorageSet(input: { packageId: string; key: string; value: unknown }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageStorageSetAs(null, input)
			}),
		)
	}

	packageStorageDelete(input: { packageId: string; key: string }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageStorageDeleteAs(null, input)
			}),
		)
	}

	packageStorageClear(input: { packageId: string }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageStorageClearAs(null, input)
			}),
		)
	}

	/**
	 * Bound `packageStorage()` call from the app wrapper's per-package
	 * binding (GHSA-5fv3). The bucket is the bound package's own; any
	 * `packageId` in `args` must match it.
	 */
	private packageStorageCallAs(
		boundPackageId: string,
		method: string,
		args: unknown,
		visitTicket?: string | null,
	) {
		const self = this
		return Effect.gen(function* () {
			const visit = yield* self.requireActingVisit(visitTicket)
			const packageAppVisitorUserId = visit?.visitor.userId ?? ''
			const payload = (
				args !== null && typeof args === 'object' && !Array.isArray(args)
					? args
					: {}
			) as Record<string, unknown>
			const packageId =
				typeof payload['packageId'] === 'string'
					? payload['packageId']
					: boundPackageId
			const input = { ...payload, packageId } as {
				packageId: string
				key: string
				value: unknown
				query: string
				params?: Array<unknown>
				writable?: boolean
				prefix?: string | null
				pageSize?: number
				startAfter?: string | null
				packageAppVisitorUserId?: string
				packageAppVisitorProfileId?: string
				billedOrgId?: OwnerId
			}
			input.packageAppVisitorUserId = packageAppVisitorUserId
			input.packageAppVisitorProfileId = visit?.credentialProfileId ?? undefined
			input.billedOrgId = visit?.billing?.orgId
			switch (method) {
				case 'packageStorageGet':
					return yield* self.packageStorageGetAs(boundPackageId, input)
				case 'packageStorageList':
					return yield* self.packageStorageListAs(boundPackageId, input)
				case 'packageStorageSql':
					return yield* self.packageStorageSqlAs(boundPackageId, input)
				case 'packageStorageSet':
					return yield* self.packageStorageSetAs(boundPackageId, input)
				case 'packageStorageDelete':
					return yield* self.packageStorageDeleteAs(boundPackageId, input)
				case 'packageStorageClear':
					return yield* self.packageStorageClearAs(boundPackageId, input)
				default:
					throw new Error('Unknown package storage operation.')
			}
		})
	}

	private packageStorageGetAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			key: string
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const self = this
		return Effect.gen(function* () {
			const packageId = self.resolvePackageStorageOwner(
				input.packageId,
				boundPackageId,
			)
			// Provenance-granted package: buckets intentionally bypass the app
			// namespace lock on raw storage* (assertAppOwnedStorageId).
			return yield* legacy('getStorageRunner', () =>
				self
					.getStorageRunner(
						buildPackageStorageId(packageId),
						input.packageAppVisitorUserId,
						input.billedOrgId,
						input.packageAppVisitorProfileId,
					)
					.getValue({
						key: input.key,
					}),
			)
		})
	}

	private packageStorageListAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const self = this
		return Effect.gen(function* () {
			const packageId = self.resolvePackageStorageOwner(
				input.packageId,
				boundPackageId,
			)
			return yield* legacy('getStorageRunner', () =>
				self
					.getStorageRunner(
						buildPackageStorageId(packageId),
						input.packageAppVisitorUserId,
						input.billedOrgId,
						input.packageAppVisitorProfileId,
					)
					.listValues({
						prefix: input.prefix,
						pageSize: input.pageSize,
						startAfter: input.startAfter,
					}),
			)
		})
	}

	private packageStorageSqlAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			query: string
			params?: Array<unknown>
			writable?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const self = this
		return Effect.gen(function* () {
			const packageId = self.resolvePackageStorageOwner(
				input.packageId,
				boundPackageId,
			)
			return yield* self.sqlQueryWithEntitlement({
				storageId: buildPackageStorageId(packageId),
				query: input.query,
				params: input.params,
				writable: input.writable ?? false,
				packageAppVisitorUserId: input.packageAppVisitorUserId,
				packageAppVisitorProfileId: input.packageAppVisitorProfileId,
				billedOrgId: input.billedOrgId,
			})
		})
	}

	private packageStorageSetAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			key: string
			value: unknown
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const self = this
		return Effect.gen(function* () {
			const packageId = self.resolvePackageStorageOwner(
				input.packageId,
				boundPackageId,
			)
			return yield* self.setValueWithEntitlement({
				storageId: buildPackageStorageId(packageId),
				key: input.key,
				value: input.value,
				packageAppVisitorUserId: input.packageAppVisitorUserId,
				packageAppVisitorProfileId: input.packageAppVisitorProfileId,
				billedOrgId: input.billedOrgId,
			})
		})
	}

	private packageStorageDeleteAs(
		boundPackageId: string | null,
		input: { packageId: string; key: string },
	) {
		const self = this
		return Effect.gen(function* () {
			const packageId = self.resolvePackageStorageOwner(
				input.packageId,
				boundPackageId,
			)
			return yield* legacy('getStorageRunner', () =>
				self.getStorageRunner(buildPackageStorageId(packageId)).deleteValue({
					key: input.key,
				}),
			)
		})
	}

	private packageStorageClearAs(
		boundPackageId: string | null,
		input: { packageId: string },
	) {
		const self = this
		return Effect.gen(function* () {
			const packageId = self.resolvePackageStorageOwner(
				input.packageId,
				boundPackageId,
			)
			return yield* legacy('getStorageRunner', () =>
				self.getStorageRunner(buildPackageStorageId(packageId)).clearStorage(),
			)
		})
	}

	authenticatedFetch(input: {
		providerName: string
		visitTicket?: string | null
		request: {
			url: string
			method?: string
			headers?: Record<string, string>
			body?: string
		}
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.runWithAuthority({
					callName: 'authenticatedFetch',
					storageId: self.ctx.props.packageId,
					visitTicket: input.visitTicket,
					run: (callerContext) =>
						Effect.gen(function* () {
							const authenticatedFetch = yield* legacy(
								'createAuthenticatedFetch',
								() =>
									createAuthenticatedFetch(
										createHostIntegrationAuthority({
											env: self.env,
											callerContext,
											packageStamp: attestedPackageStampFromCaller({
												storageContext: callerContext.storageContext,
											}).packageStamp,
										}),
										input.providerName,
									),
							)
							return yield* legacy('authenticatedFetch', () =>
								authenticatedFetch(input.request.url, {
									method: input.request.method,
									headers: input.request.headers,
									body: input.request.body,
								}),
							)
						}),
				})
			}),
		)
	}

	private resolvePackageSecretMount(input: {
		alias: string
		boundPackageId: string | null
		visitTicket: string | null | undefined
		access?: 'presence' | 'value'
	}) {
		const self = this
		return Effect.gen(function* () {
			const packageId = self.resolvePackageSecretAuthorityPackageId(
				input.boundPackageId,
			)
			return yield* self.runWithAuthority({
				callName: 'packageSecret',
				storageId: self.ctx.props.packageId,
				visitTicket: input.visitTicket,
				run: (callerContext) =>
					legacy('resolveCredential', () =>
						resolveCredential({
							env: self.env,
							orgId: ownerIdFromCaller(callerContext),
							actor: callerContext.request,
							packageStamp: attestedPackageStamp(packageId),
							baseUrl: callerContext.baseUrl,
							runContextPackageId: self.ctx.props.packageId,
							credential: {
								use: 'package-secret-mount',
								alias: input.alias,
								callerContext,
								...(input.access ? { access: input.access } : {}),
							},
						}),
					),
			})
		})
	}

	/** Run-package secrets only; caller-supplied ids are ignored (GHSA-5fv3). */
	packageSecretGet(input: { alias: string; visitTicket?: string | null }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageSecretGetAs(
					null,
					String(input?.alias ?? ''),
					input?.visitTicket,
				)
			}),
		)
	}

	private packageSecretGetAs(
		boundPackageId: string | null,
		alias: string,
		visitTicket: string | null | undefined,
	) {
		const self = this
		return Effect.gen(function* () {
			const input = { alias }
			if (isKodyDevMockSecrets(self.env)) {
				return { value: buildKodyDevMockSecret(alias) }
			}
			const resolved = yield* self.resolvePackageSecretMount({
				alias,
				boundPackageId,
				visitTicket,
			})
			// Opaque placeholder string only — never track or return plaintext.
			let value = resolved.ref
			if (
				resolved.scope === 'package' &&
				resolved.packageId &&
				self.ctx.props.packageSecretRefKey
			) {
				const issued = yield* legacy('issuePackageSecretRef', () =>
					issuePackageSecretRef({
						refKey: self.ctx.props.packageSecretRefKey,
						packageId: resolved.packageId,
						alias: resolved.alias ?? input.alias,
					}),
				)
				value = buildSecretPlaceholder({
					name: resolved.name,
					scope: 'package',
					ref: issued,
				})
			}
			return { value }
		})
	}

	/** Run-package secrets only; caller-supplied ids are ignored (GHSA-5fv3). */
	packageSecretHas(input: { alias: string; visitTicket?: string | null }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageSecretHasAs(
					null,
					String(input?.alias ?? ''),
					input?.visitTicket,
				)
			}),
		)
	}

	private packageSecretHasAs(
		boundPackageId: string | null,
		alias: string,
		visitTicket: string | null | undefined,
	) {
		const self = this
		return Effect.gen(function* () {
			if (isKodyDevMockSecrets(self.env)) return { has: true }
			return yield* self
				.resolvePackageSecretMount({
					alias,
					boundPackageId,
					visitTicket,
					access: 'presence',
				})
				.pipe(
					Effect.as({ has: true }),
					Effect.catchCause((cause) =>
						isPackageSecretAccessUnavailableError(squashCause(cause))
							? Effect.succeed({ has: false })
							: Effect.failCause(cause),
					),
				)
		})
	}

	realtimeEmit(input: { sessionId: string; data: unknown }) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self
					.getRealtimeSessionRpc()
					.emit(input.sessionId, input.data)
			}),
		)
	}

	realtimeBroadcast(input: {
		data: unknown
		topic?: string | null
		facet?: string | null
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.getRealtimeSessionRpc().broadcast(input)
			}),
		)
	}

	realtimeListSessions(input?: {
		topic?: string | null
		facet?: string | null
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.getRealtimeSessionRpc().listSessions(input)
			}),
		)
	}

	realtimeDisconnect(input: {
		sessionId: string
		code?: number | null
		reason?: string | null
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.getRealtimeSessionRpc().disconnect(input.sessionId, {
					code: input.code ?? undefined,
					reason: input.reason ?? undefined,
				})
			}),
		)
	}

	workflowCreate(input: unknown, visitTicket?: string | null) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.runWithAuthority({
					callName: 'workflowCreate',
					storageId: null,
					visitTicket,
					run: (callerContext) =>
						Effect.gen(function* () {
							const { request } = callerContext
							if (!request) {
								throw new Error('workflows.create requires a package app user.')
							}
							return yield* createDynamicCallableWorkflow({
								env: self.env,
								userId: self.ctx.props.userId,
								userEmail: entitlementEmailForOwner(
									callerContext,
									self.ctx.props.userId,
								),
								packageContext: {
									packageId: self.ctx.props.packageId,
									kodyId: self.ctx.props.kodyId,
									sourceId: self.ctx.props.sourceId,
								},
								body: input as PackageWorkflowCreateInput,
								lineage: requestLineage(request),
							})
						}),
				})
			}),
		)
	}

	packageEventDispatch(
		input: Record<string, unknown>,
		visitTicket?: string | null,
	) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.packageEventDispatchAs(null, input, visitTicket)
			}),
		)
	}

	/**
	 * events.dispatch from app code: as the bound package when a stamped
	 * module calls through its binding (GHSA-5fv3), else as the app package.
	 * Same dispatch path as every other surface (`createRunPackageEventTools`).
	 */
	private packageEventDispatchAs(
		boundPackageId: string | null,
		input: unknown,
		visitTicket?: string | null,
	) {
		const self = this
		return Effect.gen(function* () {
			return yield* self.runWithAuthority({
				callName: 'packageEventDispatch',
				storageId: self.ctx.props.packageId,
				visitTicket,
				run: (callerContext) =>
					Effect.gen(function* () {
						// Avoid a top-level package-app -> package-invocations cycle during
						// worker startup. Do not cache: a warm isolate would reuse the
						// first visitor's caller.
						const { createRunPackageEventTools } = yield* legacy(
							'import',
							() => import('#worker/package-invocations/service.ts'),
						)
						return yield* legacy('createRunPackageEventTools', () =>
							createRunPackageEventTools({
								env: self.env,
								baseUrl: self.ctx.props.baseUrl,
								callerContext,
								runPackageContext: {
									packageId: self.ctx.props.packageId,
									kodyId: self.ctx.props.kodyId,
									sourceId: self.ctx.props.sourceId,
								},
								loadedPackageIds: new Set(
									self.ctx.props.packageStorageGrantIds,
								),
								parentRunRecord: null,
								packageInvokeDepth: 0,
							}).dispatch(
								(input ?? {}) as Record<string, unknown>,
								boundPackageId,
							),
						)
					}),
			})
		})
	}

	private grantScope(): PackageAppVisitorGrantScope | null {
		const { orgSlug, kodyId } = this.ctx.props
		return orgSlug ? { orgSlug, kodyId } : null
	}

	/**
	 * Credential client tools acting as one package (GHSA-5fv3): the package
	 * `packageBoundCall` bound after its capability check, or the app package
	 * for the public bridge. A sandbox-named package id never selects another
	 * package's needs or bound Keys. `opener` says who new handles act as;
	 * handles already open carry their own authority.
	 */
	private getCredentialClientTools(
		boundPackageId: string | null,
		opener:
			| { mode: 'handle' }
			| { mode: 'runs-as'; callerContext: McpCallerContext }
			| {
					mode: 'visitor-need'
					needKey: string
					executorNeed: boolean
			  },
		visitTicket: string | null | undefined,
	) {
		const self = this
		return Effect.gen(function* () {
			// The full ticket: its binding scopes handles to this request, and only
			// an executor need below reads an outside-org visitor from it.
			const visit = yield* self.requireVisit(visitTicket)
			const owner = boundPackageId ?? self.ctx.props.packageId
			const binding = self.credentialBindingFor(visit)
			const cacheKey = JSON.stringify([
				owner,
				binding,
				opener.mode,
				opener.mode === 'visitor-need'
					? [opener.needKey, opener.executorNeed]
					: opener.mode === 'runs-as'
						? (opener.callerContext.user?.userId ?? null)
						: null,
			])
			const cached = self.credentialClientTools.get(cacheKey)
			if (cached) return yield* legacy('cached', () => cached)
			const tools = runEdge(
				Effect.gen(function* () {
					const visitorContext = yield* self.createCallerContext(
						null,
						visitTicket,
					)
					const callerContext =
						opener.mode === 'runs-as' ? opener.callerContext : visitorContext
					// An outside-org visitor's handles resolve only through their own
					// grant, so every opener names them for executor-need handles.
					const visitorCredentialRequest =
						(opener.mode === 'visitor-need' && opener.executorNeed) ||
						visit?.executorOnly
							? yield* createPackageAppVisitorCredentialRequest({
									db: self.env.APP_DB,
									orgId: self.ctx.props.userId,
									callerRequest: callerContext.request,
									visitor: visit?.visitor ?? null,
								})
							: visitorContext.request
					let runNeedEntries: ReturnType<
						typeof loadRunCredentialNeedEntries
					> | null = null
					const loadRunNeedEntries = () =>
						(runNeedEntries ??= loadRunCredentialNeedEntries({
							env: self.env,
							orgId: self.ctx.props.userId,
							packageIds: [self.ctx.props.packageId],
							request: callerContext.request,
						}))
					return createCredentialClientKodyTools({
						env: self.env,
						callerContext,
						options: {
							binding,
							resolvePackageId: (requested) =>
								Promise.resolve(
									resolveCallerCredentialPackageId({
										requested,
										callerPackageId: owner,
									}),
								),
							// Needs load for anonymous visitors too: an opted-in need is the
							// only way they reach a credential.
							runNeeds: () =>
								loadRunNeedEntries().then((loaded) => loaded.needs),
							// The app package is the entry: a bound dependency's need reads
							// the app's mappings.
							runEntries: () =>
								loadRunNeedEntries().then((loaded) => loaded.entries),
							packageAppAuthority: createPackageAppCredentialAuthority({
								env: self.env,
								scope: self.authorityScope(),
								grantScope: self.grantScope(),
								visitorRequest: visitorCredentialRequest ?? null,
								issue:
									opener.mode === 'runs-as'
										? { runsAs: true }
										: opener.mode === 'visitor-need'
											? { visitorNeed: opener.needKey }
											: null,
								waitUntil: (promise) => self.ctx.waitUntil(promise),
							}),
							waitUntil: (promise) => {
								self.ctx.waitUntil(promise)
							},
						},
					})
				}),
			)
			self.credentialClientTools.set(cacheKey, tools)
			return yield* legacy('tools', () => tools)
		})
	}

	credentialClientCall(input: {
		name: string
		args?: unknown
		visitTicket?: string | null
	}) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				return yield* self.credentialClientCallAs(
					null,
					input,
					input.visitTicket,
				)
			}),
		)
	}

	private credentialClientCallAs(
		boundPackageId: string | null,
		input: { name: string; args?: unknown },
		visitTicket?: string | null,
	) {
		const self = this
		return Effect.gen(function* () {
			const name = String(input.name ?? '').trim()
			const allowed = new Set<string>(Object.values(credentialClientToolNames))
			if (!allowed.has(name)) {
				throw new Error(`Unknown credential client tool "${name}".`)
			}
			const args =
				input.args !== null &&
				typeof input.args === 'object' &&
				!Array.isArray(input.args)
					? (input.args as Record<string, unknown>)
					: {}
			const callTool = Effect.fnUntraced(function* (
				tools: AdditionalKodyTools,
				toolArgs: unknown,
			) {
				const tool = tools[name]
				if (typeof tool !== 'function') {
					return yield* Effect.fail(
						new Error(`Credential client tool "${name}" is not available.`),
					)
				}
				return yield* legacy('tool', () => tool(toolArgs))
			})
			if (name === credentialClientToolNames.open && 'visitorNeed' in args) {
				return yield* self.openVisitorCredential(
					boundPackageId,
					args,
					callTool,
					visitTicket,
				)
			}
			const opens =
				name === credentialClientToolNames.open ||
				name === credentialClientToolNames.openAll ||
				name === credentialClientToolNames.check
			// Executor needs never resolve from the runs-as path. Refuse before
			// runWithAuthority, which would otherwise hand back the publisher's
			// credential.
			if (
				opens &&
				typeof args.key === 'string' &&
				(yield* self.publishedCredentialSupplier(
					args.key.trim(),
					visitTicket,
				)) === 'executor'
			) {
				const key = args.key.trim()
				throw new CredentialClientError({
					code: 'credential_denied',
					message: `Credential need "${key}" is supplied by each app visitor; use credential.visitor("${key}")`,
					retryWith: [],
				})
			}
			if (!opens) {
				// Sign, call, and refresh use an open handle, which carries who it
				// acts as.
				return yield* callTool(
					yield* self.getCredentialClientTools(
						boundPackageId,
						{ mode: 'handle' },
						visitTicket,
					),
					args,
				)
			}
			return yield* self.runWithAuthority({
				callName: `credential:${name}`,
				storageId: null,
				visitTicket,
				run: (callerContext) =>
					Effect.gen(function* () {
						if (args.name !== undefined && args.name !== null) {
							// The runs-as person's credentials are capped to declared needs.
							throw self.capabilityNotDeclared(
								'credential.named',
								boundPackageId,
							)
						}
						return yield* callTool(
							yield* self.getCredentialClientTools(
								boundPackageId,
								{ mode: 'runs-as', callerContext },
								visitTicket,
							),
							args,
						)
					}),
			})
		})
	}

	/**
	 * `credential.visitor(need)`: the visitor's own credential for a declared
	 * `kody.app.visitorNeeds` credential need, while their consent covers it.
	 * Never falls back to the runs-as person.
	 */
	private openVisitorCredential(
		boundPackageId: string | null,
		args: Record<string, unknown>,
		callTool: (
			tools: AdditionalKodyTools,
			toolArgs: unknown,
		) => Effect.Effect<unknown, unknown>,
		visitTicket: string | null | undefined,
	) {
		const self = this
		return Effect.gen(function* () {
			const key =
				typeof args.visitorNeed === 'string' ? args.visitorNeed.trim() : ''
			const directSupplier =
				yield* self.assertVisitorCredentialIsExecutorSupplied(key, visitTicket)
			if (directSupplier === 'executor') {
				yield* self.visitorConsentCallerContext(key, visitTicket, {
					executorNeed: true,
				})
				return yield* callTool(
					yield* self.getCredentialClientTools(
						boundPackageId,
						{
							mode: 'visitor-need',
							needKey: key,
							executorNeed: true,
						},
						visitTicket,
					),
					{ key },
				)
			}
			const need = Object.hasOwn(self.ctx.props.visitorNeeds, key)
				? self.ctx.props.visitorNeeds[key]
				: undefined
			if (!need?.credential) {
				throw new PackageAppVisitorConsentError(
					`"${key}" is not a credential need this app declares in kody.app.visitorNeeds.`,
				)
			}
			const supplier = yield* self.assertVisitorCredentialIsExecutorSupplied(
				need.credential,
				visitTicket,
			)
			const scopeNeed = supplier === 'executor' ? need.credential : key
			yield* self.visitorConsentCallerContext(scopeNeed, visitTicket, {
				executorNeed: supplier === 'executor',
			})
			return yield* callTool(
				yield* self.getCredentialClientTools(
					boundPackageId,
					{
						mode: 'visitor-need',
						needKey: scopeNeed,
						executorNeed: supplier === 'executor',
					},
					visitTicket,
				),
				{ key: need.credential },
			)
		})
	}

	private publishedCredentialSupplier(
		credentialKey: string,
		visitTicket: string | null | undefined,
	): Effect.Effect<'publisher' | 'executor' | null, unknown> {
		const self = this
		return Effect.gen(function* () {
			const callerContext = yield* self.createCallerContext(null, visitTicket)
			const source = yield* legacy('getEntitySourceById', () =>
				getEntitySourceById(self.env.APP_DB, self.ctx.props.sourceId),
			)
			const needs = yield* legacy('loadPublishedCredentialNeeds', () =>
				loadPublishedCredentialNeeds({
					env: self.env,
					userId: self.ctx.props.userId,
					sourceId: self.ctx.props.sourceId,
					// The needs of the commit the app runs, not one held for approval.
					source: source ? toUnheldSourceView(source) : null,
					request: callerContext.request,
				}),
			)
			return needs.find((need) => need.key === credentialKey)?.supplier ?? null
		})
	}

	private assertVisitorCredentialIsExecutorSupplied(
		credentialKey: string,
		visitTicket: string | null | undefined,
	): Effect.Effect<'publisher' | 'executor' | null, unknown> {
		const self = this
		return Effect.gen(function* () {
			const supplier = yield* self.publishedCredentialSupplier(
				credentialKey,
				visitTicket,
			)
			if (supplier !== 'publisher') return supplier
			throw new PackageAppVisitorConsentError(
				`Credential need "${credentialKey}" is supplied by the publisher; use credential("${credentialKey}")`,
			)
		})
	}
}

type PackageAppWorkerOptions = Parameters<Env['APP_LOADER']['load']>[0]

/**
 * Request-independent part of a package app worker build: modules, compat
 * settings, plain env values, and the props the request-bound bindings carry.
 * The loopback bindings themselves (`KODY_RUNTIME` and the `KodyFetchGateway`
 * globalOutbound) are request-bound I/O objects, so they are minted per
 * request by `materializePackageAppWorkerOptions` instead of being cached.
 * Permanent: a platform compatibility setting, not a legacy path.
 */
type PackageAppWorkerTemplate = {
	options: Omit<PackageAppWorkerOptions, 'env' | 'globalOutbound'> & {
		env: Record<string, unknown>
	}
	bridgeProps: PackageAppRuntimeBridgeProps
	gatewayProps: FetchGatewayProps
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
	return {
		...template.options,
		env: {
			...template.options.env,
			[packageAppRuntimeBindingName]: requireLocalPackageAppRuntimeBridge()({
				props: bridgeProps,
			}),
		},
		globalOutbound: workerExports?.KodyFetchGateway
			? workerExports.KodyFetchGateway({ props: gatewayProps })
			: null,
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

export const createPackageAppWorkerId = Effect.fn(
	'package-app.createPackageAppWorkerId',
)(function* (input: {
	cacheKey: string
	workerOptions: Pick<
		PackageAppWorkerOptions,
		'modules' | 'compatibilityDate' | 'compatibilityFlags' | 'mainModule'
	>
}) {
	// Typed modules (`data`, `wasm`, ...) hash by their tagged bytes so every
	// package app keeps a stable loader id. Returning null here would push the
	// app onto `APP_LOADER.load()`, one billed Dynamic Worker per request.
	const moduleEntries = yield* Effect.forEach(
		Object.entries(input.workerOptions.modules ?? {}),
		([modulePath, moduleValue]) =>
			typeof moduleValue === 'string'
				? Effect.succeed([modulePath, moduleValue] as const)
				: legacy('sha256Hex', () =>
						sha256Hex(
							workerLoaderModuleBytes(moduleValue as WorkerLoaderModule),
						),
					).pipe(
						Effect.map((digest) => [modulePath, `sha256:${digest}`] as const),
					),
		{ concurrency: 'unbounded' },
	)
	const sortedModuleEntries = [...moduleEntries].sort(([left], [right]) =>
		left.localeCompare(right),
	)
	const digest = yield* outbound(
		'package_app.worker_id_digest',
		() =>
			crypto.subtle.digest(
				'SHA-256',
				new TextEncoder().encode(
					JSON.stringify([
						'package-app-worker@v1',
						input.cacheKey,
						input.workerOptions.compatibilityDate ?? null,
						input.workerOptions.compatibilityFlags ?? [],
						input.workerOptions.mainModule,
						sortedModuleEntries,
					]),
				),
			),
		{ timeout: Duration.seconds(30) },
	)
	const hash = btoa(String.fromCharCode(...new Uint8Array(digest)))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '')
	return `package-app-${hash.slice(0, 43)}`
})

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
	])
}

/**
 * The visitor a package app acts as. An anonymous visitor (no request
 * context) is null; `servingUsername` then names the owning org's slug.
 */
/** The visitor's own account row, for their identity in a visit. */
const loadPackageAppVisitorPerson = Effect.fnUntraced(function* (
	db: D1Database,
	visitor: RuntimePackageAppVisitor,
) {
	const row = yield* d1('package_app.load_visitor_person', () =>
		db
			.prepare(
				`SELECT email, username, display_name, personal_org_id FROM users
			 WHERE stable_user_id = ?
			   AND suspended_at IS NULL
			   AND deleting_at IS NULL${andLiveDeletedAtSql()}
			 LIMIT 1`,
			)
			.bind(visitor.userId)
			.first<{
				email: string | null
				username: string
				display_name: string | null
				personal_org_id: string | null
			}>(),
	)
	if (!row) return null
	return {
		email: row.email?.trim() || null,
		displayName:
			row.display_name?.trim() ||
			resolveDisplayName({ email: row.email ?? '', username: row.username }),
		personalOrgId: row.personal_org_id?.trim() || null,
	}
})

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
function identityOnlyOrgSlugOf(runtime: { servingUsername?: string }): string {
	return runtime.servingUsername ?? ''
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

const buildPackageAppPublicContext = Effect.fnUntraced(function* (input: {
	env: Env
	baseUrl: string
	savedPackage: { id: string; kodyId: string; name: string }
	runtime: {
		servingUsername?: string
		hostedOrigin?: string
		mount?: PackageAppMount
	}
}) {
	const username =
		input.runtime.servingUsername ??
		getUsernameFromPackageName(input.savedPackage.name)
	const cookiePrefix = yield* packageAppCookiePrefix(input.savedPackage.id)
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
			cookiePrefix,
		}
	}
	// Background/synthetic callers get the canonical hosted URL, the same one
	// non-app runs read in packageContext.
	const canonical = yield* legacy('resolveCanonicalPackageAppLocation', () =>
		resolveCanonicalPackageAppLocation({
			env: input.env,
			baseUrl: input.baseUrl,
			packageName: input.savedPackage.name,
		}),
	)
	return { ...canonical, cookiePrefix }
})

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

const resolvePersistablePackageSource = Effect.fnUntraced(function* (input: {
	env: Env
	userId: OwnerId
	source?: EntitySourceRow
	sourceId: string
}) {
	if (input.source?.user_id === input.userId && input.source.repo_id) {
		return input.source
	}
	const source = yield* legacy('getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, input.sourceId),
	)
	if (!source || source.user_id !== input.userId) {
		throw new Error(`Saved package source "${input.sourceId}" was not found.`)
	}
	return toServingSourceView(source)
})

const resolvePackageAppBundledArtifact = Effect.fnUntraced(function* (input: {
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
}) {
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
		const sourceFiles = yield* resolvePackageAppSourceFiles(input)
		assertPublishedSourceCanRebuildWithoutInstallingDeps({
			sourceFiles,
			bundleLabel: `Saved package app "${input.savedPackage.kodyId}"`,
		})
		return yield* legacy('buildKodyAppBundle', () =>
			buildKodyAppBundle({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceFiles,
				entryPoint: appEntry,
				rootPackageId: input.savedPackage.id,
				cacheKey: inMemoryCacheKey,
			}),
		)
	}
	const loadedArtifact = yield* loadPublishedBundleArtifactByIdentity({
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
	const servePublishedArtifact = (artifact: PublishedBundleArtifact) => ({
		mainModule: artifact.mainModule,
		modules: artifact.modules,
		dependencies: artifact.dependencies,
		dynamicDependencies: artifact.dynamicDependencies,
	})
	// A pre-fix bundle that inlines other packages may need one rebuild so
	// each package's fetch acts as that package (GHSA-5fv3-qv7j-rqf5).
	if (
		currentArtifact &&
		!(yield* isUnrepairablePreBindingArtifact(currentArtifact))
	) {
		return servePublishedArtifact(currentArtifact)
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
		return servePublishedArtifact(currentArtifact)
	}
	const sourceFiles = yield* resolvePackageAppSourceFiles(input)
	if (
		currentArtifact &&
		!(yield* publishedArtifactNeedsPackageBindingRebuild({
			artifact: currentArtifact,
			sourceFiles,
		}))
	) {
		return servePublishedArtifact(currentArtifact)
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
	const compiled = yield* legacy('buildKodyAppBundle', () =>
		buildKodyAppBundle({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			sourceFiles,
			entryPoint: rebuildAppEntry,
			rootPackageId: input.savedPackage.id,
			cacheKey: inMemoryCacheKey,
		}),
	)
	const persistableSource = yield* resolvePersistablePackageSource({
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
	yield* persistPublishedBundleArtifact({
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
		packageContext: {
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			sourceId: input.savedPackage.sourceId,
		},
	})
	return compiled
})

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

const resolvePackageAppSourceFiles = Effect.fnUntraced(function* (input: {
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
	const loadSourceFiles = input.loadSourceFiles
	return yield* legacy('input.loadSourceFiles', () => loadSourceFiles())
})

const buildPackageAppWorkerOptionsUncached = Effect.fnUntraced(function* (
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
	},
	/**
	 * The build cache key when this build is cached under a stable worker id;
	 * null for a one-off load.
	 */
	bindingCacheKey: string | null,
): Effect.fn.Return<PackageAppWorkerTemplate, unknown> {
	const publicContext = yield* buildPackageAppPublicContext(input)
	const manifest = resolvePackageAppManifest({
		manifest: input.manifest,
		source: input.source,
		sourceFiles: input.sourceFiles,
		savedPackage: input.savedPackage,
	})
	// Starts before the template read so the D1 allowance row overlaps it.
	const capabilityAllowanceFiber = yield* Effect.forkChild(
		(typeof input.env.APP_DB?.prepare === 'function'
			? loadPackageAppCapabilityAllowance(input.env.APP_DB, {
					packageId: input.savedPackage.id,
					publishedCommit: input.savedPackage.publishedCommit,
				})
			: Effect.succeed([] as Array<string>)
		).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = squashCause(cause)
					if (!/no such table/i.test(String(error))) {
						console.warn('package-app-capability-allowance-load-failed', error)
					}
					return [] as Array<string>
				}),
			),
		),
	)
	const published = yield* legacy('pushServerTiming', () =>
		pushServerTiming(input.serverTiming, 'appTemplate', () =>
			runEdge(
				readPublishedPackageAppWorkerTemplate({
					env: input.env,
					manifest,
					savedPackage: input.savedPackage,
				}),
			),
		),
	)
	const [bundled, clientArtifact, capabilityAllowance] = yield* Effect.all(
		[
			published?.bundled != null
				? Effect.succeed(published.bundled)
				: resolvePackageAppBundledArtifact({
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
			published && published.client !== undefined
				? Effect.succeed(published.client)
				: resolvePackageAppClientArtifact({
						env: input.env,
						userId: input.userId,
						manifest,
						savedPackage: input.savedPackage,
						loadSourceFiles: input.loadSourceFiles,
						sourceFiles: input.sourceFiles,
					}),
			Fiber.join(capabilityAllowanceFiber),
		],
		{ concurrency: 'unbounded' },
	)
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
	} = yield* legacy('hydrateKodyRuntimeModules', () =>
		hydrateKodyRuntimeModules({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			modules: bundled.modules,
		}),
	)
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
	const packageApps = yield* legacy('resolvePackageAppRunLocations', () =>
		resolvePackageAppRunLocations({
			env: input.env,
			baseUrl: input.baseUrl,
			packageIds: packageStorageGrantIds,
		}),
	)
	// Per-build capability for the trusted per-package bindings (GHSA-5fv3).
	// Embedded only in the wrapper's module scope and the bridge props. A
	// cached build derives it from its cache key so a rebuild after cache
	// expiry produces the same module text and worker id; a one-off build
	// gets a random one.
	const packageBindingToken = bindingCacheKey
		? yield* packageAppBindingTokenFor({
				secretStoreKey: input.env.SECRET_STORE_KEY,
				cacheKey: bindingCacheKey,
			})
		: createRandomPackageBindingToken()
	const modules = {
		...hydratedModules,
		[mainModule]: createPackageAppWorkerSource({
			mainModule: bundled.mainModule,
			packageBindingIds: packageStorageGrantIds,
			packageBindingToken,
			rewriteNullPackagesInvoke:
				yield* modulesContainUnboundPackagesInvokeAccess(hydratedModules),
			preloadMcpServerNames: modulesReferenceKodyMcp(bundled.modules),
			identityOnlyOrgSlug: identityOnlyOrgSlugOf(input.runtime),
			packageAppApexHostnames: listPackageAppOrigins({
				env: input.env,
			}).map((origin) => origin.hostname),
			packageAppCookiePrefix: publicContext.cookiePrefix,
			clockOffsetMs: kodyDevClockOffsetMs(input.env),
		}),
	}
	// The cached template is identity-free: no visitor, request context, or
	// credential binding. Those are minted per request and ride the visit
	// ticket so a shared isolate cannot reuse the first request's authority.
	const packageSecretRefKey = createPackageSecretRefKey()
	const visitAudience: PackageAppVisitAudience = {
		host: visitHostOf(publicContext.hostedUrl, input.baseUrl),
		packageId: input.savedPackage.id,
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
			scope: { orgId: input.userId, packageId: input.savedPackage.id },
			grantScope: visitorGrantScope,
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
	}
})

/**
 * The publish-time template (see `readPackageAppWorkerTemplate`) for the
 * served commit. Null when publish stored none (packages published before
 * templates), a read fails, or the stored bundle predates lexical package
 * `fetch`; the caller then resolves bundle and client the old way.
 */
const readPublishedPackageAppWorkerTemplate = Effect.fnUntraced(
	function* (input: {
		env: Env
		manifest: AuthoredPackageJson
		savedPackage: { sourceId: string; publishedCommit: string | null }
	}): Effect.fn.Return<
		{
			bundled: ReturnType<typeof servePublishedAppArtifact> | null
			client: { mainModule: string } | null | undefined
		} | null,
		unknown
	> {
		const publishedCommit = input.savedPackage.publishedCommit
		const appEntry = getPackageAppEntryPath(input.manifest)
		if (!publishedCommit || !appEntry) return null
		if (!hasPublishedRuntimeArtifacts(input.env)) return null
		return yield* Effect.gen(function* () {
			const parts = yield* readPackageAppWorkerTemplate({
				env: input.env,
				sourceId: input.savedPackage.sourceId,
				publishedCommit,
				appEntry,
				clientEntry: getPackageAppClientEntryPath(input.manifest),
			})
			const app =
				parts.app && !(yield* isUnrepairablePreBindingArtifact(parts.app))
					? servePublishedAppArtifact(parts.app)
					: null
			return { bundled: app, client: parts.client }
		}).pipe(
			Effect.catchCause((cause) => {
				const error = squashCause(cause)
				console.warn('package-app-template-read-failed', {
					sourceId: input.savedPackage.sourceId,
					error: error instanceof Error ? error.message : String(error),
				})
				return Effect.succeed(null)
			}),
		)
	},
)

function servePublishedAppArtifact(artifact: PublishedBundleArtifact) {
	return {
		mainModule: artifact.mainModule,
		modules: artifact.modules,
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

const urlOrigin = Option.liftThrowable((url: string) => new URL(url).origin)

function visitHostOf(hostedUrl: string, baseUrl: string) {
	return Option.getOrElse(
		Option.orElse(urlOrigin(hostedUrl), () => urlOrigin(baseUrl)),
		() => baseUrl,
	)
}

export const buildPackageAppWorker = Effect.fn(
	'package-app.buildPackageAppWorker',
)(function* (input: {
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
	}
	/** LOADER mint surface. HTTP serve is `app_fetch`; realtime passes `app_realtime`. */
	surface?: 'app_fetch' | 'app_realtime'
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
	yield* legacy('pushServerTiming', () =>
		pushServerTiming(input.serverTiming, 'usageGate', () =>
			runEdge(
				Effect.gen(function* () {
					yield* gatePackageAppUsage({
						env: input.env,
						ownerId: billedOrgId,
						actorId: request?.actor?.userId ?? null,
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
				}),
			),
		),
	)
	return yield* legacy('pushServerTiming', () =>
		pushServerTiming(input.serverTiming, 'appLoader', () =>
			runEdge(
				Effect.gen(function* () {
					const publicContext = yield* buildPackageAppPublicContext(input)
					const { orgSlug, visitor } = packageAppVisitorOf(
						input.runtime.callerContext,
						input.runtime.servingUsername,
					)
					const visitorGrant =
						visitor && orgSlug
							? yield* legacy('pushServerTiming', () =>
									pushServerTiming(input.serverTiming, 'visitorGrant', () =>
										findLivePackageAppOauthGrant({
											db: input.env.APP_DB,
											personId: visitor.userId,
											orgUsername: orgSlug.toLowerCase(),
											kodyId: input.savedPackage.kodyId,
										}).catch((error: unknown) => {
											console.warn(
												'package-app-visitor-grant-lookup-failed',
												error,
											)
											return null
										}),
									),
								)
							: null
					if (visitorGrant) {
						yield* legacy('notePackageAppOauthGrantUse', () =>
							notePackageAppOauthGrantUse({
								db: input.env.APP_DB,
								grant: visitorGrant,
							}),
						)
					}
					const requestVisit = yield* createPackageAppRequestVisit({
						env: input.env,
						visitor,
						owner: {
							userId: input.userId,
							orgSlug,
							email: input.runtime.callerContext.user?.email ?? '',
							displayName:
								input.runtime.callerContext.user?.displayName ??
								`package:${input.savedPackage.id}`,
						},
						audience: {
							host: visitHostOf(publicContext.hostedUrl, input.baseUrl),
							packageId: input.savedPackage.id,
							kodyId: input.savedPackage.kodyId,
							sourceId: input.savedPackage.sourceId,
							publishedCommit: input.savedPackage.publishedCommit,
						},
						request: input.runtime.callerContext.request ?? null,
						grantId:
							visitorGrant?.id ?? input.runtime.executorVisit?.grantId ?? null,
						scopes: visitorGrant?.scopes ??
							input.runtime.executorVisit?.scopes ?? ['profile'],
						executorVisitor: input.runtime.executorVisit?.visitor ?? null,
					})
					const cacheKey = createPackageAppWorkerCacheKey({
						userId: input.userId,
						orgSlug: input.runtime.servingUsername ?? null,
						packageId: input.savedPackage.id,
						kodyId: input.savedPackage.kodyId,
						sourceId: input.savedPackage.sourceId,
						publishedCommit: input.savedPackage.publishedCommit,
						baseUrl: input.baseUrl,
						...publicContext,
					})
					const surface = input.surface ?? 'app_fetch'
					if (!cacheKey) {
						return {
							stub: input.env.APP_LOADER.load(
								materializePackageAppWorkerOptions(
									yield* buildPackageAppWorkerOptionsUncached(input, null),
									requestVisit,
								),
							),
							entrypointName: packageAppEntrypointName,
							visit: requestVisit,
						}
					}
					let builtHere = false
					const build = yield* legacy(
						'packageAppWorkerOptionsCache.getOrCreate',
						() =>
							packageAppWorkerOptionsCache.getOrCreate({
								cacheKey,
								create: () =>
									runEdge(
										Effect.gen(function* () {
											builtHere = true
											const template =
												yield* buildPackageAppWorkerOptionsUncached(
													input,
													cacheKey,
												)
											return {
												workerId: yield* createPackageAppWorkerId({
													cacheKey,
													workerOptions: template.options,
												}),
												template,
											}
										}),
									),
							}),
					)
					yield* assertWorkerModulesWasmAllowed(
						input.env,
						build.template.options.modules,
					)
					// Acquire the request-bound stub before claiming the day. A failed
					// `APP_LOADER.get()` must not persist a (day, workerId) that a retry
					// would then skip without a `dynamic_worker_day` event. The loopback
					// bindings are minted in this request: the loader may (re)load the
					// isolate from any request that reuses the cached build.
					// Cold-start markers: whether this request built the worker options, and
					// whether the loader ran the factory (a new isolate for this worker id).
					input.serverTiming?.push({
						name: 'appBuild',
						durationMs: 0,
						desc: builtHere ? 'built' : 'cached',
					})
					// Sampled CPU for Activity rides a tail on the isolate. Gated like the
					// execute tail: local workerd reports zero CPU. The tail changes the
					// WorkerCode, so it gets its own loader id; billing keeps build.workerId.
					const usageTailProps = packageAppUsageTailProps({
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
					const stub = loaderId
						? input.env.APP_LOADER.get(loaderId, () => {
								input.serverTiming?.push({
									name: 'appIsolate',
									durationMs: 0,
									desc: 'new',
								})
								return materializePackageAppWorkerOptions(
									build.template,
									requestVisit,
									usageTailProps
										? [createPackageAppUsageTail(usageTailProps)]
										: null,
								)
							})
						: loadPackageAppWithoutWorkerId({
								env: input.env,
								packageId: input.savedPackage.id,
								workerOptions: materializePackageAppWorkerOptions(
									build.template,
									requestVisit,
								),
							})
					if (build.workerId) {
						schedulePackageAppUniqueWorkerDay({
							env: input.env,
							userId: input.userId,
							workerId: build.workerId,
							surface,
							packageId: input.savedPackage.id,
							packageAppVisitorUserId:
								visitor?.userId ??
								input.runtime.callerContext.user?.userId ??
								'',
							packageAppVisitorProfileId: visitor?.profile?.id,
							connectionKey: usageConnectionKey(
								input.runtime.callerContext.request,
							),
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
					}
				}),
			),
		),
	)
})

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
export const createPackageAppCallerContext = Effect.fn(
	'package-app.createPackageAppCallerContext',
)(function* (input: {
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
})
