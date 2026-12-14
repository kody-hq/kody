import { AsyncLocalStorage } from 'node:async_hooks'
import { isPackagePreviewRunnable } from '#worker/package-previews/prod-review.ts'
import { getLiveOrgMembership } from '#worker/orgs/org-members-list.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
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
	isKodyDevStack,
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
	packageAppDispatchTimingHeader,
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
	resolveRelativeUrl,
} from '#mcp/execute-modules/kody-runtime-utils.ts'
import { normalizeProviderKey } from '@kody-internal/shared/url-hosts.ts'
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
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	type FetchGatewayProps,
	outboundFetchTimeoutMs,
	runKodyGatewayFetch,
} from '#mcp/fetch-gateway.ts'
import { buildPackageStorageId } from '#worker/storage-ids.ts'
import {
	getActivePackagePreview,
	recordPreviewRun,
	registerActivePreviewStorage,
} from '#worker/package-previews/repo.ts'
import {
	type PackagePreviewRuntimeIdentity,
	previewRuntimeStorageId,
	previewStoragePrefix,
} from '#worker/package-previews/runtime-identity.ts'
import {
	fetchPackagePreviewMock,
	type SealedPackagePreviewMocks,
} from '#worker/package-previews/mock-outbound.ts'
import {
	loadPackageAppProfileGrantNeeds,
	readOnlyPackageStorageIdsOf,
} from '#worker/package-runtime/package-app-profile.ts'
import {
	assertPackageStorageReadOnlySql,
	createPackageStorageAccessDeniedMessage,
	createPackageStorageOwnerOnlyMessage,
	isReadOnlyPackageStorageCall,
	packageStorageReadOnlyWriteMessage,
	createStorageBytesEntitlementRunCache,
	writeStorageWithinEntitlement,
	writeStorageSqlBatchWithinEntitlement,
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
	recordServerTimingPhase,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import { createDynamicWorkerCompatibilityOptions } from '#worker/dynamic-worker-compatibility.ts'
import { packageRealtimeSessionRpc } from './realtime-session.ts'
import {
	gatePackageAppUsage,
	type PackageAppUsageRead,
} from './package-app-usage-breaker.ts'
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
	savedCredentialNeeds,
	type CredentialNeed,
} from '#worker/credentials/credential-needs.ts'
import {
	createCredentialClientRuntimeSource,
	credentialClientToolNames,
} from '#worker/mcp/execute-modules/credential-client-source.ts'
import {
	createCredentialClientKodyTools,
	resolveCallerCredentialPackageId,
} from '#worker/mcp/credential-client-tools.ts'
import type { AdditionalKodyTools } from '#worker/mcp/runtime-helper-manifest.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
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
import { loadPackageAppSpendCached } from '#worker/package-runtime/package-app-spend.ts'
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
	settlePackageAppVisitWork,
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
	prewarmPackageAppRunsAs,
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
import {
	createGatewayResponseUnwrapSource,
	gatewayErrorResponse,
} from '#mcp/sandbox-rpc-outcome.ts'
import {
	createRandomPackageBindingToken,
	packageAppBindingTokenFor,
} from './package-app-binding-token.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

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
	'packageRuntimeVisitWork',
	'packageSecretGet',
	'packageSecretHas',
	'packageStorageClear',
	'packageStorageDelete',
	'packageStorageGet',
	'packageStorageList',
	'packageStorageSet',
	'packageStorageSql',
	'packageStorageSqlBatch',
	'realtimeBroadcast',
	'realtimeDisconnect',
	'realtimeEmit',
	'realtimeListSessions',
	'storageClear',
	'storageDelete',
	'storageGet',
	'storageList',
	'storageSet',
	'storageSql',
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

/** A credential client result refused because the app's profile lacks it. */
export function isProfileDeniedCredentialResult(result: unknown) {
	if (!result || typeof result !== 'object' || !('ok' in result)) return false
	if (result.ok !== false || !('error' in result)) return false
	const error = result.error
	return (
		error !== null &&
		typeof error === 'object' &&
		'profileDenied' in error &&
		error.profileDenied === true
	)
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

type PackageAppRuntimeBridgeProps = {
	baseUrl: string
	anonymousPreviewShare?: boolean
	preview?: PackagePreviewRuntimeIdentity
	previewMocks?: SealedPackagePreviewMocks
	previewMockIntegrationApiBaseUrls?: Readonly<Record<string, string>>
	previewCredentialNeeds?: ReadonlyArray<CredentialNeed>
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
	 * Granted buckets this app version may only read: its recorded app grant
	 * holds `package:read` without `package:write` (the app entry graph only
	 * uses `readOnlyPackageStorage()`). Every write to them is rejected, from
	 * any handle.
	 */
	readOnlyPackageStorageIds?: Array<string>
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

type PackageAppStorageTiming = { bridgeToDoMs: number; doReadMs: number }
const packageAppStorageTiming = new AsyncLocalStorage<{
	timing?: PackageAppStorageTiming
}>()
const packageAppLimiterTiming = new AsyncLocalStorage<{
	lease?: 'hit' | 'miss'
}>()

/** Keep the Worker RPC surface separate from the in-process implementation. */
export class PackageAppRuntimeBridgeRpc extends WorkerEntrypoint<
	Env,
	PackageAppRuntimeBridgeProps
> {
	#bridge = new PackageAppRuntimeBridge(this.ctx, this.env)

	settle(method: string, args: Array<unknown>, measure?: boolean | 'limiter') {
		return this.#bridge.settle(method, args, measure)
	}

	fetch(request: Request) {
		return this.#bridge.fetchPreviewMock(request)
	}
}

export class PackageAppRuntimeBridge {
	private readonly ctx: ExecutionContext<PackageAppRuntimeBridgeProps>
	private readonly env: Env

	constructor(ctx: ExecutionContext, env: Env) {
		this.ctx = ctx as ExecutionContext<PackageAppRuntimeBridgeProps>
		this.env = env
	}

	private readonly credentialClientTools = new Map<
		string,
		Promise<AdditionalKodyTools>
	>()
	private readonly secretRedactor: ExecutionSecretRedactor =
		createExecutionSecretRedactor()

	private assertPreviewActive(preview: PackagePreviewRuntimeIdentity) {
		return requirePackageAppPreview({
			env: this.env,
			userId: this.ctx.props.userId,
			preview,
			savedPackage: {
				id: this.ctx.props.packageId,
				sourceId: this.ctx.props.sourceId,
				publishedCommit: this.ctx.props.publishedCommit,
			},
		})
	}

	async fetchPreviewMock(request: Request) {
		const { preview, previewMocks } = this.ctx.props
		try {
			if (
				this.ctx.props.anonymousPreviewShare ||
				!preview ||
				preview.target === 'prod'
			)
				throw new Error('Mock preview runtime is unavailable.')
			await this.assertPreviewActive(preview)
			return await fetchPackagePreviewMock({
				loader: this.env.APP_LOADER,
				preview,
				mocks: previewMocks,
				request,
			})
		} catch (error) {
			return gatewayErrorResponse(error)
		}
	}

	/**
	 * Sandbox entry for the allowlisted bridge methods. A rejection comes back
	 * as a value the sandbox rethrows, so expected denials do not cross RPC as
	 * workerd uncaught exceptions (#4534). Same authority as calling the
	 * method directly.
	 */
	async settle(
		method: string,
		args: Array<unknown>,
		measure?: boolean | 'limiter',
	): Promise<
		| {
				ok: true
				value: unknown
				storageTiming?: PackageAppStorageTiming
				limiterLease?: 'hit' | 'miss'
		  }
		| { ok: false; error: unknown }
	> {
		if (!isPackageAppSandboxBridgeMethod(method)) {
			return {
				ok: false,
				error: new Error(`Unknown package app bridge method "${method}".`),
			}
		}
		try {
			const preview = this.ctx.props.preview
			if (preview) {
				await this.assertPreviewActive(preview)
				args = Array.isArray(args) ? args : []
				if (
					method === 'packageRuntimeRunStart' ||
					method === 'packageRuntimeRunFinish'
				) {
					if (
						typeof args[1] !== 'string' ||
						!(await timingSafeEqualString(
							args[1],
							this.ctx.props.packageBindingToken,
						))
					)
						throw new Error('Package binding capability is invalid.')
					const run = args[0] as {
						surface?: string
						run?: { id: string; surface: string }
						status?: RunTerminalStatus
						logs?: Array<{ level: string; message: string }>
					}
					if (method === 'packageRuntimeRunStart') {
						return {
							ok: true,
							value: { id: crypto.randomUUID(), surface: run.surface },
						}
					}
					if (run.run && run.status) {
						await recordPreviewRun({
							db: this.env.APP_DB,
							id: preview.id,
							artifactDigest: preview.artifactDigest,
							runId: run.run.id,
							surface: run.run.surface,
							status: run.status,
							logs: (run.logs ?? []).slice(0, 16).map(({ level, message }) => ({
								level,
								message: this.secretRedactor
									.redactLogMessage(message)
									.slice(0, 512),
							})),
						})
					}
					return { ok: true, value: { ok: true } }
				}
				if (this.ctx.props.anonymousPreviewShare)
					throw new Error(
						'This operation is unavailable on anonymous preview shares.',
					)
				if (preview.target === 'prod') {
					if (
						method === 'workflowCreate' ||
						method === 'packageEventDispatch' ||
						(method === 'packageBoundCall' &&
							(args[0] as { op?: unknown } | undefined)?.op === 'packageEvent')
					)
						throw new Error('Production automation is unavailable in previews.')
				} else {
					if (method === 'packageSecretGet') {
						const input = args[0] as { alias?: unknown } | undefined
						return {
							ok: true,
							value: {
								value: buildKodyDevMockSecret(String(input?.alias ?? '')),
							},
						}
					}
					if (method === 'packageSecretHas')
						return { ok: true, value: { has: true } }
					if (
						!(
							method.startsWith('storage') ||
							method.startsWith('packageStorage') ||
							method.startsWith('realtime') ||
							method === 'packageRuntimeVisitWork' ||
							method === 'authenticatedFetch' ||
							method === 'packageBoundFetch'
						) &&
						method !== 'packageBoundCall'
					) {
						throw new Error('This operation is unavailable in mock previews.')
					}
					if (method === 'packageBoundCall') {
						const input = args[0] as
							| {
									op?: unknown
									alias?: unknown
									token?: unknown
									packageId?: unknown
							  }
							| undefined
						if (input?.op !== 'packageStorage') {
							await this.assertPackageBindingCapability(
								input?.token,
								input?.packageId,
							)
							if (input?.op === 'packageSecretGet') {
								return {
									ok: true,
									value: {
										value: buildKodyDevMockSecret(String(input.alias ?? '')),
									},
								}
							}
							if (input?.op === 'packageSecretHas')
								return { ok: true, value: { has: true } }
							throw new Error('This operation is unavailable in mock previews.')
						}
					}
				}
			}
			const call = this[method] as (...input: Array<unknown>) => unknown
			const invoke = () => call.apply(this, Array.isArray(args) ? args : [])
			if (
				measure === true &&
				(method === 'packageStorageGet' || method === 'packageBoundCall')
			) {
				const measurement: { timing?: PackageAppStorageTiming } = {}
				const value = await packageAppStorageTiming.run(measurement, invoke)
				return { ok: true, value, storageTiming: measurement.timing }
			}
			if (
				measure === 'limiter' &&
				(method === 'appRateLimit' ||
					method === 'callCapability' ||
					method === 'packageBoundCall')
			) {
				const measurement: { lease?: 'hit' | 'miss' } = {}
				const value = await packageAppLimiterTiming.run(measurement, invoke)
				return { ok: true, value, limiterLease: measurement.lease }
			}
			return {
				ok: true,
				value: await invoke(),
			}
		} catch (error) {
			return { ok: false, error }
		}
	}

	private authorityScope(): PackageAppAuthorityScope {
		return {
			orgId: this.ctx.props.userId,
			packageId: this.ctx.props.packageId,
			preview: this.ctx.props.preview,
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
				...(runsAs.personalOrgId
					? { personalOrgId: runsAs.personalOrgId }
					: {}),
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
	private async noteHardRejection(
		callName: string,
		visitTicket: string | null | undefined,
		kind: PackageAppAuthorityRejectionKind = 'capability_not_declared',
	) {
		let visitor: RuntimePackageAppVisitor | null = null
		try {
			visitor = await this.visitorFor(visitTicket)
		} catch (error) {
			reportHandledError('note-hard-rejection-resolve-visitor', error)
		}
		schedulePackageAppAuthorityRejection({
			env: this.env,
			event: {
				ownerId: this.ctx.props.userId,
				packageId: this.ctx.props.packageId,
				callName,
				kind,
				visitorId: visitor?.userId ?? null,
			},
			waitUntil: (promise) => this.ctx.waitUntil(promise),
		})
	}

	/** A lookup failure fails the call. Never runs as the visitor. */
	private async loadRunsAs(): Promise<PackageAppRunsAs> {
		try {
			return await loadPackageAppRunsAs({
				env: this.env,
				scope: this.authorityScope(),
			})
		} catch (error) {
			console.error(
				JSON.stringify({
					event: 'package_app_runs_as_lookup_failed',
					packageId: this.ctx.props.packageId,
					error: error instanceof Error ? error.name : 'unknown',
				}),
			)
			throw new PackageAppRunsAsUnavailableError('lookup-failed', {
				cause: error,
			})
		}
	}

	private async requireRunsAs() {
		const runsAs = await this.loadRunsAs()
		if (runsAs.status !== 'ready') {
			throw new PackageAppRunsAsUnavailableError(runsAs.reason)
		}
		return runsAs
	}

	/**
	 * Run one bridge call as the app's runs-as person (ADR 0068 amendment
	 * 2026-10-24). Authority failures throw; a call refused as not declared
	 * also leaves a hard-rejection row. Visitor identity and consented
	 * visitor-data calls stay on their own paths.
	 */
	private async runWithAuthority<T>(input: {
		callName: string
		storageId: string | null
		/** This request's visit ticket, as the wrapper passed it. */
		visitTicket: string | null | undefined
		activateVisit?: boolean
		run: (callerContext: McpCallerContext) => Promise<T>
	}): Promise<T> {
		await this.requireProdPreviewVisit(input.visitTicket)
		const billing = (
			await this.requireActingVisit(input.visitTicket, input.activateVisit)
		)?.billing
		const runsAs = await this.requireRunsAs()
		try {
			return await input.run(
				this.createRunsAsCallerContext(runsAs, input.storageId, billing),
			)
		} catch (error) {
			if (error instanceof PackageAppCapabilityNotDeclaredError) {
				await this.noteHardRejection(input.callName, input.visitTicket)
			} else if (
				isProfileDenial(error, runsAs.request.credential.profileId != null)
			) {
				await this.noteHardRejection(
					input.callName,
					input.visitTicket,
					'profile_denied',
				)
			}
			throw error
		}
	}

	private async requireVisit(
		ticket: string | null | undefined,
		options?: { startWork?: boolean; activate?: boolean },
	) {
		if (typeof ticket !== 'string' || ticket === '') return null
		const audience = this.ctx.props.visitAudience
		if (!audience) {
			throw new Error('Package app visit ticket is not valid.')
		}
		return await verifyPackageAppVisitTicket({
			env: this.env,
			ticket,
			audience,
			...options,
			authorize:
				this.ctx.props.preview?.target === 'prod'
					? (claims) => this.requireProdPreviewMember(claims)
					: undefined,
		})
	}

	private async requireProdPreviewMember(claims: PackageAppVerifiedVisit) {
		if (
			!claims.visitor ||
			claims.executorOnly ||
			!(await getLiveOrgMembership(
				this.env.APP_DB,
				this.ctx.props.userId,
				claims.visitor.userId,
			))
		)
			throw new Error('Prod preview authority requires an organization member.')
	}

	private async requireProdPreviewVisit(ticket: string | null | undefined) {
		if (
			this.ctx.props.preview?.target === 'prod' &&
			!(await this.requireVisit(ticket))
		)
			throw new Error('Prod preview authority requires an organization member.')
	}

	/**
	 * The visit every path except executor credentials acts on. An
	 * executor-only ticket (an outside-org visitor) or an anonymous ticket
	 * counts as no visit, so storage, capabilities and identity stay
	 * anonymous (plus identity).
	 */
	private async requireActingVisit(
		ticket: string | null | undefined,
		activate?: boolean,
	) {
		const visit = await this.requireVisit(ticket, { activate })
		return visit?.visitor && !visit.executorOnly ? visit : null
	}

	/** Who is visiting this request, from the ticket. Identity, not authority. */
	private async visitorFor(
		ticket: string | null | undefined,
	): Promise<RuntimePackageAppVisitor | null> {
		const visit = await this.requireActingVisit(ticket)
		return visit?.visitor ?? null
	}

	private async createCallerContext(
		storageId: string | null,
		ticket?: string | null,
	) {
		const visit = await this.requireActingVisit(ticket)
		const visitor = visit?.visitor ?? null
		const email = visit?.owner.email ?? this.ctx.props.email
		const displayName = visit?.owner.displayName ?? this.ctx.props.displayName
		const orgSlug = visit?.owner.orgSlug ?? this.ctx.props.orgSlug
		const callerContext = createMcpCallerContext({
			baseUrl: this.ctx.props.baseUrl,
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
						org: { id: this.ctx.props.userId, slug: orgSlug },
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
				appId: this.ctx.props.packageId,
				packageId: this.ctx.props.packageId,
				storageId,
			},
			source: { kind: 'package-app' },
		})
		return withRequestBilling(callerContext, visit?.billing)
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

	private async resolveRuntimeStorageId(storageId: string) {
		const { preview, userId } = this.ctx.props
		if (!preview) return storageId
		const scopedId = previewRuntimeStorageId(
			preview.id,
			storageId,
			preview.storageGeneration,
		)
		const registered = await registerActivePreviewStorage({
			db: this.env.APP_DB,
			id: preview.id,
			artifactDigest: preview.artifactDigest,
			orgId: userId,
			storageId: scopedId,
		})
		if (!registered) throw new Error('Preview runtime is unavailable.')
		return scopedId
	}

	private readonly storageBytesEntitlementCache =
		createStorageBytesEntitlementRunCache()

	private async writeStorageAllowed<T>(
		input: { storageId: string } & Pick<
			Parameters<typeof writeStorageWithinEntitlement<T>>[0],
			'method' | 'write' | 'legacyRequested' | 'legacyWrite'
		>,
	) {
		return await writeStorageWithinEntitlement<T>({
			env: this.env,
			userId: this.ctx.props.userId,
			email: this.ctx.props.email,
			cache: this.storageBytesEntitlementCache,
			...input,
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
		if (
			!normalizedStorageId.startsWith(previewStoragePrefix) &&
			normalizedStorageId.startsWith(`${packageId}:`)
		) {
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
	 * Read-only storage: a call from a `readOnlyPackageStorage()` handle, or
	 * any call on a bucket this app version's grant only lets it read.
	 */
	private isPackageStorageReadOnly(packageId: string, input: unknown) {
		return (
			isReadOnlyPackageStorageCall(input) ||
			(this.ctx.props.readOnlyPackageStorageIds ?? []).includes(packageId)
		)
	}

	private assertPackageStorageWritable(packageId: string, input: unknown) {
		if (this.isPackageStorageReadOnly(packageId, input)) {
			throw new Error(packageStorageReadOnlyWriteMessage)
		}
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
		const { preview, visitAudience, baseUrl } = this.ctx.props
		return packageRealtimeSessionRpc({
			env: this.env,
			userId: this.ctx.props.userId,
			packageId: this.ctx.props.packageId,
			kodyId: this.ctx.props.kodyId,
			sourceId: this.ctx.props.sourceId,
			baseUrl,
			...(preview && {
				preview: { ...preview, origin: visitAudience?.host ?? baseUrl },
			}),
		})
	}

	async packageRuntimeRunStart(input: {
		surface: 'app_fetch' | 'app_realtime'
		name?: string | null
		sessionId?: string | null
		metadata?: Record<string, unknown> | null
		visitTicket?: string | null
	}): Promise<RunRecordHandle | null> {
		const callerContext = await this.createCallerContext(
			null,
			input.visitTicket,
		)
		return beginRunRecord({
			env: this.env,
			userId: this.ctx.props.userId,
			request: callerContext.request,
			context: {
				packageId: this.ctx.props.packageId,
				kodyId: this.ctx.props.kodyId,
				sourceId: this.ctx.props.sourceId,
				publishedCommit: this.ctx.props.publishedCommit,
				surface: input.surface,
				name: input.name,
				sessionId: input.sessionId,
				metadata: input.metadata,
			},
			waitUntil: (promise) => {
				this.ctx.waitUntil(promise)
			},
		})
	}

	async packageRuntimeRunFinish(input: {
		run: RunRecordHandle | null
		status: RunTerminalStatus
		error?: unknown
		logs?: Array<RunRecordLogInput>
		metadata?: Record<string, unknown>
	}) {
		const logs = redactRunRecordLogs(input.logs, this.secretRedactor)
		const error = redactRunRecordError(input.error, this.secretRedactor)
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
			env: this.env,
			handle,
			status: input.status,
			error,
			logs,
		}).catch((finishError: unknown) => {
			console.warn('package-app-run-record-finish-failed', finishError)
		})
		this.ctx.waitUntil(finishPromise)
		return { ok: true }
	}

	async packageRuntimeVisitWork(
		token: string,
		ticket: string,
		state: 'started' | 'settled',
	) {
		if (
			typeof token !== 'string' ||
			!(await timingSafeEqualString(token, this.ctx.props.packageBindingToken))
		) {
			throw new Error('Package binding capability is invalid.')
		}
		if (state !== 'started' && state !== 'settled') return
		const visit = await this.requireVisit(ticket, {
			startWork: state === 'started',
		})
		if (visit && state === 'settled') {
			const update = settlePackageAppVisitWork(this.env.APP_DB, visit.nonce, {
				lazy: 'lazy' in visit && visit.lazy,
				exp: visit.exp,
			})
			this.ctx.waitUntil(update)
			await update
		}
		return { ok: true }
	}

	async listMcpServerNames(): Promise<Array<string>> {
		try {
			const refs = await listVisibleEnabledMcpServerRefsCached({
				env: this.env,
				userId: this.ctx.props.userId,
				packageId: this.ctx.props.packageId,
			})
			return refs.map((ref) => ref.name)
		} catch (error) {
			reportHandledError('list-mcp-server-names-read', error)
			return []
		}
	}

	async callCapability(input: {
		name: string
		args?: unknown
		visitTicket?: string | null
	}) {
		return await this.callCapabilityAs(null, input, input.visitTicket)
	}

	/**
	 * Trusted per-package binding entry (GHSA-5fv3). The app wrapper calls it
	 * with the per-build capability it alone holds; the package id it names
	 * must be in the run grant set. Package code reaching `env.KODY_RUNTIME`
	 * cannot present the capability, so it can only act as the run package.
	 */
	async packageBoundCall(input: {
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
		const packageId = await this.assertPackageBindingCapability(
			input?.token,
			input?.packageId,
		)
		const visitTicket = input.visitTicket
		switch (input.op) {
			case 'capability':
				return await this.callCapabilityAs(
					packageId,
					{
						name: String(input.name ?? ''),
						args: input.args,
					},
					visitTicket,
				)
			case 'packageSecretGet':
				return await this.packageSecretGetAs(
					packageId,
					String(input.alias ?? ''),
					visitTicket,
				)
			case 'packageSecretHas':
				return await this.packageSecretHasAs(
					packageId,
					String(input.alias ?? ''),
					visitTicket,
				)
			case 'packageStorage':
				return await this.packageStorageCallAs(
					packageId,
					String(input.name ?? ''),
					input.args,
					visitTicket,
				)
			case 'packageEvent':
				return await this.packageEventDispatchAs(
					packageId,
					input.args,
					visitTicket,
				)
			case 'credentialClient':
				return await this.credentialClientCallAs(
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
	}

	async packageBoundFetch(
		token: string,
		packageId: string,
		request: Request,
		visitTicket?: string | null,
		changedIntrinsics?: unknown,
	) {
		const boundPackageId = await this.assertPackageBindingCapability(
			token,
			packageId,
		)
		if (this.ctx.props.preview && !this.ctx.props.preview.target)
			return await this.fetchPreviewMock(request)
		const gatewayProps = this.ctx.props.gatewayProps
		if (!gatewayProps || !workerExports?.KodyFetchGateway) {
			if (this.ctx.props.preview?.target === 'prod')
				throw new Error('Prod preview fetch gateway is unavailable.')
			return await withDeadline(
				{ label: 'package_app.bound_fetch', timeoutMs: outboundFetchTimeoutMs },
				(signal) =>
					fetch(request, { signal: AbortSignal.any([request.signal, signal]) }),
			)
		}
		const visit = await this.requireVisit(visitTicket)
		const forwarded =
			typeof visitTicket === 'string'
				? withPackageAppVisitTicket(request, visitTicket)
				: request
		return await runKodyGatewayFetch({
			env: this.env,
			props: {
				...gatewayProps,
				boundPackageId,
				request: visit
					? ((await this.createCallerContext(null, visitTicket)).request ??
						null)
					: null,
				credentialClientBinding: this.credentialBindingFor(visit),
				changedIntrinsics: normalizeChangedIntrinsicNames(changedIntrinsics),
			},
			request: forwarded,
			waitUntil: (promise) => this.ctx.waitUntil(promise),
			changedIntrinsics: normalizeChangedIntrinsicNames(changedIntrinsics),
		})
	}

	private async assertPackageBindingCapability(
		token: unknown,
		packageId: unknown,
	) {
		const expected = this.ctx.props.packageBindingToken
		if (
			typeof token !== 'string' ||
			!expected ||
			!(await timingSafeEqualString(token, expected))
		) {
			throw new Error('Package binding capability is invalid.')
		}
		const normalized = typeof packageId === 'string' ? packageId.trim() : ''
		if (!normalized) {
			throw new Error('Package binding requires a package id.')
		}
		return this.assertPackageStorageGranted(normalized)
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

	private async callCapabilityAs(
		boundPackageId: string | null,
		input: { name: string; args?: unknown },
		visitTicket?: string | null,
	) {
		const name = input.name.trim()
		// Discard any caller-supplied authority field (GHSA-5fv3).
		const { args } = takeSecretAuthorityFromCapabilityArgs([input.args ?? {}])
		const capabilityArgs = (args[0] ?? {}) as Record<string, unknown>
		if (name === packageAppIdentityCapabilityName) {
			return await this.visitorIdentityAnswer(
				boundPackageId,
				capabilityArgs,
				visitTicket,
			)
		}
		if (name === packageAppVisitorNeedCallName) {
			return await this.callVisitorNeed(
				boundPackageId,
				capabilityArgs,
				visitTicket,
			)
		}
		if (name === INTEGRATION_RUNTIME_CONFIG_TOOL_NAME) {
			return await this.integrationRuntimeConfig(capabilityArgs, visitTicket)
		}
		// Host functions, not capabilities: no declaration needed, and they
		// stay scoped to the app package even when an import calls them.
		if (name === 'appRateLimit') return await this.appRateLimit(capabilityArgs)
		if (name === 'appSpendGet') return await this.appSpendGet()
		if (name === 'appPublisherGet') return await this.appPublisherGet()
		const declared = new Set([
			...(this.ctx.props.declaredCapabilities ?? []),
			...(this.ctx.props.capabilityAllowance ?? []),
		])
		return await this.runWithAuthority({
			callName: name,
			storageId: null,
			visitTicket,
			run: async (callerContext) => {
				if (!declared.has(name)) {
					throw this.capabilityNotDeclared(name, boundPackageId)
				}
				return await this.invokeCapability(boundPackageId, callerContext, {
					name,
					args: capabilityArgs,
					unavailable: (missing) =>
						new PackageAppCapabilityUnavailableError(missing),
				})
			},
		})
	}

	/**
	 * `createAuthenticatedFetch(name)` reads non-secret integration config
	 * through this host-side helper. It is internal, not a capability, so it
	 * needs no `kody.app.capabilities` entry.
	 */
	private async integrationRuntimeConfig(
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		return await this.runWithAuthority({
			callName: INTEGRATION_RUNTIME_CONFIG_TOOL_NAME,
			storageId: null,
			visitTicket,
			run: async (callerContext) => {
				const { capabilityMap } = await getCapabilityRegistryForContext({
					env: this.env,
					callerContext,
				})
				const integrationGet = capabilityMap.integrationGet
				if (!integrationGet) {
					throw new Error('Integration config is not available to this app.')
				}
				return await readIntegrationRuntimeConfig({
					env: this.env,
					callerContext,
					integrationGet,
					packageStamp: attestedPackageStampFromCaller({
						storageContext: callerContext.storageContext,
					}).packageStamp,
					args,
				})
			},
		})
	}

	private async invokeCapability(
		boundPackageId: string | null,
		callerContext: McpCallerContext,
		input: {
			name: string
			args: Record<string, unknown>
			unavailable?: (name: string) => Error
		},
	) {
		const { capabilityMap } = await getCapabilityRegistryForContext({
			env: this.env,
			callerContext,
		})
		const capability = capabilityMap[input.name]
		if (!capability) {
			throw (
				input.unavailable?.(input.name) ??
				new Error(`Package app capability "${input.name}" is not available.`)
			)
		}
		if (
			this.ctx.props.preview?.target === 'prod' &&
			(capability.domain === 'storage' ||
				(!capability.readOnly &&
					(capability.contextRuns === 'deny' ||
						[
							'admin',
							'apps',
							'coding',
							'community',
							'jobs',
							'packages',
							'repo',
							'webhooks',
						].includes(capability.domain))))
		)
			throw new Error('This production operation is unavailable in previews.')
		const invoke = () =>
			capability.handler(input.args, { env: this.env, callerContext })
		const grantedPackageIds = new Set(this.ctx.props.packageStorageGrantIds)
		return await runAsSandboxCall(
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
		)
	}

	/**
	 * `metaGetCurrentUser` names the visitor, never the runs-as person:
	 * identity is information, not authority. In a visit, "current user" is
	 * the visitor, with their own display name and members' role. Email is
	 * the visitor's own address, and only when they shared it (the `email`
	 * consent scope) or the app belongs to their own personal org. Otherwise
	 * it is empty. The publisher's identity is `kody.appPublisherGet()`.
	 */
	private async visitorIdentityAnswer(
		boundPackageId: string | null,
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		const visit = await this.requireVisit(visitTicket)
		if (visit?.executorOnly) {
			// An outside-org visitor gets the identity-only answer, never more.
			return {
				user_id: visit.visitor.userId,
				username: visit.visitor.username,
				email: '',
				display_name: visit.visitor.username,
				org: { slug: this.ctx.props.orgSlug ?? '' },
				profile: visit.visitor.profile
					? { id: visit.visitor.profile.id, name: visit.visitor.profile.name }
					: null,
				scopes: [...visit.scopes],
			}
		}
		const visitor = visit?.visitor ?? null
		const base = (await this.invokeCapability(
			boundPackageId,
			await this.createCallerContext(null, visitTicket),
			{ name: packageAppIdentityCapabilityName, args },
		)) as Record<string, unknown>
		if (!visitor) return base
		const person = await loadPackageAppVisitorPerson(this.env.APP_DB, visitor)
		const ownApp = person?.personalOrgId === this.ctx.props.userId
		const shared =
			ownApp ||
			Boolean(
				person?.email &&
				(await this.findVisitorGrant(visitor)
					.then((grant) => grant && scopesIncludeEmail(grant.scopes))
					.catch((error: unknown) => {
						reportHandledError('package-app-visitor-grant-read', error)
						return false
					})),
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
	}

	/** The app's runs-as person (the publisher unless an Owner chose someone). */
	async appPublisherGet(): Promise<{
		user_id: string
		username: string
		email: string
		display_name: string
		org: { slug: string }
		source: PackageAppRunsAsSource
	}> {
		const runsAs = await this.loadRunsAs()
		if (runsAs.status !== 'ready') {
			throw new PackageAppRunsAsUnavailableError(runsAs.reason)
		}
		return {
			user_id: runsAs.personId,
			username: runsAs.username,
			email: runsAs.email,
			display_name: runsAs.displayName,
			org: { slug: this.ctx.props.orgSlug ?? '' },
			source: runsAs.source,
		}
	}

	private async findVisitorGrant(visitor: RuntimePackageAppVisitor) {
		const { orgSlug, kodyId } = this.ctx.props
		if (!orgSlug) return null
		return await findLivePackageAppOauthGrant({
			db: this.env.APP_DB,
			personId: visitor.userId,
			orgUsername: orgSlug.toLowerCase(),
			kodyId,
		})
	}

	/**
	 * `kody.visitorNeed({ need, args })`: run a declared visitor need as the
	 * signed-in visitor, on their own data. Needs a live Sign in with Kody
	 * grant that covers the need's scope, checked on every call. Any failure
	 * is an error; it never falls back to the runs-as person.
	 */
	private async callVisitorNeed(
		boundPackageId: string | null,
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		const key = typeof args.need === 'string' ? args.need.trim() : ''
		const need = Object.hasOwn(this.ctx.props.visitorNeeds, key)
			? this.ctx.props.visitorNeeds[key]
			: undefined
		if (!need) {
			throw new PackageAppVisitorConsentError(
				`"${key}" is not a visitor need this app declares in kody.app.visitorNeeds.`,
			)
		}
		if (need.credential) {
			await this.assertVisitorCredentialIsExecutorSupplied(
				need.credential,
				visitTicket,
			)
		}
		if (!need.capability) {
			throw new PackageAppVisitorConsentError(
				`Visitor need "${key}" is a credential need. Open it with credential.visitor("${key}").`,
			)
		}
		const visitorContext = await this.visitorConsentCallerContext(
			key,
			visitTicket,
		)
		const needArgs =
			args.args !== null &&
			typeof args.args === 'object' &&
			!Array.isArray(args.args)
				? (args.args as Record<string, unknown>)
				: {}
		return await this.invokeCapability(boundPackageId, visitorContext, {
			name: need.capability,
			args: needArgs,
		})
	}

	/**
	 * The visitor, acting on their own data for one consented need. The grant
	 * is read live on every call so a revoke takes effect on the next one.
	 */
	private async visitorConsentCallerContext(
		needKey: string,
		visitTicket: string | null | undefined,
		options: { executorNeed?: boolean } = {},
	) {
		const visitor = options.executorNeed
			? ((await this.requireVisit(visitTicket))?.visitor ?? null)
			: await this.visitorFor(visitTicket)
		if (!visitor) {
			throw new PackageAppVisitorConsentError(
				'This needs a visitor signed in with Kody. Anonymous visitors cannot share their own data.',
			)
		}
		const consents = await packageAppVisitorConsents({
			db: this.env.APP_DB,
			visitorPersonId: visitor.userId,
			grantScope: this.grantScope(),
			needKey,
			waitUntil: (promise) => this.ctx.waitUntil(promise),
		})
		if (!consents) {
			throw new PackageAppVisitorConsentError(
				`The visitor has not allowed this app to use "${needKey}". Ask them to sign in with Kody and allow it.`,
			)
		}
		return await this.createCallerContext(null, visitTicket)
	}

	/** Facet storage meters to the visit's billed org (ADR 0095). */
	private async facetBilledOrgId(visitTicket?: string | null) {
		return (await this.requireActingVisit(visitTicket))?.billing?.orgId
	}

	async storageGet(input: AppStorageInput & { key: string }) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.getStorageRunner(
			storageId,
			undefined,
			await this.facetBilledOrgId(input.visitTicket),
		).getValue({
			key: input.key,
		})
	}

	async storageList(
		input: AppStorageInput & {
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
		},
	) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.getStorageRunner(
			storageId,
			undefined,
			await this.facetBilledOrgId(input.visitTicket),
		).listValues({
			prefix: input.prefix,
			pageSize: input.pageSize,
			startAfter: input.startAfter,
		})
	}

	private async sqlQueryWithEntitlement(input: {
		storageId: string
		query: string
		params?: Array<unknown>
		writable: boolean
		packageAppVisitorUserId?: string
		packageAppVisitorProfileId?: string
		billedOrgId?: OwnerId
	}) {
		// package app bridges always mark packageStorage SQL writable, so skip
		// the all-bucket fan-out for pure reads and idempotent DDL.
		const runner = this.getStorageRunner(
			input.storageId,
			input.packageAppVisitorUserId,
			input.billedOrgId,
			input.packageAppVisitorProfileId,
		)
		return await tracePackageAppPhase('kody.app.storage_sql', async () => {
			if (input.writable && storageSqlNeedsWriteEntitlement(input.query)) {
				return await this.writeStorageAllowed({
					storageId: input.storageId,
					method: 'sqlQueryWithinLimit',
					write: (maxDatabaseBytes) =>
						withDeadline(
							{
								label: 'runner.sql_query_within_limit',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								runner.sqlQueryWithinLimit({
									query: input.query,
									params: input.params,
									maxDatabaseBytes,
								}),
						),
					legacyRequested: () =>
						estimateEntitlementStorageSqlWriteBytes({
							query: input.query,
							params: input.params,
						}),
					legacyWrite: () =>
						withDeadline(
							{
								label: 'runner.sql_query',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								runner.sqlQuery({
									query: input.query,
									params: input.params,
									writable: input.writable,
								}),
						),
				})
			}
			return await withDeadline(
				{
					label: 'runner.sql_query',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					runner.sqlQuery({
						query: input.query,
						params: input.params,
						writable: input.writable,
					}),
			)
		})
	}

	private async setValueWithEntitlement(input: {
		storageId: string
		key: string
		value: unknown
		packageAppVisitorUserId?: string
		packageAppVisitorProfileId?: string
		billedOrgId?: OwnerId
	}) {
		const runner = this.getStorageRunner(
			input.storageId,
			input.packageAppVisitorUserId,
			input.billedOrgId,
			input.packageAppVisitorProfileId,
		)
		return await this.writeStorageAllowed({
			storageId: input.storageId,
			method: 'setValueWithinLimit',
			write: (maxDatabaseBytes) =>
				withDeadline(
					{
						label: 'runner.set_value_within_limit',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						runner.setValueWithinLimit({
							key: input.key,
							value: input.value,
							maxDatabaseBytes,
						}),
				),
			legacyRequested: async () => {
				const existing = await withDeadline(
					{
						label: 'runner.get_value',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => runner.getValue({ key: input.key }),
				)
				return estimateEntitlementStorageEntryByteDelta({
					next: { key: input.key, value: input.value },
					existing:
						existing.value === null
							? null
							: { key: input.key, value: existing.value },
				})
			},
			legacyWrite: () =>
				withDeadline(
					{
						label: 'runner.set_value',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => runner.setValue({ key: input.key, value: input.value }),
				),
		})
	}

	async storageSql(
		input: AppStorageInput & {
			query: string
			params?: Array<unknown>
			writable?: boolean
		},
	) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.sqlQueryWithEntitlement({
			storageId,
			query: input.query,
			params: input.params,
			writable: input.writable ?? false,
			billedOrgId: await this.facetBilledOrgId(input.visitTicket),
		})
	}

	async storageSet(input: AppStorageInput & { key: string; value: unknown }) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.setValueWithEntitlement({
			storageId,
			key: input.key,
			value: input.value,
			billedOrgId: await this.facetBilledOrgId(input.visitTicket),
		})
	}

	async storageDelete(input: AppStorageInput & { key: string }) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.getStorageRunner(
			storageId,
			undefined,
			await this.facetBilledOrgId(input.visitTicket),
		).deleteValue({
			key: input.key,
		})
	}

	async storageClear(input: AppStorageInput) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.getStorageRunner(
			storageId,
			undefined,
			await this.facetBilledOrgId(input.visitTicket),
		).clearStorage()
	}

	async appRateLimit(input: {
		key?: unknown
		limit?: unknown
		windowSeconds?: unknown
	}) {
		const measurement = packageAppLimiterTiming.getStore()
		return await checkPackageAppRateLimit({
			buckets: this.env.PACKAGE_APP_RATE_LIMIT_BUCKET,
			packageId: this.ctx.props.packageId,
			key: input?.key,
			limit: input?.limit,
			windowSeconds: input?.windowSeconds,
			onLease:
				measurement &&
				((lease) => {
					measurement.lease = lease
				}),
		})
	}

	async appSpendGet() {
		return await loadPackageAppSpendCached({
			db: this.env.APP_DB,
			orgId: this.ctx.props.userId,
			packageId: this.ctx.props.packageId,
		})
	}

	async packageStorageGet(input: {
		packageId: string
		key: string
		readOnly?: boolean
	}) {
		return await this.packageStorageGetAs(null, input)
	}

	async packageStorageList(input: {
		packageId: string
		prefix?: string | null
		pageSize?: number
		startAfter?: string | null
		readOnly?: boolean
	}) {
		return await this.packageStorageListAs(null, input)
	}

	async packageStorageSql(input: {
		packageId: string
		query: string
		params?: Array<unknown>
		writable?: boolean
		readOnly?: boolean
	}) {
		return await this.packageStorageSqlAs(null, input)
	}

	async packageStorageSet(input: {
		packageId: string
		key: string
		value: unknown
		readOnly?: boolean
	}) {
		return await this.packageStorageSetAs(null, input)
	}

	async packageStorageSqlBatch(input: {
		packageId: string
		statements: unknown
		readOnly?: boolean
	}) {
		return await this.packageStorageSqlBatchAs(null, input)
	}

	async packageStorageDelete(input: {
		packageId: string
		key: string
		readOnly?: boolean
	}) {
		return await this.packageStorageDeleteAs(null, input)
	}

	async packageStorageClear(input: { packageId: string; readOnly?: boolean }) {
		return await this.packageStorageClearAs(null, input)
	}

	/**
	 * Bound `packageStorage()` call from the app wrapper's per-package
	 * binding (GHSA-5fv3). The bucket is the bound package's own; any
	 * `packageId` in `args` must match it.
	 */
	private async packageStorageCallAs(
		boundPackageId: string,
		method: string,
		args: unknown,
		visitTicket?: string | null,
	) {
		const visit = await this.requireActingVisit(visitTicket)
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
			statements?: unknown
			writable?: boolean
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
			readOnly?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		}
		input.packageAppVisitorUserId = packageAppVisitorUserId
		input.packageAppVisitorProfileId = visit?.credentialProfileId ?? undefined
		input.billedOrgId = visit?.billing?.orgId
		switch (method) {
			case 'packageStorageGet':
				return await this.packageStorageGetAs(boundPackageId, input)
			case 'packageStorageList':
				return await this.packageStorageListAs(boundPackageId, input)
			case 'packageStorageSql':
				return await this.packageStorageSqlAs(boundPackageId, input)
			case 'packageStorageSqlBatch':
				return await this.packageStorageSqlBatchAs(boundPackageId, input)
			case 'packageStorageSet':
				return await this.packageStorageSetAs(boundPackageId, input)
			case 'packageStorageDelete':
				return await this.packageStorageDeleteAs(boundPackageId, input)
			case 'packageStorageClear':
				return await this.packageStorageClearAs(boundPackageId, input)
			default:
				throw new Error('Unknown package storage operation.')
		}
	}

	private async packageStorageGetAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			key: string
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		// Provenance-granted package: buckets intentionally bypass the app
		// namespace lock on raw storage* (assertAppOwnedStorageId).
		const storageId = await this.resolveRuntimeStorageId(
			buildPackageStorageId(packageId),
		)
		const measurement = packageAppStorageTiming.getStore()
		const doStartedAt = measurement ? Date.now() : 0
		const { timing, ...result } = await this.getStorageRunner(
			storageId,
			input.packageAppVisitorUserId,
			input.billedOrgId,
			input.packageAppVisitorProfileId,
		).getValue({
			key: input.key,
			...(measurement && { measureTiming: true }),
		})
		if (measurement && timing) {
			measurement.timing = {
				bridgeToDoMs: Math.max(0, timing.enteredAt - doStartedAt),
				doReadMs: timing.doReadMs,
			}
		}
		return result
	}

	private async packageStorageListAs(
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
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		return await this.getStorageRunner(
			await this.resolveRuntimeStorageId(buildPackageStorageId(packageId)),
			input.packageAppVisitorUserId,
			input.billedOrgId,
			input.packageAppVisitorProfileId,
		).listValues({
			prefix: input.prefix,
			pageSize: input.pageSize,
			startAfter: input.startAfter,
		})
	}

	private async packageStorageSqlAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			query: string
			params?: Array<unknown>
			writable?: boolean
			readOnly?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		const readOnly = this.isPackageStorageReadOnly(packageId, input)
		if (readOnly) assertPackageStorageReadOnlySql(input.query)
		return await this.sqlQueryWithEntitlement({
			storageId: await this.resolveRuntimeStorageId(
				buildPackageStorageId(packageId),
			),
			query: input.query,
			params: input.params,
			writable: readOnly ? false : (input.writable ?? false),
			packageAppVisitorUserId: input.packageAppVisitorUserId,
			packageAppVisitorProfileId: input.packageAppVisitorProfileId,
			billedOrgId: input.billedOrgId,
		})
	}

	private async packageStorageSqlBatchAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			statements?: unknown
			readOnly?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		this.assertPackageStorageWritable(packageId, input)
		const storageId = await this.resolveRuntimeStorageId(
			buildPackageStorageId(packageId),
		)
		return await writeStorageSqlBatchWithinEntitlement({
			env: this.env,
			userId: this.ctx.props.userId,
			email: this.ctx.props.email,
			cache: this.storageBytesEntitlementCache,
			storageId,
			statements: input.statements,
			runner: this.getStorageRunner(
				storageId,
				input.packageAppVisitorUserId,
				input.billedOrgId,
				input.packageAppVisitorProfileId,
			),
		})
	}

	private async packageStorageSetAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			key: string
			value: unknown
			readOnly?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		this.assertPackageStorageWritable(packageId, input)
		return await this.setValueWithEntitlement({
			storageId: await this.resolveRuntimeStorageId(
				buildPackageStorageId(packageId),
			),
			key: input.key,
			value: input.value,
			packageAppVisitorUserId: input.packageAppVisitorUserId,
			packageAppVisitorProfileId: input.packageAppVisitorProfileId,
			billedOrgId: input.billedOrgId,
		})
	}

	private async packageStorageDeleteAs(
		boundPackageId: string | null,
		input: { packageId: string; key: string; readOnly?: boolean },
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		this.assertPackageStorageWritable(packageId, input)
		return await this.getStorageRunner(
			await this.resolveRuntimeStorageId(buildPackageStorageId(packageId)),
		).deleteValue({
			key: input.key,
		})
	}

	private async packageStorageClearAs(
		boundPackageId: string | null,
		input: { packageId: string; readOnly?: boolean },
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		this.assertPackageStorageWritable(packageId, input)
		return await this.getStorageRunner(
			await this.resolveRuntimeStorageId(buildPackageStorageId(packageId)),
		).clearStorage()
	}

	async authenticatedFetch(input: {
		providerName: string
		visitTicket?: string | null
		request:
			| Request
			| {
					url: string
					method?: string
					headers?: Record<string, string>
					body?: string
			  }
		relativeUrl?: string
	}) {
		const { request } = input
		const relativeUrl =
			input.relativeUrl ??
			(request.url.startsWith('/') ? request.url : undefined)
		const preview = this.ctx.props.preview
		if (preview && !preview.target) {
			let url = request.url
			if (relativeUrl) {
				try {
					const bases = this.ctx.props.previewMockIntegrationApiBaseUrls
					const name = normalizeProviderKey(input.providerName)
					const apiBaseUrl =
						bases && Object.hasOwn(bases, name) ? bases[name] : null
					url = resolveRelativeUrl(relativeUrl, {
						name: input.providerName,
						apiBaseUrl,
					}).href
				} catch (error) {
					return gatewayErrorResponse(error)
				}
			}
			return await this.fetchPreviewMock(
				request instanceof Request && !relativeUrl
					? request
					: new Request(url, request),
			)
		}
		return await this.runWithAuthority({
			callName: 'authenticatedFetch',
			storageId: this.ctx.props.packageId,
			visitTicket: input.visitTicket,
			activateVisit: true,
			run: async (callerContext) => {
				const authenticatedFetch = await createAuthenticatedFetch(
					createHostIntegrationAuthority({
						env: this.env,
						callerContext,
						packageStamp: attestedPackageStampFromCaller({
							storageContext: callerContext.storageContext,
						}).packageStamp,
					}),
					input.providerName,
					preview?.target === 'prod'
						? {
								fetch: async (resource, init) => {
									const gatewayProps = this.ctx.props.gatewayProps
									if (!gatewayProps || !workerExports?.KodyFetchGateway)
										throw new Error(
											'Prod preview fetch gateway is unavailable.',
										)
									return await workerExports
										.KodyFetchGateway({ props: gatewayProps })
										.fetch(
											withPackageAppVisitTicket(
												new Request(resource, init),
												input.visitTicket!,
											),
										)
								},
							}
						: undefined,
				)
				return request instanceof Request && !relativeUrl
					? await authenticatedFetch(request)
					: await authenticatedFetch(relativeUrl ?? request.url, request)
			},
		})
	}

	private async resolvePackageSecretMount(input: {
		alias: string
		boundPackageId: string | null
		visitTicket: string | null | undefined
		access?: 'presence' | 'value'
	}) {
		const packageId = this.resolvePackageSecretAuthorityPackageId(
			input.boundPackageId,
		)
		return await this.runWithAuthority({
			callName: 'packageSecret',
			storageId: this.ctx.props.packageId,
			visitTicket: input.visitTicket,
			run: async (callerContext) =>
				await resolveCredential({
					env: this.env,
					orgId: requireMcpRequest(callerContext).org.id,
					actor: callerContext.request,
					packageStamp: attestedPackageStamp(packageId),
					baseUrl: callerContext.baseUrl,
					runContextPackageId: this.ctx.props.packageId,
					credential: {
						use: 'package-secret-mount',
						alias: input.alias,
						callerContext,
						...(input.access ? { access: input.access } : {}),
					},
				}),
		})
	}

	/** Run-package secrets only; caller-supplied ids are ignored (GHSA-5fv3). */
	async packageSecretGet(input: {
		alias: string
		visitTicket?: string | null
	}) {
		return await this.packageSecretGetAs(
			null,
			String(input?.alias ?? ''),
			input?.visitTicket,
		)
	}

	private async packageSecretGetAs(
		boundPackageId: string | null,
		alias: string,
		visitTicket: string | null | undefined,
	) {
		const input = { alias }
		if (isKodyDevMockSecrets(this.env)) {
			return { value: buildKodyDevMockSecret(alias) }
		}
		const resolved = await this.resolvePackageSecretMount({
			alias,
			boundPackageId,
			visitTicket,
		})
		// Opaque placeholder string only — never track or return plaintext.
		let value = resolved.ref
		if (
			resolved.scope === 'package' &&
			resolved.packageId &&
			this.ctx.props.packageSecretRefKey
		) {
			const issued = await issuePackageSecretRef({
				refKey: this.ctx.props.packageSecretRefKey,
				packageId: resolved.packageId,
				alias: resolved.alias ?? input.alias,
			})
			value = buildSecretPlaceholder({
				name: resolved.name,
				scope: 'package',
				ref: issued,
			})
		}
		return { value }
	}

	/** Run-package secrets only; caller-supplied ids are ignored (GHSA-5fv3). */
	async packageSecretHas(input: {
		alias: string
		visitTicket?: string | null
	}) {
		return await this.packageSecretHasAs(
			null,
			String(input?.alias ?? ''),
			input?.visitTicket,
		)
	}

	private async packageSecretHasAs(
		boundPackageId: string | null,
		alias: string,
		visitTicket: string | null | undefined,
	) {
		if (isKodyDevMockSecrets(this.env)) return { has: true }
		try {
			await this.resolvePackageSecretMount({
				alias,
				boundPackageId,
				visitTicket,
				access: 'presence',
			})
			return {
				has: true,
			}
		} catch (error) {
			if (isPackageSecretAccessUnavailableError(error)) {
				return {
					has: false,
				}
			}
			throw error
		}
	}

	async realtimeEmit(input: { sessionId: string; data: unknown }) {
		return await withDeadline(
			{
				label: 'realtime_session.emit',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => this.getRealtimeSessionRpc().emit(input.sessionId, input.data),
		)
	}

	async realtimeBroadcast(input: {
		data: unknown
		topic?: string | null
		facet?: string | null
	}) {
		return await withDeadline(
			{
				label: 'realtime_session.broadcast',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => this.getRealtimeSessionRpc().broadcast(input),
		)
	}

	async realtimeListSessions(input?: {
		topic?: string | null
		facet?: string | null
	}) {
		return await withDeadline(
			{
				label: 'realtime_session.list_sessions',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => this.getRealtimeSessionRpc().listSessions(input),
		)
	}

	async realtimeDisconnect(input: {
		sessionId: string
		code?: number | null
		reason?: string | null
	}) {
		return await withDeadline(
			{
				label: 'realtime_session.disconnect',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				this.getRealtimeSessionRpc().disconnect(input.sessionId, {
					code: input.code ?? undefined,
					reason: input.reason ?? undefined,
				}),
		)
	}

	async workflowCreate(input: unknown, visitTicket?: string | null) {
		return await this.runWithAuthority({
			callName: 'workflowCreate',
			storageId: null,
			visitTicket,
			run: async (callerContext) => {
				const { request } = callerContext
				if (!request) {
					throw new Error('workflows.create requires a package app user.')
				}
				return await createDynamicCallableWorkflow({
					env: this.env,
					userId: this.ctx.props.userId,
					userEmail: entitlementEmailForOwner(
						callerContext,
						this.ctx.props.userId,
					),
					packageContext: {
						packageId: this.ctx.props.packageId,
						kodyId: this.ctx.props.kodyId,
						sourceId: this.ctx.props.sourceId,
					},
					body: input as PackageWorkflowCreateInput,
					lineage: requestLineage(request),
				})
			},
		})
	}

	async packageEventDispatch(
		input: Record<string, unknown>,
		visitTicket?: string | null,
	) {
		return await this.packageEventDispatchAs(null, input, visitTicket)
	}

	/**
	 * events.dispatch from app code: as the bound package when a stamped
	 * module calls through its binding (GHSA-5fv3), else as the app package.
	 * Same dispatch path as every other surface (`createRunPackageEventTools`).
	 */
	private async packageEventDispatchAs(
		boundPackageId: string | null,
		input: unknown,
		visitTicket?: string | null,
	) {
		return await this.runWithAuthority({
			callName: 'packageEventDispatch',
			storageId: this.ctx.props.packageId,
			visitTicket,
			run: async (callerContext) => {
				// Avoid a top-level package-app -> package-invocations cycle during
				// worker startup. Do not cache: a warm isolate would reuse the
				// first visitor's caller.
				const { createRunPackageEventTools } =
					await import('#worker/package-invocations/service.ts')
				return await createRunPackageEventTools({
					env: this.env,
					baseUrl: this.ctx.props.baseUrl,
					callerContext,
					runPackageContext: {
						packageId: this.ctx.props.packageId,
						kodyId: this.ctx.props.kodyId,
						sourceId: this.ctx.props.sourceId,
					},
					loadedPackageIds: new Set(this.ctx.props.packageStorageGrantIds),
					parentRunRecord: null,
					packageInvokeDepth: 0,
				}).dispatch((input ?? {}) as Record<string, unknown>, boundPackageId)
			},
		})
	}

	private grantScope(): PackageAppVisitorGrantScope | null {
		if (this.ctx.props.preview) return null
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
	private async getCredentialClientTools(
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
		// The full ticket: its binding scopes handles to this request, and only
		// an executor need below reads an outside-org visitor from it.
		const visit = await this.requireVisit(visitTicket, { activate: true })
		if (!visit) {
			throw new CredentialClientError({
				code: 'credential_denied',
				message: 'Package app credentials require an active visit.',
				retryWith: [],
			})
		}
		const owner = boundPackageId ?? this.ctx.props.packageId
		const binding = this.credentialBindingFor(visit)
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
		const cached = this.credentialClientTools.get(cacheKey)
		if (cached) return await cached
		const tools = (async () => {
			const visitorContext = await this.createCallerContext(null, visitTicket)
			const callerContext =
				opener.mode === 'runs-as' ? opener.callerContext : visitorContext
			// An outside-org visitor's handles resolve only through their own
			// grant, so every opener names them for executor-need handles.
			const visitorCredentialRequest =
				(opener.mode === 'visitor-need' && opener.executorNeed) ||
				visit?.executorOnly
					? await createPackageAppVisitorCredentialRequest({
							db: this.env.APP_DB,
							orgId: this.ctx.props.userId,
							callerRequest: callerContext.request,
							visitor: visit?.visitor ?? null,
						})
					: visitorContext.request
			let runNeedEntries: ReturnType<
				typeof loadRunCredentialNeedEntries
			> | null = null
			const loadRunNeedEntries = () =>
				(runNeedEntries ??= (async () => {
					const { preview, previewCredentialNeeds, packageId, userId } =
						this.ctx.props
					if (!preview)
						return await loadRunCredentialNeedEntries({
							env: this.env,
							orgId: userId,
							packageIds: [packageId],
							request: callerContext.request,
						})
					const needs = savedCredentialNeeds(previewCredentialNeeds ?? [])
					return {
						needs: new Map(needs.map((need) => [need.key, need])),
						entries: {
							packageIds: [packageId],
							entryByKey: new Map(needs.map((need) => [need.key, packageId])),
						},
					}
				})())
			return createCredentialClientKodyTools({
				env: this.env,
				callerContext,
				options: {
					binding,
					resolvePackageId: async (requested) =>
						resolveCallerCredentialPackageId({
							requested,
							callerPackageId: owner,
						}),
					// Needs load for anonymous visitors too: an opted-in need is the
					// only way they reach a credential.
					runNeeds: async () => (await loadRunNeedEntries()).needs,
					// The app package is the entry: a bound dependency's need reads
					// the app's mappings.
					runEntries: async () => (await loadRunNeedEntries()).entries,
					packageAppAuthority: createPackageAppCredentialAuthority({
						env: this.env,
						scope: this.authorityScope(),
						grantScope: this.grantScope(),
						visitorRequest: visitorCredentialRequest ?? null,
						issue:
							opener.mode === 'runs-as'
								? { runsAs: true }
								: opener.mode === 'visitor-need'
									? { visitorNeed: opener.needKey }
									: null,
						waitUntil: (promise) => this.ctx.waitUntil(promise),
					}),
					waitUntil: (promise) => {
						this.ctx.waitUntil(promise)
					},
				},
			})
		})()
		this.credentialClientTools.set(cacheKey, tools)
		return await tools
	}

	async credentialClientCall(input: {
		name: string
		args?: unknown
		visitTicket?: string | null
	}) {
		return await this.credentialClientCallAs(null, input, input.visitTicket)
	}

	private async credentialClientCallAs(
		boundPackageId: string | null,
		input: { name: string; args?: unknown },
		visitTicket?: string | null,
	) {
		await this.requireProdPreviewVisit(visitTicket)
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
		const callTool = async (tools: AdditionalKodyTools, toolArgs: unknown) => {
			const tool = tools[name]
			if (typeof tool !== 'function') {
				throw new Error(`Credential client tool "${name}" is not available.`)
			}
			return await tool(toolArgs)
		}
		if (name === credentialClientToolNames.open && 'visitorNeed' in args) {
			return await this.openVisitorCredential(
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
			(await this.publishedCredentialSupplier(args.key.trim(), visitTicket)) ===
				'executor'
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
			return await callTool(
				await this.getCredentialClientTools(
					boundPackageId,
					{ mode: 'handle' },
					visitTicket,
				),
				args,
			)
		}
		return await this.runWithAuthority({
			callName: `credential:${name}`,
			storageId: null,
			visitTicket,
			run: async (callerContext) => {
				if (args.name !== undefined && args.name !== null) {
					// The runs-as person's credentials are capped to declared needs.
					throw this.capabilityNotDeclared('credential.named', boundPackageId)
				}
				const result = await callTool(
					await this.getCredentialClientTools(
						boundPackageId,
						{ mode: 'runs-as', callerContext },
						visitTicket,
					),
					args,
				)
				// Credential refusals come back as results, not throws, so the
				// owner's app-call-denied item needs this (ADR 0104).
				if (isProfileDeniedCredentialResult(result)) {
					await this.noteHardRejection(
						typeof args.key === 'string'
							? `credential("${args.key.trim()}")`
							: `credential:${name}`,
						visitTicket,
						'profile_denied',
					)
				}
				return result
			},
		})
	}

	/**
	 * `credential.visitor(need)`: the visitor's own credential for a declared
	 * `kody.app.visitorNeeds` credential need, while their consent covers it.
	 * Never falls back to the runs-as person.
	 */
	private async openVisitorCredential(
		boundPackageId: string | null,
		args: Record<string, unknown>,
		callTool: (
			tools: AdditionalKodyTools,
			toolArgs: unknown,
		) => Promise<unknown>,
		visitTicket: string | null | undefined,
	) {
		const key =
			typeof args.visitorNeed === 'string' ? args.visitorNeed.trim() : ''
		const directSupplier = await this.assertVisitorCredentialIsExecutorSupplied(
			key,
			visitTicket,
		)
		if (directSupplier === 'executor') {
			await this.visitorConsentCallerContext(key, visitTicket, {
				executorNeed: true,
			})
			return await callTool(
				await this.getCredentialClientTools(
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
		const need = Object.hasOwn(this.ctx.props.visitorNeeds, key)
			? this.ctx.props.visitorNeeds[key]
			: undefined
		if (!need?.credential) {
			throw new PackageAppVisitorConsentError(
				`"${key}" is not a credential need this app declares in kody.app.visitorNeeds.`,
			)
		}
		const supplier = await this.assertVisitorCredentialIsExecutorSupplied(
			need.credential,
			visitTicket,
		)
		const scopeNeed = supplier === 'executor' ? need.credential : key
		await this.visitorConsentCallerContext(scopeNeed, visitTicket, {
			executorNeed: supplier === 'executor',
		})
		return await callTool(
			await this.getCredentialClientTools(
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
	}

	private async publishedCredentialSupplier(
		credentialKey: string,
		visitTicket: string | null | undefined,
	): Promise<'publisher' | 'executor' | null> {
		if (this.ctx.props.preview)
			return (
				this.ctx.props.previewCredentialNeeds?.find(
					(need) => need.key === credentialKey,
				)?.supplier ?? null
			)
		const callerContext = await this.createCallerContext(null, visitTicket)
		const source = await getEntitySourceById(
			this.env.APP_DB,
			this.ctx.props.sourceId,
		)
		const needs = await loadPublishedCredentialNeeds({
			env: this.env,
			userId: this.ctx.props.userId,
			sourceId: this.ctx.props.sourceId,
			// The needs of the commit the app runs, not one held for approval.
			source: source ? toUnheldSourceView(source) : null,
			request: callerContext.request,
		})
		return needs.find((need) => need.key === credentialKey)?.supplier ?? null
	}

	private async assertVisitorCredentialIsExecutorSupplied(
		credentialKey: string,
		visitTicket: string | null | undefined,
	): Promise<'publisher' | 'executor' | null> {
		const supplier = await this.publishedCredentialSupplier(
			credentialKey,
			visitTicket,
		)
		if (supplier !== 'publisher') return supplier
		throw new PackageAppVisitorConsentError(
			`Credential need "${credentialKey}" is supplied by the publisher; use credential("${credentialKey}")`,
		)
	}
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

/**
 * The visitor a package app acts as. An anonymous visitor (no request
 * context) is null; `servingUsername` then names the owning org's slug.
 */
/** The visitor's own account row, for their identity in a visit. */
async function loadPackageAppVisitorPerson(
	db: D1Database,
	visitor: RuntimePackageAppVisitor,
) {
	const row = await db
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
		}>()
	if (!row) return null
	return {
		email: row.email?.trim() || null,
		displayName:
			row.display_name?.trim() ||
			resolveDisplayName({ email: row.email ?? '', username: row.username }),
		personalOrgId: row.personal_org_id?.trim() || null,
	}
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

async function requirePackageAppPreview(input: {
	env: Env
	userId: OwnerId
	savedPackage: {
		id: string
		sourceId: string
		publishedCommit: string | null
	}
	preview: PackagePreviewRuntimeIdentity
}) {
	const row = await getActivePackagePreview({
		db: input.env.APP_DB,
		id: input.preview.id,
	})
	if (
		!row ||
		row.target !== (input.preview.target ?? 'mock') ||
		row.org_id !== input.userId ||
		row.source_package_id !== input.savedPackage.id ||
		row.source_id !== input.savedPackage.sourceId ||
		row.source_commit !== input.savedPackage.publishedCommit ||
		row.artifact_digest !== input.preview.artifactDigest ||
		!(await isPackagePreviewRunnable(input.env, row))
	) {
		throw new Error('Preview runtime is unavailable.')
	}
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
	consumePublishedTemplate?: () => Promise<
		| Awaited<ReturnType<typeof readPublishedPackageAppWorkerTemplate>>
		| undefined
	>
}

/** Start request-independent package-app build reads before manifest work. */
export function prefetchPackageAppBuild(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	savedPackage: { id: string; kodyId: string; name: string; sourceId: string }
	publishedCommit: string
	manifest: Promise<{ manifest: AuthoredPackageJson; source: EntitySourceRow }>
	serverTiming?: Array<ServerTimingEntry>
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
	if (!hasPublishedRuntimeArtifacts(input.env)) return { cacheKey, reads }
	const rawApp = readRawPackageAppWorkerTemplate({
		env: input.env,
		sourceId: input.savedPackage.sourceId,
		publishedCommit: input.publishedCommit,
	})
	rawApp.catch(() => {}) // Observed by the indexed template reader.
	const diagnostics: Array<() => void> = []
	let consumed = false
	function report(emit: () => void) {
		if (consumed) emit()
		else diagnostics.push(emit)
	}
	const publishedTemplate = input.manifest.then(({ manifest, source }) => {
		if (
			source.user_id !== input.userId ||
			source.id !== input.savedPackage.sourceId ||
			source.published_commit !== input.publishedCommit
		) {
			return undefined
		}
		return loadPackageAppTemplate({
			...input,
			manifest,
			savedPackage: {
				sourceId: source.id,
				publishedCommit: source.published_commit,
			},
			rawApp,
			diagnostics: {
				warn: (...args: Array<unknown>) => report(() => console.warn(...args)),
				info: (...args: Array<unknown>) => report(() => console.info(...args)),
			},
		})
	})
	publishedTemplate.catch(() => {}) // Observed by the build if admitted.
	return {
		cacheKey,
		reads,
		consumePublishedTemplate: () =>
			publishedTemplate.finally(() => {
				consumed = true
				for (const emit of diagnostics.splice(0)) emit()
			}),
	}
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
		: await Promise.resolve(prefetch?.consumePublishedTemplate?.())
				.then((template) =>
					template === undefined
						? loadPackageAppTemplate({ ...input, manifest })
						: template,
				)
				.catch((error: unknown) => {
					console.warn('package-app-template-read-failed', {
						sourceId: input.savedPackage.sourceId,
						error: error instanceof Error ? error.message : String(error),
					})
					return null
				})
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

function loadPackageAppTemplate(
	input: Parameters<typeof readPublishedPackageAppWorkerTemplate>[0] & {
		serverTiming?: Array<ServerTimingEntry>
	},
) {
	return pushServerTiming(input.serverTiming, 'appTemplate', () =>
		tracePackageAppPhase('kody.app.published_template', () =>
			readPublishedPackageAppWorkerTemplate(input),
		),
	)
}

/**
 * The publish-time template (see `readPackageAppWorkerTemplate`) for the
 * served commit. Missing, unusable, or failed reads fall back to the
 * bundle and client readers when consumed by a build.
 */
async function readPublishedPackageAppWorkerTemplate(input: {
	env: Env
	userId: OwnerId
	manifest: AuthoredPackageJson
	savedPackage: { sourceId: string; publishedCommit: string | null }
	rawApp?: Promise<unknown>
	diagnostics?: Pick<Console, 'warn' | 'info'>
}): Promise<{
	bundled: ReturnType<typeof servePublishedAppArtifact> | null
	client: { mainModule: string } | null | undefined
} | null> {
	const publishedCommit = input.savedPackage.publishedCommit
	const appEntry = getPackageAppEntryPath(input.manifest)
	if (!publishedCommit || !appEntry) return null
	if (!hasPublishedRuntimeArtifacts(input.env)) return null
	const parts = await loadPublishedPackageAppWorkerTemplate({
		env: input.env,
		userId: input.userId,
		sourceId: input.savedPackage.sourceId,
		publishedCommit,
		appEntry,
		clientEntry: getPackageAppClientEntryPath(input.manifest),
		...(input.rawApp && { rawApp: input.rawApp }),
		diagnostics: input.diagnostics,
	})
	const app =
		parts.app &&
		!(await isUnrepairablePreBindingArtifact(parts.app, input.diagnostics))
			? servePublishedAppArtifact(parts.app)
			: null
	return { bundled: app, client: parts.client }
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
