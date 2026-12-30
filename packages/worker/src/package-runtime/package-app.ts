import {
	buildPackageAppAuthSlug,
	buildPackageAppPath,
	buildPackageAppSubdomainPath,
	type PackageAppMount,
} from '@kody-internal/shared/public-urls.ts'
import { packageAppDefaultId } from '@kody-internal/shared/package-app-id.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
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
	kodyDevColdIsolates,
} from '#worker/package-runtime/kody-dev-simulation.ts'
import {
	isUnrepairablePreBindingArtifact,
	publishedArtifactNeedsPackageBindingRebuild,
} from './pre-binding-artifact-repair.ts'
import { effectivePackageAppCapabilities } from './package-app-effective-capabilities.ts'
import type { PackageAppColoArtifacts } from './package-app-colo-artifacts.ts'
import {
	hasPublishedRuntimeArtifacts,
	isRawPackageAppTemplateFor,
	type PublishedBundleArtifact,
	readRawPackageAppWorkerTemplate,
} from './published-runtime-artifacts.ts'
import { readTransferArtifactPublication } from './transfer-artifact-publications.ts'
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
	getPackageAppArtifactName,
	getPrimaryPackageAppId,
	selectPackageApp,
	getPackageAppEntryPath,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import type { PackageAppSelfFetch } from './package-app-self-fetch.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { collectPackageStorageGrantIds } from './package-storage-grants.ts'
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
	prefetchPublishedPackageAppTemplateIndex,
} from './published-bundle-artifacts.ts'
import {
	createPromiseLruCacheByBinding,
	createPublishedPackagePromiseCache,
} from '#worker/package-registry/published-package-cache.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { FetchGatewayProps } from '#worker/fetch-gateway-props.ts'
import type { PackagePreviewRuntimeIdentity } from '#worker/package-previews/runtime-identity.ts'
import type { SealedPackagePreviewMocks } from '#worker/package-previews/mock-outbound.ts'
import {
	loadPackageAppProfileGrantNeeds,
	readOnlyPackageStorageIdsOf,
} from '#worker/package-runtime/package-app-profile.ts'
import { assertWithinComputeInclude } from '#worker/entitlements/service.ts'
import { assertWithinUsageAllowance } from '#worker/entitlements/monthly-safety-caps.ts'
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
import { createPackageSecretRefKey } from '#worker/secrets/package-secret-ref.ts'
import { newRunCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import type { CredentialNeed } from '#worker/credentials/credential-needs.ts'
import { createCredentialClientRuntimeSource } from '#worker/mcp/execute-modules/credential-client-source.ts'
import { secretAuthorityHeaderName } from '#worker/secrets/secret-authority.ts'
import { gatewayRunLogWarningHeaderNames } from '#worker/secrets/path-segment-encoding-warning.ts'
import { listPackageAppOrigins } from '#worker/app-base-url.ts'
import { normalizeResponseHostname } from '#worker/package-runtime/package-app-set-cookie.ts'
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
import { runStartedByFromRequest } from '#worker/run-records/run-started-by.ts'
import {
	createPackageAppRequestVisit,
	emptyPackageAppRequestVisit,
	endPackageAppVisit,
	packageAppAnonymousVisitTicketPrefix,
	packageAppVisitTicketHeaderName,
	startPackageAppVisit,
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
	nullPackagesInvokeRewriteMessages,
	modulesContainUnboundPackagesInvokeAccess,
} from './unbound-runtime-helpers.ts'
import { modulesReferenceKodyMcp } from './package-app-mcp-preload.ts'
import { createGatewayResponseUnwrapSource } from '#mcp/sandbox-rpc-outcome.ts'
import {
	createRandomPackageBindingToken,
	packageAppBindingTokenFor,
} from './package-app-binding-token.ts'

import {
	PackageAppRuntimeBridge,
	PackageAppRuntimeBridgeRpc,
} from './package-app-bridge.ts'
import {
	packageAppEntrypointName,
	packageAppRuntimeBindingName,
	packageAppWorkerConfigName,
	type PackageAppWorkerConfig,
	type PackageAppWorkerPlatform,
} from './package-app-worker/contract.ts'
import { loadPackageAppWorkerSource } from '#worker/package-app-worker-source-load.ts'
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
}

/**
 * The entry module of a package app's Dynamic Worker: the prebuilt sandbox
 * wrapper (`./package-app-worker/entry.ts`) with this app's config bound as
 * data ahead of it and the sandbox fragments other runtimes share after it.
 * Nothing per-app is spliced into the wrapper's code.
 */
export async function createPackageAppWorkerSource(
	input: Omit<PackageAppWorkerConfig, 'platform'>,
) {
	const config: PackageAppWorkerConfig = {
		...input,
		platform: packageAppWorkerPlatform,
	}
	return [
		`const ${packageAppWorkerConfigName} = ${JSON.stringify(config)};`,
		await loadPackageAppWorkerSource(),
		createGatewayResponseUnwrapSource(),
		captureReportedCallerSource,
		// After the wrapper installs its own fetch, before any package import.
		createIntrinsicChangeDetectorSource(),
		createCredentialClientRuntimeSource(),
	]
		.map((part) => part.trim())
		.join('\n')
}

const packageAppWorkerPlatform: PackageAppWorkerPlatform = {
	runtimeModuleSpecifier: `./${runtimeModulePath}`,
	warmCpuSampleRate: packageAppWarmCpuSampleRate,
	cpuSampleChannel: packageAppCpuSampleChannel,
	requestIdHeader: packageAppRequestIdHeader,
	visitTicketHeaderName: packageAppVisitTicketHeaderName,
	anonymousVisitTicketPrefix: packageAppAnonymousVisitTicketPrefix,
	visitorHeaderName: packageAppVisitorHeaderName,
	secretAuthorityHeaderName,
	reportedCallerHeader,
	gatewayRunLogWarningHeaderNames,
	syntheticHeaderName: packageAppSyntheticHeaderName,
	syntheticHeaderValue: packageAppSyntheticHeaderValue,
	runtimeErrorHeader: packageAppRuntimeErrorHeader,
	runtimeRunIdHeader: packageAppRuntimeRunIdHeader,
	dispatchTimingHeader: packageAppDispatchTimingHeader,
	callerDisconnectGraceMs: packageAppCallerDisconnectGraceMs,
	callerDisconnectGraceExpiredLog: packageAppCallerDisconnectGraceExpiredLog,
	callerDisconnectGraceExpiredMessage:
		packageAppCallerDisconnectGraceExpiredMessage,
	clientDisconnectedErrorName: packageInvocationClientDisconnectedErrorName,
	cookieNameDroppedLabel: packageAppCookieNameDroppedLabel,
	...nullPackagesInvokeRewriteMessages,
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
function materializePackageAppWorkerOptions(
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
	/** Named app; the primary app keeps the key it always had. */
	appId?: string | null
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
		...(input.appId ? [`app:${input.appId}`] : []),
	])
}

type PackageAppCallerContext = ReturnType<typeof createMcpCallerContext> & {
	visitorProfile?: RuntimePackageAppVisitor['profile']
}

function packageAppVisitorOf(
	callerContext: PackageAppCallerContext,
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
			...(callerContext.visitorProfile
				? { profile: callerContext.visitorProfile }
				: {}),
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
	appId?: string | null
}): string {
	switch (input.mount) {
		case 'user-subdomain':
			return buildPackageAppSubdomainPath({
				kodyId: input.kodyId,
				appId: input.appId,
			})
		case 'custom-hostname':
			// Customer hosts serve the app at `/`, so assets live at `/_assets`.
			return ''
		case 'username-path':
		case undefined:
			return buildPackageAppPath({
				username: input.username,
				kodyId: input.kodyId,
				appId: input.appId,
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
		/** Named app the request addresses; omitted is the primary app. */
		appId?: string | null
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
		/** Named app the request addresses; omitted is the primary app. */
		appId?: string | null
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
			appId: input.runtime.appId,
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
		artifactName: getPackageAppArtifactName(input.manifest),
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
		appId: input.manifest.kody.appId,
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
		artifactName: getPackageAppArtifactName(input.manifest),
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
	appId?: string | null
}) {
	const manifest = resolvePackageAppManifest({
		sourceFiles: input.sourceFiles,
		savedPackage: input.savedPackage,
	})
	const app = selectPackageApp(manifest, input.appId)
	const appEntry = app ? getPackageAppEntryPath(app) : null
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

const inFlightPackageAppBuildReads = isolateState(() =>
	createPromiseLruCacheByBinding<Array<string>>({
		retainSettled: false,
		retryInFlightRejection: 'ended-request',
	}),
)

function startPackageAppBuildReads(input: {
	env: Env
	userId: OwnerId
	savedPackage: { id: string; publishedCommit: string | null }
}) {
	const { env, savedPackage } = input
	const db = env.APP_DB
	const cache =
		typeof db?.prepare === 'function'
			? inFlightPackageAppBuildReads.current.for(db)
			: undefined
	const capabilityAllowance = cache
		? cache.getOrCreate({
				cacheKey: JSON.stringify([
					'allowance',
					savedPackage.id,
					savedPackage.publishedCommit,
				]),
				create: () =>
					loadPackageAppCapabilityAllowance(db, {
						packageId: savedPackage.id,
						publishedCommit: savedPackage.publishedCommit,
					}),
			})
		: Promise.resolve([] as Array<string>)
	const readOnlyStorageIds = cache
		? cache.getOrCreate({
				cacheKey: JSON.stringify([
					'storage',
					input.userId,
					savedPackage.id,
					savedPackage.publishedCommit,
				]),
				create: () =>
					loadPackageAppReadOnlyStorageIds({
						env,
						orgId: input.userId,
						packageId: savedPackage.id,
						publishedCommit: savedPackage.publishedCommit,
					}),
			})
		: Promise.resolve([] as Array<string>)
	capabilityAllowance.catch(() => {}) // Observed by the build if admitted.
	readOnlyStorageIds.catch(() => {}) // Observed by the build if admitted.
	return { capabilityAllowance, readOnlyStorageIds }
}

type PackageAppBuildRead = {
	cacheKey: string
	reads: ReturnType<typeof startPackageAppBuildReads>
	rootLocation?: {
		packageName: string
		pending: Promise<
			Awaited<ReturnType<typeof resolvePackageAppRunLocation>> | undefined
		>
	}
	consumePublishedTemplate?: () => Promise<
		| Awaited<ReturnType<typeof readPublishedPackageAppWorkerTemplate>>
		| undefined
	>
}

function loadPackageAppRootLocation(input: {
	env: Env
	baseUrl: string
	savedPackage: { name: string }
	serverTiming?: Array<ServerTimingEntry>
	scope?: { packageId: string; ownerId: string }
	coloArtifacts?: PackageAppColoArtifacts
}) {
	return pushServerTiming(input.serverTiming, 'appLoaderRootLocation', () =>
		tracePackageAppPhase('kody.app.loader.root_location', () =>
			resolvePackageAppRunLocation({
				env: input.env,
				baseUrl: input.baseUrl,
				savedPackage: { name: input.savedPackage.name, hasApp: true },
				scope: input.scope,
				verifiedHostname: input.coloArtifacts?.hostname,
			}),
		),
	)
}

/** Start package-app build reads before manifest work completes. */
export function prefetchPackageAppBuild(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	savedPackage: { id: string; kodyId: string; name: string; sourceId: string }
	publishedCommit: string
	sourceRead?: Promise<EntitySourceRow>
	manifest: Promise<{ manifest: AuthoredPackageJson; source: EntitySourceRow }>
	coloArtifacts?: PackageAppColoArtifacts
	prefetchRootLocation?: boolean
	serverTiming?: Array<ServerTimingEntry>
	runtime: {
		servingUsername: string
		hostedOrigin: string
		mount: PackageAppMount
		appId?: string | null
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
		appId: input.runtime.appId,
	})
	if (!cacheKey || packageAppWorkerOptionsCache.get(cacheKey)) return
	return startPrefetchPackageAppBuild(input, cacheKey)
}

function startPrefetchPackageAppBuild(
	input: Parameters<typeof prefetchPackageAppBuild>[0],
	cacheKey: string,
): PackageAppBuildRead {
	const reads = startPackageAppBuildReads({
		...input,
		savedPackage: {
			...input.savedPackage,
			publishedCommit: input.publishedCommit,
		},
	})
	const isPinnedSource = (source: EntitySourceRow) =>
		source.user_id === input.userId &&
		source.id === input.savedPackage.sourceId &&
		source.published_commit === input.publishedCommit
	const rootLocationRead = input.prefetchRootLocation
		? input.sourceRead?.then((source) =>
				isPinnedSource(source)
					? loadPackageAppRootLocation({
							...input,
							scope: {
								packageId: input.savedPackage.id,
								ownerId: input.userId,
							},
						})
					: undefined,
			)
		: undefined
	rootLocationRead?.catch(() => {}) // Observed by the build if consumed.
	const buildRead: PackageAppBuildRead = {
		cacheKey,
		reads,
		...(rootLocationRead && {
			rootLocation: {
				packageName: input.savedPackage.name,
				pending: rootLocationRead,
			},
		}),
	}
	if (!hasPublishedRuntimeArtifacts(input.env)) return buildRead
	const templateIdentity = {
		sourceId: input.savedPackage.sourceId,
		publishedCommit: input.publishedCommit,
	}
	const publication = readTransferArtifactPublication(
		input.env.APP_DB,
		templateIdentity,
	)
	const rawAppInput = { env: input.env, ...templateIdentity, publication }
	const coloArtifacts = input.coloArtifacts
	const coloTemplate = coloArtifacts
		? publication.then((transferId) =>
				transferId === undefined
					? coloArtifacts.read('template', (value) =>
							isRawPackageAppTemplateFor(value, templateIdentity)
								? value
								: null,
						)
					: undefined,
			)
		: undefined
	const rawApp = coloTemplate
		? coloTemplate.then((cached) =>
				cached?.value ? null : readRawPackageAppWorkerTemplate(rawAppInput),
			)
		: readRawPackageAppWorkerTemplate(rawAppInput)
	rawApp.catch(() => {}) // Observed by the indexed template reader.
	const indexRead = input.sourceRead?.then((source) => {
		if (!isPinnedSource(source)) return
		return prefetchPublishedPackageAppTemplateIndex({
			env: input.env,
			userId: input.userId,
			sourceId: source.id,
			publishedCommit: input.publishedCommit,
		})
	})
	indexRead?.catch(() => {}) // Observed by the indexed template reader.
	const diagnostics: Array<() => void> = []
	let consumed = false
	function report(emit: () => void) {
		if (consumed) emit()
		else diagnostics.push(emit)
	}
	const publishedTemplate = input.manifest.then(
		async ({ manifest, source }) => {
			if (!isPinnedSource(source)) return undefined
			return loadPackageAppTemplate({
				...input,
				manifest,
				savedPackage: {
					sourceId: source.id,
					publishedCommit: source.published_commit,
				},
				coloTemplate,
				rawApp,
				publication,
				prefetchedIndex: await indexRead,
				diagnostics: {
					warn: (...args: Array<unknown>) =>
						report(() => console.warn(...args)),
					info: (...args: Array<unknown>) =>
						report(() => console.info(...args)),
				},
			})
		},
	)
	publishedTemplate.catch(() => {}) // Observed by the build if admitted.
	return {
		...buildRead,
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
			appId?: string | null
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
	publicContext: PackageAppWorkerPublicInput['publicContext'],
): Promise<PackageAppWorkerTemplate> {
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
	const prefetchedLocation = prefetch?.rootLocation
	const rootLocation =
		input.runtime.hostedOrigin && !input.preview
			? prefetchedLocation?.packageName === input.savedPackage.name
				? prefetchedLocation.pending.then(
						(location) => location ?? loadPackageAppRootLocation(input),
					)
				: loadPackageAppRootLocation(input)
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
		[mainModule]: await createPackageAppWorkerSource({
			preview: Boolean(input.preview),
			prodPreview: input.preview?.target === 'prod',
			previewDispatch: Boolean(input.preview?.dispatch),
			mainModule: bundled.mainModule,
			packageBindingIds: packageStorageGrantIds,
			packageBindingToken,
			rewriteNullPackagesInvoke:
				await modulesContainUnboundPackagesInvokeAccess(hydratedModules),
			preloadMcpServerNames: modulesReferenceKodyMcp(bundled.modules),
			identityOnlyOrgSlug: identityOnlyOrgSlugOf(input),
			packageAppApexHostnames: listPackageAppOrigins({
				env: input.env,
			}).map((origin) => normalizeResponseHostname(origin.hostname)),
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
		? {
				orgSlug: visitorGrantOrgSlug,
				kodyId: buildPackageAppAuthSlug({
					kodyId: input.savedPackage.kodyId,
					appId: input.runtime.appId,
				}),
			}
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
		packageAppSelfFetch: packageAppSelfFetchFor({
			input,
			hostedUrl: publicContext.hostedUrl,
			appBasePath: publicContext.appBasePath,
		}),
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
					appId: getPrimaryPackageAppId(manifest) ?? packageAppDefaultId,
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
			appId: getPrimaryPackageAppId(manifest) ?? packageAppDefaultId,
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

/**
 * Hosted builds send the app's own `<assetBasePath>/…` reads to this script's
 * package-app HTTP handler in process (see package-app-self-fetch.ts). The
 * handler makes every access decision, so this only names the app's origin.
 * Previews keep the outbound path.
 */
function packageAppSelfFetchFor(args: {
	input: { preview?: unknown; anonymousPreviewShare?: boolean }
	hostedUrl: string
	appBasePath: string
}): PackageAppSelfFetch | null {
	if (args.input.preview || args.input.anonymousPreviewShare) return null
	let origin: string
	try {
		origin = new URL(args.hostedUrl).origin
	} catch {
		return null
	}
	if (origin === 'null') return null
	return { origin, appBasePath: args.appBasePath }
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
	rawApp?: Promise<Awaited<
		ReturnType<typeof readRawPackageAppWorkerTemplate>
	> | null>
	coloTemplate?: Promise<
		Awaited<ReturnType<PackageAppColoArtifacts['read']>> | undefined
	>
	publication?: Promise<string | undefined>
	prefetchedIndex?: ReturnType<typeof prefetchPublishedPackageAppTemplateIndex>
	diagnostics?: Pick<Console, 'warn' | 'info'>
}): Promise<{
	bundled: ReturnType<typeof servePublishedAppArtifact> | null
	client: { mainModule: string } | null | undefined
} | null> {
	const publishedCommit = input.savedPackage.publishedCommit
	const appEntry = getPackageAppEntryPath(input.manifest)
	if (!publishedCommit || !appEntry) return null
	// Publish writes the template for the primary app only.
	if (getPackageAppArtifactName(input.manifest) !== null) return null
	if (!hasPublishedRuntimeArtifacts(input.env)) return null
	const templateInput = {
		env: input.env,
		userId: input.userId,
		sourceId: input.savedPackage.sourceId,
		publishedCommit,
		appEntry,
		clientEntry: getPackageAppClientEntryPath(input.manifest),
		...(input.rawApp && { rawApp: input.rawApp }),
		publication: input.publication,
		prefetchedIndex: input.prefetchedIndex,
		diagnostics: input.diagnostics,
	}
	const cached = await input.coloTemplate
	const fromCache = cached?.value
		? await loadPublishedPackageAppWorkerTemplate({
				...templateInput,
				rawApp: Promise.resolve({
					stored: cached.value,
					sourceId: templateInput.sourceId,
					publishedCommit,
					transferId: undefined,
				}),
				requireDigest: true,
			}).catch((error: unknown) => {
				console.warn('package-app-cached-template-read-failed', error)
				return null
			})
		: null
	const raw =
		cached && !fromCache?.app
			? cached.value
				? await readRawPackageAppWorkerTemplate(templateInput)
				: await input.rawApp
			: undefined
	const parts = fromCache?.app
		? fromCache
		: await loadPublishedPackageAppWorkerTemplate({
				...templateInput,
				...(cached && { rawApp: Promise.resolve(raw) }),
			})
	if (
		cached &&
		parts.app &&
		raw &&
		isRawPackageAppTemplateFor(raw.stored, templateInput)
	)
		cached.remember(raw.stored)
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

type PackageAppWorkerPublicInput = {
	publicContext: Awaited<ReturnType<typeof buildPackageAppPublicContext>>
	/** Never rejects: a failed lookup is a visit without a grant. */
	visitorGrant: ReturnType<typeof findLivePackageAppOauthGrant>
}

export async function resolvePackageAppWorkerPublicInput(
	input: Parameters<typeof buildPackageAppWorker>[0],
): Promise<PackageAppWorkerPublicInput> {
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
			? pushServerTiming(input.serverTiming, 'visitorGrant', () =>
					findLivePackageAppOauthGrant({
						db: input.env.APP_DB,
						personId: visitor.userId,
						orgUsername: orgSlug.toLowerCase(),
						kodyId: buildPackageAppAuthSlug({
							kodyId: input.savedPackage.kodyId,
							appId: input.runtime.appId,
						}),
					}).catch((error: unknown) => {
						console.warn('package-app-visitor-grant-lookup-failed', error)
						return null
					}),
				)
			: Promise.resolve(null)
	return { publicContext, visitorGrant }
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
	publicInput?: () => Promise<PackageAppWorkerPublicInput>
	deferVisit?: boolean
	preview?: SealedPackageAppPreview
	anonymousPreviewShare?: boolean
	runtime: {
		callerContext: PackageAppCallerContext
		servingUsername?: string
		hostedOrigin?: string
		mount?: PackageAppMount
		/** Named app the request addresses; omitted is the primary app. */
		appId?: string | null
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
			// The breaker can check other limits after serving. Prepaid funds
			// must still be available before this invocation starts.
			await assertWithinUsageAllowance(input.env, billedOrgId, new Date())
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
		const { publicContext, visitorGrant } = await (input.publicInput?.() ??
			resolvePackageAppWorkerPublicInput(input))
		// Realtime caches this lookup across events, so finish it in this one.
		if (input.deferVisit) await visitorGrant
		const { orgSlug, visitor } = packageAppVisitorOf(
			input.runtime.callerContext,
			input.runtime.servingUsername,
		)
		const waitUntil = input.waitUntil ?? scheduleWorkerWaitUntil
		const visitOwner = {
			userId: input.userId,
			orgSlug:
				input.preview?.target === 'prod'
					? identityOnlyOrgSlugOf(input)
					: orgSlug,
			email: input.runtime.callerContext.user?.email ?? '',
			displayName:
				input.runtime.callerContext.user?.displayName ??
				`package:${input.savedPackage.id}`,
		}
		const visitVisitor = input.preview && !input.preview.target ? null : visitor
		const requireAnonymousTicket =
			Boolean(input.preview) ||
			input.runtime.needsAnonymousCredentialVisit === true ||
			(input.runtime.openedCredentialClientCount ?? 0) > 0
		// The insert needs nothing from the grant read, so they run together.
		const startedVisit =
			!input.deferVisit && !input.preview && visitVisitor
				? startPackageAppVisit(input.env.APP_DB)
				: null
		const createVisit = async () => {
			const grant = await visitorGrant
			if (grant) {
				waitUntil(
					notePackageAppOauthGrantUse({
						db: input.env.APP_DB,
						grant,
					}).catch((error: unknown) => {
						console.warn('package-app-grant-last-used-failed', error)
					}),
				)
			}
			return await pushServerTiming(input.serverTiming, 'appLoaderVisit', () =>
				createPackageAppRequestVisit({
					env: input.env,
					visitor: visitVisitor,
					owner: visitOwner,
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
					grantId: grant?.id ?? input.runtime.executorVisit?.grantId ?? null,
					scopes: grant?.scopes ??
						input.runtime.executorVisit?.scopes ?? ['profile'],
					executorVisitor: input.preview
						? null
						: (input.runtime.executorVisit?.visitor ?? null),
					requireAnonymousTicket,
					deferAnonymousTicket:
						!input.preview && input.runtime.deferAnonymousTicket,
					startedVisit,
				}),
			)
		}
		const deferredVisit =
			input.deferVisit &&
			(visitVisitor || requireAnonymousTicket || input.runtime.executorVisit)
				? createVisit
				: null
		const realtimeStartedBy =
			input.deferVisit && visitVisitor ? runStartedByFromRequest(request) : null
		const visitPending = input.deferVisit
			? Promise.resolve(emptyPackageAppRequestVisit(visitOwner))
			: createVisit()
		const buildWithVisit = async <Build>(build: Promise<Build>) => {
			try {
				return await Promise.all([build, visitPending])
			} catch (error) {
				waitUntil(
					startedVisit
						? startedVisit.stored.then(
								() => endPackageAppVisit(input.env.APP_DB, startedVisit.nonce),
								// A failed insert left no row; Promise.all reports it.
								() => {},
							)
						: visitPending.then(
								(visit) =>
									endPackageAppVisit(input.env.APP_DB, visit.nonce, visit),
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
			appId: input.runtime.appId,
			...publicContext,
		})
		const surface = input.surface ?? 'app_fetch'
		const tailPropsFor = (workerId: string | null) =>
			input.preview
				? null
				: packageAppUsageTailProps({
						userId: input.userId,
						workerId,
						savedPackage: input.savedPackage,
					})
		if (!cacheKey) {
			const [template, requestVisit] = await buildWithVisit(
				buildPackageAppWorkerOptionsUncached(input, null, publicContext),
			)
			const tailProps = tailPropsFor(null)
			return {
				stub: input.env.APP_LOADER.load(
					materializePackageAppWorkerOptions(
						template,
						requestVisit,
						tailProps ? [createPackageAppUsageTail(tailProps)] : null,
					),
				),
				entrypointName: packageAppEntrypointName,
				visit: requestVisit,
				deferredVisit,
				realtimeStartedBy,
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
							publicContext,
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
			).then(async (build) => {
				await pushServerTiming(input.serverTiming, 'appLoaderWasmPolicy', () =>
					assertWorkerModulesWasmAllowed(
						input.env,
						build.template.options.modules,
					),
				)
				return build
			}),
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
		// The tail meters customer CPU and independently samples Activity.
		// A changed tail needs a fresh isolate but never a new worker day.
		const usageTailProps = tailPropsFor(build.workerId)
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
					workerOptions: loadOptions(),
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
			deferredVisit,
			realtimeStartedBy,
			loaderCallback,
		}
	})
}

function packageAppUsageTailProps(input: {
	userId: OwnerId
	workerId: string | null
	savedPackage: { id: string; name?: string | null }
}): DynamicWorkerUsageTailProps | null {
	if (!workerExports || !('DynamicWorkerUsageTail' in workerExports)) {
		return null
	}
	return {
		userId: input.userId,
		// Uncached apps have no worker id. Never mint a worker day for this fallback.
		workerId: input.workerId ?? input.savedPackage.id,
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
	return withRequestBilling(
		{
			...callerContext,
			...(visitor?.profile ? { visitorProfile: visitor.profile } : {}),
		},
		input.billing,
	)
}
