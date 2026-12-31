import { claimAppGuide } from '#mcp/capabilities/packages/app-guide.ts'
import type { PublisherAssets } from '#worker/publish-offload/asset-upload.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RoutedBuild } from '#worker/publish-offload/build-contract.ts'
import { showBuildOrigin } from '#worker/publish-offload/policy.ts'
import {
	getPublishBuild,
	rejectPublishBuild,
	resolveUploadedPublishBuildForPublish,
	type UploadedPublishBuildRef,
} from '#worker/publish-offload/store.ts'
import {
	type OwnerId,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import { durablePublishWorkflowCode } from '#worker/package-runtime/durable-publish-result.ts'
import { loadDurableCredentialNeedsApproval } from '#worker/credentials/durable-credential-needs-approval.ts'
import { servingLegacyMigrationPublishFields } from '#worker/credentials/legacy-migration-approvals.ts'
import { legacyMigrationOutcomeSchema } from '#worker/credentials/legacy-migration-outcomes.ts'
import { resolvePackageApprovalRequest } from '#worker/package-capabilities/approval-requests-repo.ts'
import { repoCheckKinds } from '#worker/repo/checks.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { resolveHostedPackageAppUrl } from '@kody-internal/shared/public-urls.ts'
import { resolvePublicPackageAppLocation } from '#worker/package-app-public-url.ts'
import {
	McpCallerError,
	isMcpCallerError,
} from '#worker/errors/caller-error.ts'
import { readLastCheckStep } from '#worker/repo/isolated-check-phases.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { dispatchDurableRun } from '#mcp/capabilities/durable-escalation.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	durableObjectResetRetriesExhaustedMessage,
	isDurableObjectIsolateResourceLimitResetError,
	isTransientDurableObjectResetError,
} from '#worker/durable-object-reset-retry.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { notePackageAppPublishRequester } from '#worker/package-runtime/package-app-authority.ts'
import {
	externalPublishResourceLimitMessage,
	isPublishUserComputeLimitFailure,
	type RepoCheckStep,
} from '#worker/repo/isolated-runner-limit-message.ts'
import { getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import {
	getPackageNameLeaf,
	packageIdLookupDescription,
	packageKodyIdOptionalInput,
	packageNameLookupDescription,
} from '#worker/package-registry/package-name.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import {
	knownUnmappableCredentials,
	loadOnePackageUnmappableCredentials,
	unmappableCredentialOwnerNotice,
} from '#worker/credentials/package-unmappable-credentials.ts'
import { resolvePublicUsername } from '#worker/identity/user-lookup.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { requestLineage } from '#worker/request-context/request-context.ts'
import {
	annotateStaticDependentsWithSecretMounts,
	appendSecretMountCompatNotice,
} from '#worker/package-runtime/secret-mount-compat.ts'
import {
	getStaticPackageDependentsSummary,
	type StaticPackageDependentsSummary,
} from '#worker/package-runtime/static-package-dependents.ts'
import {
	packageOwnerEntitlementEmail,
	resolvePackageOwnerContext,
} from '#worker/package-registry/package-owner.ts'
import type { EnablementHintTrigger } from '#worker/enablements/enablement-agent-hints.ts'
import { listPublisherEnablementGaps } from '#worker/enablements/publisher-enablement-gaps.ts'
import {
	buildPackageTestHints,
	type PackageTestHints,
} from '#worker/package-registry/package-test-hints.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { resolveArtifactSourceHead } from '#worker/repo/artifacts.ts'
import { routes } from '#universal/routes.ts'
import {
	buildArtifactsHeadChangedBeforePublishMessage,
	isArtifactsHeadChangedBeforePublishMessage,
} from '#worker/repo/publish-concurrency-caller-error.ts'
import { assertPackagePublishCurrent } from '#mcp/capabilities/repo/assert-package-publish-current.ts'
import {
	rebuildPublishedPackageArtifactsViaRepoSession,
	UploadedBuildRejection,
} from '#mcp/capabilities/repo/package-artifact-rebuild.ts'
import { settleFailedPublishRebuild } from '#mcp/capabilities/repo/settle-failed-publish-rebuild.ts'
import {
	mergePublishPhaseTimings,
	timePublishExternalPushPhase,
	withPublishAttemptTotalMs,
	type PublishPhaseTimings,
} from '#worker/repo/publish-phase-timing.ts'
import { destructiveOverwriteConfirmationDescription } from '#worker/repo/source-safety-policy.ts'
import { secretPageOrgSlugFromCaller } from '#worker/secrets/package-approval-url.ts'
import {
	buildPendingPackageSecretApprovalsSummary,
	type PendingPackageSecretApprovalsSummary,
} from '#worker/secrets/pending-package-secret-approvals.ts'
import { buildCredentialAllowedPackagesPublishWarningNotice } from '#worker/credentials/credential-allowed-packages-publish-warning.ts'
import { loadPublishedEntitySource } from '#worker/repo/published-source.ts'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import { createCredentialNeedsApprovalMessage } from '#worker/credentials/credential-needs-approval.ts'
import type { ApprovalViewer } from '#worker/approval-bundles/item-views.ts'
import {
	bundlePausedPublishes,
	pausedPublishBundleMessage,
} from '#worker/approval-bundles/paused-publishes.ts'
import { optionalApprovalViewerForCaller } from './approval-bundle-shared.ts'
import {
	heldForApprovalStatusDescription,
	heldForApprovalStatusShape,
	appAccessApprovalNoticeSchema,
	loadAppAccessApprovalNotice,
	loadHeldForApprovalPublishStatus,
	type HeldForApprovalPublishStatus,
} from './held-for-approval-publish-status.ts'
import {
	credentialNeedChangeSchema,
	pendingPackageSecretApprovalsSchema,
} from './shared.ts'
import { resolveOwnedPackageSource } from './resolve-package-source.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	reportCapabilityProgress,
	type McpReportProgress,
} from '#mcp/progress.ts'
import { isUserCodeError } from '#worker/user-code-error.ts'
import {
	readPromotedVersionFromManifest,
	resolveListingBehindPublishHint,
} from '#worker/community/resolve-listing-behind-publish-hint.ts'
import { buildUpdatePublicListingHref } from '#universal/update-public-listing.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const publishBuildRoutingAttemptSchema = z.object({
	target: z.string(),
	name: z.string().optional(),
	outcome: z.string(),
	reason: z.string().optional(),
})

const publishBuildRoutingInputSchema = z.object({
	via: z.string(),
	fellBackToCloud: z.boolean(),
	reason: z.string().nullable(),
	attempts: z.array(publishBuildRoutingAttemptSchema),
})

type PublishBuildCloudRouting = z.infer<typeof publishBuildRoutingInputSchema>

const inputSchema = z.object({
	assets_build_id: z
		.string()
		.regex(/^pb_[a-f0-9]{24}$/)
		.optional(),
	assets_manifest_digest: z
		.string()
		.regex(/^[a-f0-9]{64}$/)
		.optional()
		.describe('Restore a previously served asset manifest for this package.'),
	package_id: z.string().min(1).optional().describe(packageIdLookupDescription),
	name: z.string().min(1).optional().describe(packageNameLookupDescription),
	kody_id: packageKodyIdOptionalInput(),
	allow_force: z.boolean().optional().default(false),
	confirm_destructive_overwrite: z
		.boolean()
		.optional()
		.default(false)
		.describe(destructiveOverwriteConfirmationDescription),
	/**
	 * Tip at the start of the interactive publish request that dispatched the
	 * durable workflow. Honored only when executionOrigin is background
	 * (durable re-entry). Interactive callers are ignored so a null/spoofed
	 * optional field cannot force published for a true no-op tip. The
	 * capability stamps this into durableParams; agents must not set it.
	 */
	baseline_published_commit: z.string().nullable().optional(),
	/** The Artifacts HEAD this durable run was enqueued for. */
	expected_head: z.string().min(1).optional(),
	credential_needs_approval_request_id: z.string().min(1).optional(),
	publish_build_id: z
		.string()
		.min(1)
		.optional()
		.describe(
			'The id of a publish build whose bundles were built by the Kody CLI or an execution context and uploaded for this exact commit. The server re-runs the cheap checks, verifies the uploaded tree and bundles, and only then serves the commit. Set by `kody package publish --build local|context`; agents should not set it by hand.',
		),
	context: z
		.string()
		.trim()
		.min(1)
		.optional()
		.describe(
			'Execution context name or id to build this publish on, or "cloud". Overrides the package\'s kody.publish.execution.context binding and your chain, and never falls back. Without it, a bound package builds only on its bound context, and any other package follows your execution context chain like execute (contexts in order, Kody cloud last unless the chain is strict).',
		),
	/**
	 * Internal durable handoff: routing decision when the durable publish built
	 * on Kody cloud. Stamped by the publish workflow; agents must not set it.
	 */
	publish_build_routing: publishBuildRoutingInputSchema.optional(),
	// The workflow supplies this checkpoint. It grants no access to an upload.
	publish_build_contract: z
		.strictObject({
			version: z.literal(1),
			builder: z.enum(['cloud', 'context', 'provider']),
			buildId: z.string().min(1),
			packageId: z.string().min(1),
			commit: z.string().min(1),
			assetDirectory: z.string().nullable(),
			targetsSha256: z.string().regex(/^[a-f0-9]{64}$/),
		})
		.optional(),
})

const externalPublishRetryDelaysMs = [100, 500] as const

const publishBuildOriginSchema = z
	.object({
		origin: z.enum(['cloud', 'cli', 'context', 'provider']),
		context_name: z.string().nullable(),
		fell_back_to_cloud: z.boolean().optional(),
		fallback_reason: z.string().nullable().optional(),
		attempts: z.array(publishBuildRoutingAttemptSchema).optional(),
	})
	.describe(
		"Where this version was built: Kody cloud, the publisher's CLI (--build local), or one of their execution contexts (--build context or chain). Includes fell_back_to_cloud, fallback_reason, and attempts when chain routing fell back to cloud.",
	)

/**
 * The person publishing. Durable re-entry runs as the package-owning org
 * (`resolveBackgroundMcpUser(payload.userId)`), so a team package's caller
 * user is the org there; the person who made the build is the lineage actor.
 */
export function publishRequesterPersonId(
	callerContext: Pick<Partial<McpCallerContext>, 'user' | 'request'>,
) {
	return (
		callerContext.request?.actor?.userId ?? requireMcpUser(callerContext).userId
	)
}

/** Memory/CPU limit errors {@link throwIfExternalPublishResourceLimit} turns terminal. */
function isExternalPublishResourceLimitError(error: unknown) {
	if (isMcpCallerError(error)) return false
	if (isDurableObjectIsolateResourceLimitResetError(error)) return true
	return isPublishUserComputeLimitFailure(error)
}

function throwIfExternalPublishResourceLimit(
	error: unknown,
	step: RepoCheckStep | null = null,
	offloadedBuild = false,
	lastObservedStep: string | null = null,
): never | void {
	if (isMcpCallerError(error)) throw error
	if (isDurableObjectIsolateResourceLimitResetError(error)) {
		throw new McpCallerError(
			isPublishUserComputeLimitFailure(error)
				? getErrorMessage(error)
				: externalPublishResourceLimitMessage(
						step,
						offloadedBuild,
						lastObservedStep,
					),
			{ cause: error },
		)
	}
	const message = getErrorMessage(error)
	// A publish step that hit the limit in its own throwaway isolate: the
	// message already names the step and what to do, and a retry of the
	// same tree would hit it again.
	if (isPublishUserComputeLimitFailure(error)) {
		throw new McpCallerError(message, { cause: error })
	}
}

function bundleCheckFailedFromRebuildError(error: unknown) {
	return {
		kind: 'bundle' as const,
		ok: false as const,
		message: getErrorMessage(error),
	}
}

function failureDuringPublishPhase(error: unknown, phase: string) {
	const ErrorType = isMcpCallerError(error) ? McpCallerError : Error
	return new ErrorType(`Failed while ${phase}: ${getErrorMessage(error)}`, {
		cause: error,
	})
}

function logExternalPublishRetry(input: {
	sourceId: string
	repoId: string
	packageId: string
	newCommit: string
	attempt: number
	nextDelayMs: number
	willRetry: boolean
	error: unknown
}) {
	// Per-attempt resets stay out of Sentry issues (exhausted retries still
	// throw and remain visible). Breadcrumb + structured warn keep CPU/memory
	// resets searchable in telemetry without opening a ticket per blip.
	const errorMessage = getErrorMessage(input.error)
	const payload = {
		message: 'packagePublishExternalPush transient Durable Object reset',
		sourceId: input.sourceId,
		repoId: input.repoId,
		packageId: input.packageId,
		newCommit: input.newCommit,
		attempt: input.attempt,
		nextDelayMs: input.nextDelayMs,
		willRetry: input.willRetry,
		errorMessage,
	}
	console.warn(JSON.stringify(payload))
	// Workers Sentry SDK exposes addBreadcrumb; unit tests may not mock it.
	if (typeof Sentry.addBreadcrumb === 'function') {
		Sentry.addBreadcrumb({
			category: 'package.publish',
			level: 'warning',
			message: payload.message,
			data: payload,
		})
	}
}

async function delay(ms: number) {
	await new Promise((resolve) => setTimeout(resolve, ms))
}

const checkSchema = z.object({
	kind: z.enum(repoCheckKinds),
	ok: z.boolean(),
	message: z.string(),
	failureOrigin: z
		.enum(['platform', 'author'])
		.optional()
		.describe(
			'platform when Kody infrastructure failed the check, not the package; retry instead of editing it.',
		),
})

const staticDependentItemSchema = z
	.object({
		package_id: z
			.string()
			.describe('Saved package id of the dependent package.'),
		kody_id: z.string().describe('Package name leaf of the dependent package.'),
		name: z
			.string()
			.describe('Scoped package.json name of the dependent package.'),
		source_id: z
			.string()
			.describe('Repo-backed source id for the dependent package.'),
		published_commit: z
			.string()
			.nullable()
			.describe('Current published commit of the dependent package.'),
		stale: z
			.boolean()
			.describe(
				"True when at least one dependent bundle artifact captured a dependency commit that differs from the package's current published commit.",
			),
		artifact_count: z
			.number()
			.int()
			.nonnegative()
			.describe(
				'Number of published bundle artifacts that reference this dependency.',
			),
		entrypoints: z
			.array(z.string())
			.describe(
				'Bounded list of dependent bundle entrypoints referencing this dependency.',
			),
		entrypoints_truncated: z
			.boolean()
			.describe(
				'True when the dependent has more matching entrypoints than returned.',
			),
		bundled_dependency_commit: z
			.string()
			.nullable()
			.describe(
				'Dependency commit captured in the dependent bundle, or null when matching artifacts have mixed or missing commits.',
			),
		current_dependency_commit: z
			.string()
			.describe(
				'Current published commit for the referenced dependency package.',
			),
		recommended_action: z
			.string()
			.describe('Agent guidance for this dependent package.'),
	})
	.describe('A direct static dependent package from persisted bundle metadata.')

const staticDependentsSchema = z
	.object({
		total: z
			.number()
			.int()
			.nonnegative()
			.describe('Total direct static dependent packages found.'),
		stale: z
			.number()
			.int()
			.nonnegative()
			.describe(
				'Count of direct static dependent packages with stale bundled snapshots.',
			),
		truncated: z
			.boolean()
			.describe(
				'True when more dependent packages exist than are returned in items.',
			),
		items: z
			.array(staticDependentItemSchema)
			.describe('Bounded direct static dependent package summaries.'),
		recommended_next_action: z
			.string()
			.describe(
				'Agent guidance explaining whether to inspect or republish dependents. Kody does not republish dependents automatically.',
			),
	})
	.describe(
		'Bounded summary of saved packages whose published bundles statically captured this package through kody:@ imports.',
	)

const packageTestHintsSchema = z.object({
	app: z.string().optional(),
	subscriptions: z
		.array(
			z.object({
				topic: z.string(),
				snippet: z.string(),
			}),
		)
		.optional(),
	enablements: z
		.object({
			message: z
				.string()
				.describe(
					'Agent-directed message: ask the user whether to enable each listed trigger, with the exact enablementEnable call (or Approve for webhooks/email).',
				),
			triggers: z.array(
				z.object({
					kind: z.enum(['cron', 'subscription', 'webhook']),
					name: z.string(),
					reason: z.enum(['missing', 'paused']),
					call: z
						.string()
						.nullable()
						.describe(
							'Exact enablementEnable call when applicable; null for Approve-only triggers.',
						),
				}),
			),
		})
		.optional(),
})

const publishPhaseTimingsSchema = z
	.object({
		clone_ms: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.describe(
				'Milliseconds spent cloning Artifacts HEAD into the publish workspace. Omitted when this attempt did not clone.',
			),
		checks_typecheck_ms: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.describe(
				'Milliseconds spent in the publish typecheck phase. Omitted when typecheck did not run (for example already_published).',
			),
		checks_bundle_ms: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.describe(
				'Milliseconds spent in the publish bundle-check phase. Distinct from rebuild_ms. Omitted when bundle check did not run, including when full esbuild validation is deferred to rebuild.',
			),
		rebuild_ms: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.describe(
				'Milliseconds spent rebuilding published package artifacts after checks, or confirming they match this commit. Distinct from checks_bundle_ms.',
			),
		dependents_ms: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.describe(
				'Milliseconds spent indexing static dependents, hosted app URL, test hints, and pending secret approvals.',
			),
		total_ms: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.describe(
				'Milliseconds from the start of this publish attempt until the result was ready. On status dispatched, this is time-to-dispatch.',
			),
	})
	.describe(
		'Coarse packagePublishExternalPush phase timings in milliseconds. Field names are stable. Omitted keys mean that phase did not run in this result. checks_bundle_ms and rebuild_ms stay separate.',
	)

const communityListingBehindHintSchema = z
	.object({
		pinnedVersion: z.string().nullable(),
		promotedVersion: z.string().nullable(),
		behind: z.literal(true),
		updateHint: z.string(),
		updateUrl: z.string(),
	})
	.describe(
		'Present when this package has a public community listing whose pinned snapshot is still behind the published commit after promote auto-sync. Rare; a background backfill retries. No manual republish step is required.',
	)

const allowedPackagesPublishNoticeSchema = z
	.string()
	.nullable()
	.optional()
	.describe(
		'Warning when this package fills a user credential whose allowed-packages list excludes it. Kody denies those uses at runtime for every package, including self-authored and adopted ones. Null/omitted when there is nothing to warn about. Does not block publish.',
	)

const oidcWebhookPublishNoticeSchema = z
	.string()
	.optional()
	.describe(
		'Warning for existing oidc-jwt webhooks without a sender pin. Does not block publish.',
	)

const artifactsRebuiltSchema = z
	.boolean()
	.describe(
		'True when this already_published result still rebuilt one or more package bundle artifacts (true no-op tip that still repaired leftovers). False when every target was already current. Only present on already_published; a tip move relative to the pre-request tip always returns published.',
	)

const checksRerunSchema = z
	.boolean()
	.optional()
	.describe(
		'True when tip already matched HEAD but publish checks were re-run because the stored check/stamp used an older checker version (or a prior attempt never sealed success). False/omitted on a true no-op (same commit, current checker, prior success).',
	)

const alreadyPublishedMessageSchema = z
	.string()
	.optional()
	.describe(
		'When checks_rerun is true, explains that same-commit checks were re-validated and the stamp refreshed. Omitted on a true no-op.',
	)

const externalPushRestoreSentryScope =
	'packagePublishExternalPush.restore-after-rebuild-failure'

/**
 * Tip moved relative to the call that dispatched this durable run. An
 * earlier attempt of the durable step may have advanced D1 before this
 * re-entry, so RepoSession tip==HEAD alone is not enough to call the result a
 * no-op.
 */
function publishTipMovedRelativeToBaseline(input: {
	baselinePublishedCommit: string | null | undefined
	publishedCommit: string
}) {
	return (input.baselinePublishedCommit ?? null) !== input.publishedCommit
}

const outputSchema = z.discriminatedUnion('status', [
	z.object({
		status: z.literal('already_published'),
		unmappable_credentials_notice: z
			.string()
			.nullable()
			.optional()
			.describe(
				'Set when the package has unmappable credentials: explains that changes and publishes are owner-only unless a grant allows them, and how to allow one collaborator.',
			),
		published_commit: z.string().nullable(),
		artifacts_rebuilt: artifactsRebuiltSchema,
		checks_rerun: checksRerunSchema,
		message: alreadyPublishedMessageSchema,
		hosted_app_url: z.string().nullable(),
		test_hints: packageTestHintsSchema.optional(),
		static_dependents: staticDependentsSchema,
		pending_secret_package_approvals: pendingPackageSecretApprovalsSchema,
		allowed_packages_publish_notice: allowedPackagesPublishNoticeSchema,
		oidc_webhook_publish_notice: oidcWebhookPublishNoticeSchema,
		credential_supplier_alias_notice: z.string().optional(),
		legacy_placeholder_publish_notice: z.string().optional(),
		legacy_credential_migration: z
			.array(legacyMigrationOutcomeSchema)
			.optional(),
		app_guide: z.string().optional(),
		app_access_approval_notice: appAccessApprovalNoticeSchema,
		listing: communityListingBehindHintSchema.optional(),
		phase_timings: publishPhaseTimingsSchema,
		build_origin: publishBuildOriginSchema.optional(),
	}),
	z.object({
		status: z.literal('not_fast_forward'),
		previous_commit: z.string(),
		published_commit: z.string(),
		message: z.string(),
	}),
	z.object({
		status: z.literal('protected'),
		previous_commit: z.string().nullable(),
		pending_commit: z.string(),
		merge_request_url: z.string(),
		message: z.string(),
	}),
	z.object({
		status: z.literal('approval_required'),
		previous_commit: z.string().nullable(),
		pending_commit: z
			.string()
			.describe(
				'HEAD commit that passed checks. The previously published commit keeps serving until the owner approves this one.',
			),
		approval_url: z.string(),
		approval_bundle_url: z
			.string()
			.optional()
			.describe(
				'Present when other paused publishes also wait on the owner: one page that approves them together.',
			),
		credential_need_changes: z.array(credentialNeedChangeSchema),
		message: z.string(),
	}),
	z.object({
		status: z.literal('checks_failed'),
		failed_checks: z.array(checkSchema),
		manifest: z
			.unknown()
			.nullable()
			.describe(
				'Parsed package.json when available; null when the manifest itself failed validation or was missing.',
			),
		run_id: z
			.string()
			.optional()
			.describe(
				'Deprecated and no longer returned: it was an internal check-attempt id that runGet cannot load. Use packageRunResult for a dispatched publish.',
			),
	}),
	z.object({
		status: z.literal('published'),
		unmappable_credentials_notice: z
			.string()
			.nullable()
			.optional()
			.describe(
				'Set when the package has unmappable credentials: explains that changes and publishes are owner-only unless a grant allows them, and how to allow one collaborator.',
			),
		previous_commit: z.string().nullable(),
		published_commit: z.string(),
		manifest: z.unknown(),
		checks: z.array(checkSchema),
		hosted_app_url: z.string().nullable(),
		test_hints: packageTestHintsSchema.optional(),
		static_dependents: staticDependentsSchema,
		pending_secret_package_approvals: pendingPackageSecretApprovalsSchema,
		allowed_packages_publish_notice: allowedPackagesPublishNoticeSchema,
		oidc_webhook_publish_notice: oidcWebhookPublishNoticeSchema,
		credential_supplier_alias_notice: z.string().optional(),
		legacy_placeholder_publish_notice: z.string().optional(),
		legacy_credential_migration: z
			.array(legacyMigrationOutcomeSchema)
			.optional(),
		app_guide: z.string().optional(),
		app_access_approval_notice: appAccessApprovalNoticeSchema,
		listing: communityListingBehindHintSchema.optional(),
		phase_timings: publishPhaseTimingsSchema,
		build_origin: publishBuildOriginSchema.optional(),
	}),
	z
		.object({
			status: z.literal('held_for_approval'),
			unmappable_credentials_notice: z.string().nullable().optional(),
			previous_commit: z
				.string()
				.nullable()
				.describe('The package tip before this publish request.'),
			...heldForApprovalStatusShape,
			hosted_app_url: z.string().nullable(),
			test_hints: packageTestHintsSchema.optional(),
			static_dependents: staticDependentsSchema,
			pending_secret_package_approvals: pendingPackageSecretApprovalsSchema,
			allowed_packages_publish_notice: allowedPackagesPublishNoticeSchema,
			oidc_webhook_publish_notice: oidcWebhookPublishNoticeSchema,
			credential_supplier_alias_notice: z.string().optional(),
			legacy_placeholder_publish_notice: z.string().optional(),
			app_guide: z.string().optional(),
			app_access_approval_notice: appAccessApprovalNoticeSchema,
			listing: communityListingBehindHintSchema.optional(),
			phase_timings: publishPhaseTimingsSchema,
			build_origin: publishBuildOriginSchema.optional(),
		})
		.describe(heldForApprovalStatusDescription),
	z.object({
		status: z.literal('dispatched'),
		workflow_id: z.string(),
		workflow_name: z.string(),
		idempotency_key: z.string(),
		run_status: z.string().nullable(),
		message: z.string(),
		phase_timings: publishPhaseTimingsSchema,
		build_origin: publishBuildOriginSchema.optional(),
	}),
])

type PublishExternalPushResult = z.infer<typeof outputSchema>

/** Builds report where they ran and any chain fallback reason. */
function buildOriginField(
	uploadedBuild: UploadedPublishBuildRef | null | undefined,
	cloudRouting?: PublishBuildCloudRouting | null,
) {
	if (!showBuildOrigin) return {}
	if (uploadedBuild) {
		return {
			build_origin: {
				origin: uploadedBuild.origin,
				context_name: uploadedBuild.contextName ?? null,
				fell_back_to_cloud: false,
			},
		}
	}
	if (!cloudRouting) return {}
	return {
		build_origin: {
			origin: 'cloud' as const,
			context_name: null,
			fell_back_to_cloud: cloudRouting.fellBackToCloud,
			...(cloudRouting.fellBackToCloud && cloudRouting.reason
				? { fallback_reason: cloudRouting.reason }
				: {}),
			...(cloudRouting.attempts.length > 0
				? { attempts: cloudRouting.attempts }
				: {}),
		},
	}
}

type PublishedResult = Extract<
	PublishExternalPushResult,
	{ status: 'published' }
>

/**
 * Fields every status whose commit was recorded (published,
 * already_published, held_for_approval) returns, so a new optional field
 * cannot land on only one path.
 */
function publishRecordedFields(input: {
	extras: {
		hosted_app_url: PublishedResult['hosted_app_url']
		testHints?: PublishedResult['test_hints'] | null
		static_dependents: PublishedResult['static_dependents']
		pending_secret_package_approvals: PublishedResult['pending_secret_package_approvals']
		allowed_packages_publish_notice: PublishedResult['allowed_packages_publish_notice']
		oidc_webhook_publish_notice?: string | null
		credential_supplier_alias_notice?: string
		legacy_placeholder_publish_notice?: string
		app_access_approval_notice: string | null
		held: HeldForApprovalPublishStatus | null
		listing?: PublishedResult['listing'] | null
	}
	phaseTimings: PublishPhaseTimings
	uploadedBuild: UploadedPublishBuildRef | null | undefined
	cloudRouting?: PublishBuildCloudRouting | null
}) {
	const { extras } = input
	return {
		hosted_app_url: extras.hosted_app_url,
		...(extras.testHints ? { test_hints: extras.testHints } : {}),
		static_dependents: extras.static_dependents,
		pending_secret_package_approvals: extras.pending_secret_package_approvals,
		allowed_packages_publish_notice: extras.allowed_packages_publish_notice,
		legacy_placeholder_publish_notice: extras.legacy_placeholder_publish_notice,
		...(extras.oidc_webhook_publish_notice
			? { oidc_webhook_publish_notice: extras.oidc_webhook_publish_notice }
			: {}),
		...(extras.credential_supplier_alias_notice
			? {
					credential_supplier_alias_notice:
						extras.credential_supplier_alias_notice,
				}
			: {}),
		...(extras.app_access_approval_notice
			? { app_access_approval_notice: extras.app_access_approval_notice }
			: {}),
		...(extras.listing ? { listing: extras.listing } : {}),
		phase_timings: input.phaseTimings,
		...buildOriginField(input.uploadedBuild, input.cloudRouting),
	}
}

function buildPublishPhaseTimings(input: {
	startedAt: number
	fromPublish?: PublishPhaseTimings
	rebuildMs: number
	dependentsMs: number
}): PublishPhaseTimings {
	return withPublishAttemptTotalMs(
		mergePublishPhaseTimings(input.fromPublish, {
			rebuild_ms: input.rebuildMs,
			dependents_ms: input.dependentsMs,
		}),
		input.startedAt,
	)
}

function readPackageTestHintsFromManifest(input: {
	manifest: unknown
	packageId: string
	kodyId?: string | null
	enablementTriggers?: ReadonlyArray<EnablementHintTrigger>
}): PackageTestHints | undefined {
	const { manifest } = input
	if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
		return undefined
	}
	const kody = Reflect.get(manifest, 'kody')
	if (!kody || typeof kody !== 'object' || Array.isArray(kody)) return undefined
	const subscriptions = Reflect.get(kody, 'subscriptions')
	return buildPackageTestHints({
		packageId: input.packageId,
		kodyId: input.kodyId,
		hasApp: Reflect.get(kody, 'app') !== undefined,
		subscriptionTopics:
			subscriptions &&
			typeof subscriptions === 'object' &&
			!Array.isArray(subscriptions)
				? Object.keys(subscriptions)
				: [],
		enablementTriggers: input.enablementTriggers,
	})
}

async function resolvePublishEnablementTriggers(input: {
	env: Env
	baseUrl: string
	ownerUserId: OwnerId
	packageId: string
	publisherUserId: string
}) {
	try {
		return await listPublisherEnablementGaps({
			env: input.env,
			baseUrl: input.baseUrl,
			ownerUserId: input.ownerUserId,
			packageId: input.packageId,
			publisherUserId: personIdFromStored(input.publisherUserId),
		})
	} catch (error) {
		console.warn('publish-enablement-gaps-failed', error)
		return []
	}
}

async function getPublishedPackageTestHints(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	sourceId: string
	packageId: string
	kodyId: string
	publisherUserId: string
}) {
	try {
		const published = await loadPublishedEntitySource({
			env: input.env,
			userId: input.userId,
			sourceId: input.sourceId,
		})
		const packageJson = published.files['package.json']
		if (!packageJson) return undefined
		const enablementTriggers = await resolvePublishEnablementTriggers({
			env: input.env,
			baseUrl: input.baseUrl,
			ownerUserId: input.userId,
			packageId: input.packageId,
			publisherUserId: input.publisherUserId,
		})
		return readPackageTestHintsFromManifest({
			manifest: JSON.parse(packageJson),
			packageId: input.packageId,
			kodyId: input.kodyId,
			enablementTriggers,
		})
	} catch (error) {
		reportHandledError('get-published-package-test-hints', error)
		return undefined
	}
}

/**
 * The publish renames the saved package to the published manifest name, so
 * links in the result read the row again instead of the pre-publish name.
 */
async function readPublishedPackageIdentity(input: {
	env: Env
	ownerUserId: OwnerId
	packageId: string
	kodyId: string
	name: string
}) {
	const saved = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId,
		packageId: input.packageId,
	})
	return saved
		? { kodyId: saved.kodyId, name: saved.name }
		: { kodyId: input.kodyId, name: input.name }
}

async function resolvePublishedHostedAppUrl(input: {
	env: Env
	baseUrl: string
	ownerScope: string
	ownerEmail: string
	/** Scoped package name. The hosted path uses its leaf, not a stale kody id. */
	name: string
	hasApp: boolean
}) {
	if (!input.hasApp) return null
	const username = await resolvePublicUsername({
		db: input.env.APP_DB,
		username: input.ownerScope,
		email: input.ownerEmail,
	})
	if (!username) return null
	const hostedKodyId = getPackageNameLeaf(input.name)
	const canonical = await resolvePublicPackageAppLocation({
		env: input.env,
		username,
		kodyId: hostedKodyId,
	})
	if (canonical) return canonical.hostedUrl
	return resolveHostedPackageAppUrl({
		packageAppBaseUrl: getPackageAppBaseUrl({ env: input.env }),
		appBaseUrl: input.baseUrl,
		username,
		kodyId: hostedKodyId,
	})
}

function readSecretMountsFromPackageJson(content: string | undefined) {
	if (!content) return null
	try {
		const parsed = JSON.parse(content) as {
			kody?: {
				secretMounts?: Record<
					string,
					{ name: string; scope?: 'user' | 'package' | 'session' }
				>
			}
		}
		const mounts = parsed.kody?.secretMounts
		if (!mounts || typeof mounts !== 'object') return null
		return mounts
	} catch {
		return null
	}
}

async function getPendingSecretApprovalsForPublishedPackage(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	orgSlug?: string | null
	packageId: string
	kodyId: string
	sourceId: string
}): Promise<PendingPackageSecretApprovalsSummary | null> {
	try {
		const published = await loadPublishedEntitySource({
			env: input.env,
			userId: input.userId,
			sourceId: input.sourceId,
		})
		return await buildPendingPackageSecretApprovalsSummary({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			orgSlug: input.orgSlug,
			packageId: input.packageId,
			kodyId: input.kodyId,
			secretMounts: readSecretMountsFromPackageJson(
				published.files['package.json'],
			),
			files: published.files,
			storageContext: {
				sessionId: null,
				appId: null,
				packageId: input.packageId,
				storageId: null,
			},
		})
	} catch (error) {
		reportHandledError(
			'get-pending-secret-approvals-for-published-package',
			error,
		)
		return null
	}
}

async function getAllowedPackagesPublishNoticeForPublishedPackage(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	orgSlug?: string | null
	packageId: string
	packageDisplayName: string
	kodyId: string
	sourceId: string
}): Promise<string | null> {
	try {
		const published = await loadPublishedEntitySource({
			env: input.env,
			userId: input.userId,
			sourceId: input.sourceId,
		})
		// Published snapshots used here are package-relative (or already keyed
		// for packageSave). Do not pass sourceRoot — strict strip would empty
		// an already-scoped tree.
		return await buildCredentialAllowedPackagesPublishWarningNotice({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			orgSlug: input.orgSlug,
			packageId: input.packageId,
			packageDisplayName: input.packageDisplayName,
			kodyId: input.kodyId,
			files: published.files,
		})
	} catch (error) {
		reportHandledError(
			'get-allowed-packages-publish-notice-for-published-package',
			error,
		)
		return null
	}
}

async function getListingBehindPublishHint(input: {
	env: Env
	baseUrl: string
	ownerUserId: OwnerId
	ownerScope: string
	packageId: string
	kodyId: string
	promotedCommit: string
	promotedVersion?: string | null
}) {
	// Optional discoverability only — never fail a completed publish/promote
	// because the listing hint lookup rejected.
	try {
		const path = buildUpdatePublicListingHref({
			username: input.ownerScope,
			kodyId: input.kodyId,
		})
		const updateUrl = new URL(path, input.baseUrl).toString()
		return await resolveListingBehindPublishHint({
			db: input.env.APP_DB,
			ownerUserId: input.ownerUserId,
			packageId: input.packageId,
			ownerUsername: input.ownerScope,
			kodyId: input.kodyId,
			promotedCommit: input.promotedCommit,
			promotedVersion: input.promotedVersion,
			updateUrl,
		})
	} catch (error) {
		console.warn(
			`[packagePublishExternalPush] listing hint lookup failed for ${input.ownerScope}/${input.kodyId}:`,
			error instanceof Error ? error.message : error,
		)
		return null
	}
}

async function getPublishStaticDependents(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	publishedCommit: string | null
	previousCommit?: string | null
	checkedMountAliases?: Array<string>
}): Promise<StaticPackageDependentsSummary> {
	if (!input.publishedCommit) {
		return {
			total: 0,
			stale: 0,
			truncated: false,
			items: [],
			recommended_next_action:
				'No published commit is available, so static dependent bundle metadata cannot be compared.',
		}
	}
	const summary = await getStaticPackageDependentsSummary({
		db: input.env.APP_DB,
		userId: input.userId,
		sourceId: input.sourceId,
		currentDependencyCommit: input.publishedCommit,
	})
	return await annotateStaticDependentsWithSecretMounts({
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
		nextCommit: input.publishedCommit,
		summary,
		previousCommit: input.previousCommit,
		checkedMountAliases: input.checkedMountAliases,
	})
}

/**
 * Every input that changes publish semantics for durable dedupe. Adding a
 * field here is a compile-time break at the call site that builds this object,
 * and the canonical JSON blob below includes every property automatically.
 */
export type ExternalPublishSemanticInput = {
	ownerUserId: OwnerId
	packageId: string
	newCommit: string
	allowForce: boolean
	destructiveOverwriteConfirmed: boolean
	assetsDigest?: string
	assetOrigin?: PublisherAssets['kind']
	previousAssetsDigest?: string | null
	previousAssetAttempt?: number
	publishBuildId?: string
	context?: string
}

export function buildExternalPublishIdempotencyParts(
	input: ExternalPublishSemanticInput,
) {
	// Caller identity is applied by dispatchDurableRun (RunLog workflow
	// projections are user-scoped). Distinct delegates may each dispatch for
	// the same publish; that is safe because re-invoking publish when
	// published_commit already matches HEAD is idempotent (no D1 tip write).
	// The capability remaps that RepoSession already_published to published
	// when the tip moved relative to the pre-request baseline so agents do
	// not treat a real tip advance as a no-op. Active and published durable
	// runs still dedupe on this key; a terminal failure (including a durable
	// run whose publish did not publish) releases it so the same commit can
	// publish again.
	// Older workflow runs could publish a different HEAD from the one they
	// were enqueued for. Only dedupe against runs with the commit check.
	return [
		'packagePublishExternalPush',
		'v3',
		canonicalJsonStringify(input),
	] as const
}

async function runExternalPublishAttempt(input: {
	publisherAssets?: PublisherAssets
	assetsDigest?: string
	env: Env
	baseUrl: string
	ownerUserId: OwnerId
	ownerScope: string
	orgSlug?: string | null
	ownerEmail: string
	expectedPackageScope: string
	packageId: string
	packageDisplayName: string
	kodyId: string
	name: string
	hasApp: boolean
	source: {
		id: string
		repo_id: string
	}
	/**
	 * Tip before this publish request (and before any earlier attempt of the
	 * durable step that may have advanced D1). Durable re-entry must pass the
	 * dispatching request's baseline, not a fresh D1 read.
	 */
	baselinePublishedCommit: string | null
	newCommit: string
	allowForce: boolean
	destructiveOverwriteConfirmed: boolean
	requestedByUserId: string | null
	credentialNeedsApproved?: boolean
	reconciledPush?: boolean
	publisherRequest?: RequestContext | null
	approvalViewer: ApprovalViewer | null
	reportProgress?: McpReportProgress
	buildWorkflowId?: string
	durableReentry?: boolean
	build?: RoutedBuild
	/** Publish offload: persist this verified upload instead of rebuilding. */
	uploadedBuild?: UploadedPublishBuildRef | null
	/** Durable publish cloud routing metadata (when built on Kody cloud). */
	cloudRouting?: PublishBuildCloudRouting | null
}): Promise<Exclude<PublishExternalPushResult, { status: 'dispatched' }>> {
	if (
		input.build &&
		(input.build.packageId !== input.packageId ||
			input.build.commit !== input.newCommit ||
			input.build.builder !== (input.uploadedBuild?.origin ?? 'cloud') ||
			(input.uploadedBuild &&
				input.build.buildId !== input.uploadedBuild.buildId))
	)
		throw new McpCallerError('The routed build no longer matches this publish.')
	const assertCurrent = (commit: string) =>
		assertPackagePublishCurrent({
			env: input.env,
			sourceId: input.source.id,
			userId: input.ownerUserId,
			commit,
		})
	const maxAttempts = externalPublishRetryDelaysMs.length + 1
	let lastTransientError: unknown = null
	let phase = ''
	const rebuildPhase = input.uploadedBuild
		? 'finalizing the uploaded build'
		: 'rebuilding published artifacts'
	for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex += 1) {
		phase = 'checking and recording the source commit'
		const attempt = attemptIndex + 1
		const sessionId =
			attemptIndex === 0
				? `external-publish-${input.source.id}`
				: `external-publish-${input.source.id}-retry-${attempt}`
		try {
			await reportCapabilityProgress(input.reportProgress, {
				phase: 'clone',
				progress: attempt,
				total: maxAttempts + 1,
				message:
					attempt === 1
						? 'Cloning the pushed commit.'
						: `Retrying the publish, attempt ${attempt} of ${maxAttempts}.`,
			})
			const publishStartedAt = Date.now()
			const result = await withDeadline(
				{
					label: 'repo_session.publish_from_external_ref',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() =>
					repoSessionRpc(input.env, sessionId).publishFromExternalRef({
						...(input.buildWorkflowId
							? { build: { id: input.buildWorkflowId } }
							: {}),
						sessionId,
						sourceId: input.source.id,
						userId: input.ownerUserId,
						assetsDigest: input.assetsDigest,
						publisherAssets: input.publisherAssets,
						newCommit: input.newCommit,
						expectedHead: input.newCommit,
						allowForce: input.allowForce,
						destructiveOverwriteConfirmed: input.destructiveOverwriteConfirmed,
						baseUrl: input.baseUrl,
						rebuildPackageArtifacts: false,
						expectedPackageScope: input.expectedPackageScope,
						requestedByUserId: input.requestedByUserId,
						...(input.credentialNeedsApproved
							? {
									credentialNeedsApproved: true,
									expectedPublishedCommit: input.baselinePublishedCommit,
									...(input.reconciledPush ? { reconciledPush: true } : {}),
								}
							: {}),
						publisherRequest: input.publisherRequest ?? null,
						deferBundleCheckToRebuild: true,
						// The publish builder typechecked this exact tree (verified by hash).
						...(input.uploadedBuild
							? { uploadedBuildId: input.uploadedBuild.buildId }
							: {}),
					}),
			)
			const publishMs = Date.now() - publishStartedAt
			if (result.status === 'already_published') {
				const publishedCommit = result.published_commit
				if (!publishedCommit) {
					throw new Error(
						`Package "${input.packageId}" is already published, but no published commit is available to rebuild artifacts.`,
					)
				}
				// RepoSession tip==HEAD is idempotent, but an earlier attempt of
				// the durable step may have advanced the tip after this
				// request's baseline. Agents use already_published to skip
				// dependent republishes — only a true pre-request no-op qualifies.
				const tipMoved =
					result.assets_promoted ||
					publishTipMovedRelativeToBaseline({
						baselinePublishedCommit: input.baselinePublishedCommit,
						publishedCommit,
					})
				const forceRebuild = result.force_artifact_rebuild === true
				await reportCapabilityProgress(input.reportProgress, {
					phase: 'artifact_build',
					progress: maxAttempts + 1,
					total: maxAttempts + 1,
					message:
						(tipMoved ? 'Commit published' : 'Commit already published') +
						' after ' +
						publishMs +
						'ms. ' +
						(forceRebuild
							? 'Rebuilding artifacts for the changed snapshot.'
							: 'Verifying artifacts against this commit.'),
				})
				phase = rebuildPhase
				const { durationMs: rebuildMs, value: rebuildOutcome } =
					await timePublishExternalPushPhase(
						{
							phase: 'rebuild',
							sourceId: input.source.id,
							publishedCommit,
						},
						async () => {
							try {
								if (result.assets_promoted)
									return { ok: true as const, rebuiltTargetCount: 0 }
								const rebuild =
									await rebuildPublishedPackageArtifactsViaRepoSession({
										...(input.buildWorkflowId
											? { buildWorkflowId: input.buildWorkflowId }
											: {}),
										...(input.build ? { build: input.build } : {}),
										env: input.env,
										rpcSessionId: sessionId,
										sourceId: input.source.id,
										userId: input.ownerUserId,
										publishedCommit,
										baseUrl: input.baseUrl,
										...(forceRebuild ? { force: true } : {}),
										...(input.uploadedBuild
											? { uploadedBuild: input.uploadedBuild }
											: {}),
									})
								return {
									ok: true as const,
									rebuiltTargetCount: rebuild.rebuiltTargetCount,
								}
							} catch (error) {
								if (isExternalPublishResourceLimitError(error)) {
									// Terminal: settle like any failed rebuild so the pointer
									// and job pins stay on the last good commit.
									await settleFailedPublishRebuild({
										env: input.env,
										baseUrl: input.baseUrl,
										ownerUserId: input.ownerUserId,
										packageId: input.packageId,
										sourceId: input.source.id,
										failedCommit: publishedCommit,
										sentryScope: externalPushRestoreSentryScope,
									})
								}
								throwIfExternalPublishResourceLimit(
									error,
									'rebuild',
									input.uploadedBuild != null,
								)
								if (isTransientDurableObjectResetError(error)) {
									throw error
								}
								if (input.uploadedBuild && !isUserCodeError(error)) {
									throw error
								}
								return {
									ok: false as const,
									failedCheck: bundleCheckFailedFromRebuildError(error),
									uploadRejection:
										error instanceof UploadedBuildRejection
											? error.reason
											: undefined,
								}
							}
						},
					)
				if (!rebuildOutcome.ok) {
					phase = 'restoring the previous publish after a failed rebuild'
					await settleFailedPublishRebuild({
						env: input.env,
						baseUrl: input.baseUrl,
						ownerUserId: input.ownerUserId,
						packageId: input.packageId,
						sourceId: input.source.id,
						failedCommit: publishedCommit,
						sentryScope: externalPushRestoreSentryScope,
					})
					if (
						input.uploadedBuild &&
						rebuildOutcome.uploadRejection !== undefined
					)
						await rejectPublishBuild({
							db: input.env.APP_DB,
							buildId: input.uploadedBuild.buildId,
							message: rebuildOutcome.uploadRejection,
						})
					return {
						status: 'checks_failed' as const,
						failed_checks: [rebuildOutcome.failedCheck],
						manifest: null,
					}
				}
				const artifactsRebuilt =
					forceRebuild || rebuildOutcome.rebuiltTargetCount > 0
				phase = 'checking dependents and preparing publish details'
				if (input.buildWorkflowId) {
					await reportCapabilityProgress(input.reportProgress, {
						phase: 'dependents',
						progress: maxAttempts + 1,
						total: maxAttempts + 1,
						message:
							'Checking dependent packages and preparing publish details.',
					})
				}
				const { durationMs: dependentsMs, value: alreadyPublishedExtras } =
					await timePublishExternalPushPhase(
						{
							phase: 'dependents',
							sourceId: input.source.id,
							publishedCommit,
						},
						() =>
							runD1WithRetry(
								async () => {
									const published = await readPublishedPackageIdentity(input)
									const [testHints, listing] = await Promise.all([
										getPublishedPackageTestHints({
											env: input.env,
											baseUrl: input.baseUrl,
											userId: input.ownerUserId,
											sourceId: input.source.id,
											packageId: input.packageId,
											kodyId: published.kodyId,
											publisherUserId:
												input.requestedByUserId ?? input.ownerUserId,
										}),
										getListingBehindPublishHint({
											env: input.env,
											baseUrl: input.baseUrl,
											ownerUserId: input.ownerUserId,
											ownerScope: input.ownerScope,
											packageId: input.packageId,
											kodyId: published.kodyId,
											promotedCommit: publishedCommit,
										}),
									])
									return {
										testHints,
										listing,
										hosted_app_url: await resolvePublishedHostedAppUrl({
											env: input.env,
											baseUrl: input.baseUrl,
											ownerScope: input.ownerScope,
											ownerEmail: input.ownerEmail,
											name: published.name,
											hasApp: input.hasApp,
										}),
										static_dependents: await getPublishStaticDependents({
											env: input.env,
											userId: input.ownerUserId,
											sourceId: input.source.id,
											publishedCommit,
										}),
										pending_secret_package_approvals:
											await getPendingSecretApprovalsForPublishedPackage({
												env: input.env,
												baseUrl: input.baseUrl,
												userId: input.ownerUserId,
												orgSlug: input.orgSlug,
												packageId: input.packageId,
												kodyId: published.kodyId,
												sourceId: input.source.id,
											}),
										held: await loadHeldForApprovalPublishStatus({
											env: input.env,
											baseUrl: input.baseUrl,
											ownerUserId: input.ownerUserId,
											ownerScope: input.ownerScope,
											packageId: input.packageId,
											kodyId: published.kodyId,
										}),
										app_access_approval_notice:
											await loadAppAccessApprovalNotice({
												env: input.env,
												baseUrl: input.baseUrl,
												ownerUserId: input.ownerUserId,
												ownerScope: input.ownerScope,
												packageId: input.packageId,
												kodyId: published.kodyId,
											}),
										allowed_packages_publish_notice:
											result.allowed_packages_publish_notice !== undefined
												? result.allowed_packages_publish_notice
												: await getAllowedPackagesPublishNoticeForPublishedPackage(
														{
															env: input.env,
															baseUrl: input.baseUrl,
															userId: input.ownerUserId,
															orgSlug: input.orgSlug,
															packageId: input.packageId,
															packageDisplayName: published.name,
															kodyId: published.kodyId,
															sourceId: input.source.id,
														},
													),
										oidc_webhook_publish_notice:
											result.oidc_webhook_publish_notice,
										credential_supplier_alias_notice:
											result.credential_supplier_alias_notice,
										legacy_placeholder_publish_notice:
											result.legacy_placeholder_publish_notice,
									}
								},
								{ maxAttempts: 3, baseDelayMs: 150, jitter: true },
							),
					)
				const phaseTimings = buildPublishPhaseTimings({
					startedAt: publishStartedAt,
					fromPublish: result.phase_timings,
					rebuildMs,
					dependentsMs,
				})
				await reportCapabilityProgress(input.reportProgress, {
					phase: 'confirm',
					progress: maxAttempts + 1,
					total: maxAttempts + 1,
					message: `Confirming the published commit after artifact rebuild (${rebuildMs}ms) and dependent checks (${dependentsMs}ms).`,
				})
				phase = 'confirming the serving commit'
				await runD1WithRetry(() => assertCurrent(publishedCommit), {
					maxAttempts: 3,
					baseDelayMs: 150,
					jitter: true,
				})
				const sharedSuccessFields = {
					...publishRecordedFields({
						extras: alreadyPublishedExtras,
						phaseTimings,
						uploadedBuild: input.uploadedBuild,
						cloudRouting: artifactsRebuilt ? input.cloudRouting : null,
					}),
					...(!alreadyPublishedExtras.held &&
						(await runD1WithRetry(
							() =>
								servingLegacyMigrationPublishFields({
									env: input.env,
									orgId: input.ownerUserId,
									packageId: input.packageId,
									commit: publishedCommit,
								}),
							{ maxAttempts: 3, baseDelayMs: 150, jitter: true },
						))),
				}
				if (alreadyPublishedExtras.held) {
					return {
						status: 'held_for_approval' as const,
						previous_commit: input.baselinePublishedCommit ?? null,
						...alreadyPublishedExtras.held,
						...sharedSuccessFields,
					}
				}
				if (tipMoved) {
					return {
						status: 'published' as const,
						previous_commit: input.baselinePublishedCommit,
						published_commit: publishedCommit,
						manifest: null,
						checks: [],
						...sharedSuccessFields,
					}
				}
				const checksRerun = result.checks_rerun === true
				return {
					status: 'already_published' as const,
					published_commit: publishedCommit,
					artifacts_rebuilt: artifactsRebuilt,
					...(checksRerun
						? {
								checks_rerun: true,
								message:
									result.message ??
									'HEAD was already published; checks were re-run under the current checker and passed.',
							}
						: {}),
					...sharedSuccessFields,
				}
			}
			if (result.status === 'protected') {
				const mergeRequestUrl = new URL(
					routes.communityPackageMergeRequests.href({
						username: input.ownerScope,
						kodyId: input.kodyId,
					}),
					input.baseUrl,
				).toString()
				return {
					status: 'protected' as const,
					previous_commit: result.previous_commit,
					pending_commit: result.pending_commit,
					merge_request_url: mergeRequestUrl,
					message: appendSecretMountCompatNotice(
						`This package is protected. Push a branch, then open a merge request: ${mergeRequestUrl}.`,
						[
							result.oidc_webhook_publish_notice,
							result.credential_supplier_alias_notice,
							result.legacy_placeholder_publish_notice,
						]
							.filter(Boolean)
							.join('\n\n'),
					),
				}
			}
			if (result.status === 'approval_required') {
				const approvalUrl = buildPackageCapabilityApprovalUrl({
					baseUrl: input.baseUrl,
					username: input.ownerScope,
					kodyId: input.kodyId,
				})
				const bundle = await bundlePausedPublishes({
					viewer: input.approvalViewer,
					ownerUserId: input.ownerUserId,
				})
				const message = createCredentialNeedsApprovalMessage({
					packageName: result.approval.packageName,
					changes: result.approval.changes,
					approvalUrl,
				})
				const approvalMessage = bundle
					? `${message} ${pausedPublishBundleMessage(bundle)}`
					: message
				return {
					status: 'approval_required' as const,
					previous_commit: result.previous_commit,
					pending_commit: result.pending_commit,
					approval_url: approvalUrl,
					...(bundle ? { approval_bundle_url: bundle.url } : {}),
					credential_need_changes: result.approval.changes,
					message: appendSecretMountCompatNotice(
						appendSecretMountCompatNotice(
							appendSecretMountCompatNotice(
								approvalMessage,
								[
									result.oidc_webhook_publish_notice,
									result.credential_supplier_alias_notice,
									result.legacy_placeholder_publish_notice,
								]
									.filter(Boolean)
									.join('\n\n'),
							),
							result.secret_mount_compat,
						),
						result.allowed_packages_publish_notice,
					),
				}
			}
			if (result.status === 'checks_failed') {
				const { run_id: _checkAttemptId, ...checksFailed } = result
				return checksFailed
			}
			if (result.status !== 'published') {
				return result
			}
			await reportCapabilityProgress(input.reportProgress, {
				phase: 'artifact_build',
				progress: maxAttempts + 1,
				total: maxAttempts + 1,
				message: `Checks passed in ${publishMs}ms. Rebuilding published artifacts.`,
			})
			phase = rebuildPhase
			const { durationMs: rebuildMs, value: rebuildOutcome } =
				await timePublishExternalPushPhase(
					{
						phase: 'rebuild',
						sourceId: input.source.id,
						publishedCommit: result.published_commit,
					},
					async () => {
						try {
							await rebuildPublishedPackageArtifactsViaRepoSession({
								...(input.buildWorkflowId
									? { buildWorkflowId: input.buildWorkflowId }
									: {}),
								...(input.build ? { build: input.build } : {}),
								env: input.env,
								rpcSessionId: sessionId,
								sourceId: input.source.id,
								userId: input.ownerUserId,
								publishedCommit: result.published_commit,
								baseUrl: input.baseUrl,
								...(input.uploadedBuild
									? { uploadedBuild: input.uploadedBuild }
									: {}),
							})
							return { ok: true as const }
						} catch (error) {
							if (isExternalPublishResourceLimitError(error)) {
								// Terminal: settle like any failed rebuild so the pointer and
								// job pins go back to the last good commit.
								await settleFailedPublishRebuild({
									env: input.env,
									baseUrl: input.baseUrl,
									ownerUserId: input.ownerUserId,
									packageId: input.packageId,
									sourceId: input.source.id,
									failedCommit: result.published_commit,
									sentryScope: externalPushRestoreSentryScope,
								})
							}
							throwIfExternalPublishResourceLimit(
								error,
								'rebuild',
								input.uploadedBuild != null,
							)
							if (isTransientDurableObjectResetError(error)) {
								throw error
							}
							if (input.uploadedBuild && !isUserCodeError(error)) {
								throw error
							}
							return {
								ok: false as const,
								failedCheck: bundleCheckFailedFromRebuildError(error),
								uploadRejection:
									error instanceof UploadedBuildRejection
										? error.reason
										: undefined,
							}
						}
					},
				)
			if (!rebuildOutcome.ok) {
				phase = 'restoring the previous publish after a failed rebuild'
				await settleFailedPublishRebuild({
					env: input.env,
					baseUrl: input.baseUrl,
					ownerUserId: input.ownerUserId,
					packageId: input.packageId,
					sourceId: input.source.id,
					failedCommit: result.published_commit,
					sentryScope: externalPushRestoreSentryScope,
				})
				if (input.uploadedBuild && rebuildOutcome.uploadRejection !== undefined)
					await rejectPublishBuild({
						db: input.env.APP_DB,
						buildId: input.uploadedBuild.buildId,
						message: rebuildOutcome.uploadRejection,
					})
				return {
					status: 'checks_failed' as const,
					failed_checks: [rebuildOutcome.failedCheck],
					manifest: result.manifest ?? null,
				}
			}
			phase = 'checking dependents and preparing publish details'
			if (input.buildWorkflowId) {
				await reportCapabilityProgress(input.reportProgress, {
					phase: 'dependents',
					progress: maxAttempts + 1,
					total: maxAttempts + 1,
					message: 'Checking dependent packages and preparing publish details.',
				})
			}
			const { durationMs: dependentsMs, value: publishedExtras } =
				await timePublishExternalPushPhase(
					{
						phase: 'dependents',
						sourceId: input.source.id,
						publishedCommit: result.published_commit,
					},
					() =>
						runD1WithRetry(
							async () => {
								const published = await readPublishedPackageIdentity(input)
								const enablementTriggers =
									await resolvePublishEnablementTriggers({
										env: input.env,
										baseUrl: input.baseUrl,
										ownerUserId: input.ownerUserId,
										packageId: input.packageId,
										publisherUserId:
											input.requestedByUserId ?? input.ownerUserId,
									})
								const testHints = readPackageTestHintsFromManifest({
									manifest: result.manifest,
									packageId: input.packageId,
									kodyId: published.kodyId,
									enablementTriggers,
								})
								const listing = await getListingBehindPublishHint({
									env: input.env,
									baseUrl: input.baseUrl,
									ownerUserId: input.ownerUserId,
									ownerScope: input.ownerScope,
									packageId: input.packageId,
									kodyId: published.kodyId,
									promotedCommit: result.published_commit,
									promotedVersion: readPromotedVersionFromManifest(
										result.manifest,
									),
								})
								return {
									testHints,
									listing,
									hosted_app_url: await resolvePublishedHostedAppUrl({
										env: input.env,
										baseUrl: input.baseUrl,
										ownerScope: input.ownerScope,
										ownerEmail: input.ownerEmail,
										name: published.name,
										hasApp: Boolean(testHints?.app),
									}),
									static_dependents: await getPublishStaticDependents({
										env: input.env,
										userId: input.ownerUserId,
										sourceId: input.source.id,
										publishedCommit: result.published_commit,
										previousCommit: result.previous_commit,
										checkedMountAliases: result.manifest?.kody
											? Object.keys(result.manifest.kody.secretMounts ?? {})
											: undefined,
									}),
									pending_secret_package_approvals:
										await getPendingSecretApprovalsForPublishedPackage({
											env: input.env,
											baseUrl: input.baseUrl,
											userId: input.ownerUserId,
											orgSlug: input.orgSlug,
											packageId: input.packageId,
											kodyId: published.kodyId,
											sourceId: input.source.id,
										}),
									held: await loadHeldForApprovalPublishStatus({
										env: input.env,
										baseUrl: input.baseUrl,
										ownerUserId: input.ownerUserId,
										ownerScope: input.ownerScope,
										packageId: input.packageId,
										kodyId: published.kodyId,
									}),
									app_access_approval_notice: await loadAppAccessApprovalNotice(
										{
											env: input.env,
											baseUrl: input.baseUrl,
											ownerUserId: input.ownerUserId,
											ownerScope: input.ownerScope,
											packageId: input.packageId,
											kodyId: published.kodyId,
										},
									),
									allowed_packages_publish_notice:
										result.allowed_packages_publish_notice !== undefined
											? result.allowed_packages_publish_notice
											: await getAllowedPackagesPublishNoticeForPublishedPackage(
													{
														env: input.env,
														baseUrl: input.baseUrl,
														userId: input.ownerUserId,
														orgSlug: input.orgSlug,
														packageId: input.packageId,
														packageDisplayName: published.name,
														kodyId: published.kodyId,
														sourceId: input.source.id,
													},
												),
									oidc_webhook_publish_notice:
										result.oidc_webhook_publish_notice,
									credential_supplier_alias_notice:
										result.credential_supplier_alias_notice,
									legacy_placeholder_publish_notice:
										result.legacy_placeholder_publish_notice,
								}
							},
							{ maxAttempts: 3, baseDelayMs: 150, jitter: true },
						),
				)
			await reportCapabilityProgress(input.reportProgress, {
				phase: 'confirm',
				progress: maxAttempts + 1,
				total: maxAttempts + 1,
				message: `Confirming the published commit after artifact rebuild (${rebuildMs}ms) and dependent checks (${dependentsMs}ms).`,
			})
			phase = 'confirming the serving commit'
			await runD1WithRetry(() => assertCurrent(result.published_commit), {
				maxAttempts: 3,
				baseDelayMs: 150,
				jitter: true,
			})
			const recordedFields = publishRecordedFields({
				extras: publishedExtras,
				phaseTimings: buildPublishPhaseTimings({
					startedAt: publishStartedAt,
					fromPublish: result.phase_timings,
					rebuildMs,
					dependentsMs,
				}),
				uploadedBuild: input.uploadedBuild,
				cloudRouting: input.cloudRouting,
			})
			if (publishedExtras.held) {
				return {
					status: 'held_for_approval' as const,
					previous_commit: result.previous_commit,
					...publishedExtras.held,
					...recordedFields,
				}
			}
			return {
				...result,
				...recordedFields,
				...(await runD1WithRetry(
					() =>
						servingLegacyMigrationPublishFields({
							env: input.env,
							orgId: input.ownerUserId,
							packageId: input.packageId,
							commit: result.published_commit,
						}),
					{ maxAttempts: 3, baseDelayMs: 150, jitter: true },
				)),
			} as const
		} catch (error) {
			try {
				if (
					!isMcpCallerError(error) &&
					isDurableObjectIsolateResourceLimitResetError(error)
				) {
					// The reset instance left its current step in storage.
					const step = await readLastCheckStep(
						repoSessionRpc(input.env, sessionId),
					)
					throwIfExternalPublishResourceLimit(
						error,
						step,
						input.uploadedBuild != null,
						phase || null,
					)
				}
				throwIfExternalPublishResourceLimit(
					error,
					null,
					input.uploadedBuild != null,
					phase || null,
				)
			} catch (limitOrCallerError) {
				if (!input.durableReentry) throw limitOrCallerError
				throw failureDuringPublishPhase(limitOrCallerError, phase)
			}
			if (!isTransientDurableObjectResetError(error)) {
				if (input.durableReentry) {
					throw failureDuringPublishPhase(error, phase)
				}
				throw error
			}
			lastTransientError = error
			const willRetry = attemptIndex < externalPublishRetryDelaysMs.length
			const nextDelayMs = willRetry
				? (externalPublishRetryDelaysMs[attemptIndex] ?? 0)
				: 0
			logExternalPublishRetry({
				sourceId: input.source.id,
				repoId: input.source.repo_id,
				packageId: input.packageId,
				newCommit: input.newCommit,
				attempt,
				nextDelayMs,
				willRetry,
				error,
			})
			if (!willRetry) {
				break
			}
			await delay(nextDelayMs)
		}
	}
	throw new Error(
		durableObjectResetRetriesExhaustedMessage({
			operation: 'packagePublishExternalPush',
			attempts: maxAttempts,
			context: `while ${phase}`,
			error: lastTransientError,
		}),
	)
}

export const publishExternalPushCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePublishExternalPush',
		walletGuard: 'publish',
		contextRuns: 'deny',
		orgPermission: ['package:write', 'package:publish'],
		description:
			'Publish pushed Artifacts HEAD after packageGetGitRemote clone/edit/push. Apps reuse published assets. For new generated files run kody package publish on the machine with the ignored directory. Pass assets_manifest_digest to restore a retained release. Non-fast-forward requires explicit destructive overwrite confirmation and a verified restorable backup. Bundle validation runs during artifact rebuild; failure returns checks_failed. The durable call returns dispatched with workflow_id; poll packageRunResult({ workflow_id }) to terminal status for the full result. Calls dedupe by caller and complete semantic input (including force/overwrite); active and published runs dedupe, but retrying a terminal failure starts a new workflow. checks_failed, not_fast_forward, locked, approval_required and held_for_approval end errored with last_error. locked and approval_required block before publish; held_for_approval builds but keeps serving_commit live until the owner approves held_commit at approval_url (ADR 0069). already_published means HEAD matched the pre-request tip; missing or stale checker stamps still rerun checks and set checks_rerun. If the tip moved, even on durable retry, status is published and previous_commit is the original tip. Success or hold reports any hosted_app_url and bounded dependent metadata; inspect stale kody:@ snapshots or republish dependents yourself. See packageRunResult and the result schema for artifacts_rebuilt and phase_timings.',
		keywords: ['package', 'publish', 'git', 'artifacts', 'external', 'push'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			const request = requireMcpRequest(ctx.callerContext)
			const owner = await resolvePackageOwnerContext(ctx.env, {
				user,
				request,
			})
			const expectedPackageScope = owner.ownerScope
			const nameInput = args.name?.trim() || undefined
			const leftoverKodyIdInput = args.kody_id?.trim() || undefined
			if (nameInput !== undefined && leftoverKodyIdInput !== undefined) {
				throw new McpCallerError(
					'Provide `name` or leftover `kody_id`, not both. Prefer `name`.',
				)
			}
			const { packageId, userId, kodyId, hasApp, name, source } =
				await resolveOwnedPackageSource({
					db: ctx.env.APP_DB,
					userId: owner.ownerUserId,
					ownerScope: owner.ownerScope,
					args: {
						package_id: args.package_id,
						kody_id: nameInput ?? leftoverKodyIdInput,
					},
					caller: { env: ctx.env, request: ctx.callerContext.request },
				})
			const approvalRequestId = args.credential_needs_approval_request_id
			const credentialApproval =
				approvalRequestId &&
				ctx.callerContext.executionOrigin === 'background' &&
				args.baseline_published_commit !== undefined &&
				args.expected_head
					? await loadDurableCredentialNeedsApproval({
							db: ctx.env.APP_DB,
							request,
							requestId: approvalRequestId,
							packageId,
							commit: args.expected_head,
							baseline: args.baseline_published_commit,
							uploadedBuildId: args.publish_build_id,
						})
					: null
			if (approvalRequestId && !credentialApproval) {
				throw new McpCallerError(
					'This credential approval is no longer available. Publish again to request approval.',
				)
			}
			await authorizePackageWrite(
				{ env: ctx.env, request: ctx.callerContext.request },
				{ id: packageId, userId, label: name },
				credentialApproval ? 'package:publish' : 'package:write',
			)
			const unmappable = knownUnmappableCredentials(
				await loadOnePackageUnmappableCredentials({
					env: ctx.env,
					orgId: userId,
					packageId,
					request: ctx.callerContext.request,
				}),
			)
			const unmappableNotice =
				unmappable.length > 0
					? unmappableCredentialOwnerNotice({
							packageLabel: `Package "${name}"`,
							credentials: unmappable,
						})
					: null
			const withUnmappableNotice = <T extends PublishExternalPushResult>(
				result: T,
			): T =>
				unmappableNotice &&
				(result.status === 'published' ||
					result.status === 'already_published' ||
					result.status === 'held_for_approval')
					? { ...result, unmappable_credentials_notice: unmappableNotice }
					: result
			if (ctx.buildWorkflowId) {
				await reportCapabilityProgress(ctx.reportProgress, {
					phase: 'head',
					progress: 0,
					message: 'Resolving the pushed commit.',
				})
			}
			const head = await withDeadline(
				{
					label: 'artifacts.source_head',
					timeoutMs: outboundTimeoutMs.artifacts,
				},
				() => resolveArtifactSourceHead(ctx.env, source.repo_id),
			)
			const newCommit = head.commit
			if (!newCommit) {
				throw new Error(
					`Artifacts repo "${source.repo_id}" has no published HEAD to reconcile.`,
				)
			}

			// Prefer the dispatching request's baseline stamped into durableParams,
			// but only on durable (background) re-entry. Interactive callers
			// often send null for unused optionals; trusting that would turn a
			// true no-op tip into published with previous_commit: null.
			// Re-reading D1 on durable re-entry would see a tip an earlier
			// attempt of the step already advanced and wrongly yield
			// already_published.
			const baselinePublishedCommit =
				ctx.callerContext.executionOrigin === 'background' &&
				args.baseline_published_commit !== undefined
					? args.baseline_published_commit
					: (source.published_commit ?? null)

			// Durable re-entry: the run already routed its build (publish_build_id).
			const durableReentry =
				ctx.callerContext.executionOrigin === 'background' &&
				args.baseline_published_commit !== undefined
			const supersedeCredentialApproval = async () => {
				if (!credentialApproval) return
				await resolvePackageApprovalRequest(ctx.env.APP_DB, {
					id: credentialApproval.approval.id,
					status: 'superseded',
					resolvedByUserId: credentialApproval.actorUserId,
				})
			}
			if (
				durableReentry &&
				args.expected_head &&
				args.expected_head !== newCommit
			) {
				await supersedeCredentialApproval()
				throw new McpCallerError(
					buildArtifactsHeadChangedBeforePublishMessage(
						args.expected_head,
						newCommit,
					),
				)
			}
			// A dispatch never builds: the durable run routes its own build, so
			// this call returns its workflow id without waiting on a context.
			const publishBuildId = args.publish_build_id
			const requestedByUserId = credentialApproval
				? credentialApproval.approval.requestedByUserId
				: publishRequesterPersonId(ctx.callerContext)
			const uploadRequesterUserId =
				credentialApproval && publishBuildId && requestedByUserId === userId
					? (await getPublishBuild(ctx.env.APP_DB, publishBuildId))
							?.requester_user_id
					: requestedByUserId
			// Durable params carry the ticket id. Recheck it on re-entry instead
			// of accepting an origin or a verification bit from workflow params.
			let publisherAssets: PublisherAssets | undefined
			// Approval is bound to the package, commit and internal session.
			// Its server-side record can outlive the sealed CLI ticket.
			const paused = credentialApproval?.overwrite
			let assetsDigest = paused?.assetsDigest ?? args.assets_manifest_digest
			if (paused?.assetsBuildId && paused.assetsDigest) {
				publisherAssets = {
					kind: 'cli',
					buildId: paused.assetsBuildId,
					digest: paused.assetsDigest,
				}
			} else if (args.assets_build_id) {
				const sealed = await ctx.env.APP_DB.prepare(
					"SELECT assets_digest FROM publish_builds WHERE id=? AND package_id=? AND owner_user_id=? AND requester_user_id=? AND commit_sha=? AND source_id=? AND org_id=? AND origin='cli' AND status='uploading' AND assets_sealed=1 AND expires_at>?",
				)
					.bind(
						args.assets_build_id,
						packageId,
						userId,
						publishRequesterPersonId(ctx.callerContext),
						newCommit,
						source.id,
						requireMcpRequest(ctx.callerContext).org.id,
						new Date().toISOString(),
					)
					.first<{ assets_digest: string }>()
				if (!sealed?.assets_digest)
					throw new McpCallerError(
						'Asset ticket expired or HEAD changed. Run kody package publish again.',
					)
				assetsDigest = sealed.assets_digest
				publisherAssets = {
					kind: 'cli',
					buildId: args.assets_build_id,
					digest: sealed.assets_digest,
				}
			} else if (assetsDigest) {
				const retained = await ctx.env.APP_DB.prepare(
					'SELECT MAX(was_public) AS was_public FROM package_app_asset_releases WHERE package_id=? AND EXISTS (SELECT 1 FROM saved_packages WHERE id=package_app_asset_releases.package_id AND user_id=? AND deleted_at IS NULL AND (is_internet_visible=0 OR was_public=1)) AND assets_manifest_digest=? GROUP BY package_id',
				)
					.bind(packageId, userId, assetsDigest)
					.first<{ was_public: number }>()
				if (!retained)
					throw new McpCallerError(
						'Choose a retained asset digest from this package.',
					)
				if (retained.was_public === 1)
					publisherAssets = { kind: 'retained', digest: assetsDigest }
			} else if (
				newCommit !== source.published_commit &&
				!credentialApproval?.overwrite.reconciledPush
			) {
				const retained = await ctx.env.APP_DB.prepare(
					'SELECT assets_manifest_digest, was_public FROM package_app_asset_releases WHERE package_id=? AND EXISTS (SELECT 1 FROM saved_packages WHERE id=package_app_asset_releases.package_id AND user_id=? AND deleted_at IS NULL AND (is_internet_visible=0 OR was_public=1)) AND published_commit=? ORDER BY served_at DESC,rowid DESC LIMIT 1',
				)
					.bind(packageId, userId, newCommit)
					.first<{ assets_manifest_digest: string; was_public: number }>()
				assetsDigest = retained?.assets_manifest_digest
				if (retained?.was_public === 1)
					publisherAssets = {
						kind: 'retained',
						digest: retained.assets_manifest_digest,
					}
			}

			const publishInput = {
				publisherAssets,
				assetsDigest,
				env: ctx.env,
				baseUrl: ctx.callerContext.baseUrl,
				ownerUserId: owner.ownerUserId,
				ownerScope: owner.ownerScope,
				orgSlug: secretPageOrgSlugFromCaller(ctx.callerContext),
				ownerEmail: owner.ownerEmail,
				expectedPackageScope,
				packageId,
				packageDisplayName: name,
				kodyId,
				name,
				hasApp,
				source: { id: source.id, repo_id: source.repo_id },
				baselinePublishedCommit,
				newCommit,
				allowForce:
					credentialApproval?.overwrite.allowForce ?? args.allow_force,
				destructiveOverwriteConfirmed:
					credentialApproval?.overwrite.destructiveOverwriteConfirmed ??
					args.confirm_destructive_overwrite,
				requestedByUserId,
				credentialNeedsApproved: Boolean(credentialApproval),
				reconciledPush: credentialApproval?.overwrite.reconciledPush,
				publisherRequest: credentialApproval ? null : request,
				approvalViewer: optionalApprovalViewerForCaller(ctx),
				reportProgress: ctx.reportProgress,
				buildWorkflowId: ctx.buildWorkflowId,
				durableReentry,
				...(durableReentry && args.publish_build_contract
					? { build: args.publish_build_contract }
					: {}),
				cloudRouting: durableReentry
					? (args.publish_build_routing ?? null)
					: null,
				uploadedBuild: publishBuildId
					? await resolveUploadedPublishBuildForPublish({
							db: ctx.env.APP_DB,
							buildId: publishBuildId,
							packageId,
							sourceId: source.id,
							commit: newCommit,
							requesterUserId: uploadRequesterUserId ?? '',
							orgId: request.org.id,
						}).catch((error: unknown) => {
							if (!durableReentry) throw error
							throw failureDuringPublishPhase(
								error,
								'validating the uploaded build',
							)
						})
					: null,
			}

			// The durable run is the only place a publish executes: its step
			// re-enters this capability with the baseline stamped at dispatch.
			if (durableReentry) {
				// --build context supplies a sealed upload before the workflow starts.
				// Reconstruct its plan from the commit, never from the upload.
				const upload = publishInput.uploadedBuild
				if (
					!publishInput.build &&
					(upload?.origin === 'context' || upload?.origin === 'provider')
				) {
					const { buildProvidersEnabled } =
						await import('#worker/publish-offload/flag.ts')
					if (
						await buildProvidersEnabled(
							ctx.env.APP_DB,
							user.userId,
							requireMcpRequest(ctx.callerContext).org.id,
						)
					) {
						const { prepareBuild } =
							await import('#worker/publish-offload/publish-routing.ts')
						const { selectBuilder } =
							await import('#worker/publish-offload/build-contract.ts')
						const prepared = await prepareBuild({
							env: ctx.env,
							packageId,
							source,
							commit: newCommit,
						})
						publishInput.build = selectBuilder(prepared.request, {
							kind: upload.origin,
							buildId: upload.buildId,
						})
					}
				}
				if (upload?.assetsDigest) {
					if (args.assets_build_id || args.assets_manifest_digest)
						throw new McpCallerError(
							'The selected builder generates assets. Remove the separate asset ticket or digest and publish again.',
						)
					if (
						!publishInput.build?.assetDirectory ||
						publishInput.build.buildId !== upload.buildId
					)
						throw new McpCallerError(
							'Build assets require a matching generated asset plan.',
						)
					publishInput.publisherAssets = undefined
					publishInput.assetsDigest = upload.assetsDigest
				} else if (publishInput.build?.assetDirectory)
					throw new McpCallerError(
						'The selected builder did not seal the requested assets.',
					)
				const result = withUnmappableNotice(
					await runExternalPublishAttempt(publishInput).catch(
						async (error: unknown) => {
							if (
								isArtifactsHeadChangedBeforePublishMessage(
									getErrorMessage(error),
								)
							) {
								await supersedeCredentialApproval()
							}
							throw error
						},
					),
				)
				if (
					result.status === 'published' ||
					result.status === 'already_published' ||
					result.status === 'held_for_approval'
				) {
					if (credentialApproval)
						await resolvePackageApprovalRequest(ctx.env.APP_DB, {
							id: credentialApproval.approval.id,
							status: 'approved',
							resolvedByUserId: credentialApproval.actorUserId,
						})
					return {
						...result,
						...(await claimAppGuide(ctx.env.APP_DB, publishInput.packageId)),
					}
				}
				return result
			}

			const semanticInput = {
				...(assetsDigest || source.assets_manifest_digest
					? {
							assetsDigest,
							...(publisherAssets ? { assetOrigin: publisherAssets.kind } : {}),
							previousAssetsDigest: source.assets_manifest_digest ?? null,
							previousAssetAttempt: source.published_attempt ?? 0,
						}
					: {}),
				ownerUserId: owner.ownerUserId,
				packageId,
				newCommit,
				allowForce: args.allow_force,
				destructiveOverwriteConfirmed: args.confirm_destructive_overwrite,
				...(publishBuildId ? { publishBuildId } : {}),
				...(args.context ? { context: args.context } : {}),
			} satisfies ExternalPublishSemanticInput
			const durableParams = {
				...(args.assets_build_id
					? { assets_build_id: args.assets_build_id }
					: args.assets_manifest_digest
						? { assets_manifest_digest: args.assets_manifest_digest }
						: {}),
				...(args.package_id ? { package_id: args.package_id } : {}),
				...(nameInput
					? { name: nameInput }
					: leftoverKodyIdInput
						? { kody_id: leftoverKodyIdInput }
						: {}),
				allow_force: args.allow_force,
				confirm_destructive_overwrite: args.confirm_destructive_overwrite,
				baseline_published_commit: baselinePublishedCommit,
				...(publishBuildId ? { publish_build_id: publishBuildId } : {}),
				...(args.context ? { context: args.context } : {}),
			}
			const dispatchStartedAt = Date.now()
			// Key the durable re-entry to the package-owning org, not the actor's
			// personal org. Team publishes (`@kody`, …) otherwise re-bind to the
			// actor personal org and fail mid-rebuild after git accepted the push.
			const outcome = await dispatchDurableRun({
				env: ctx.env,
				userId: owner.ownerUserId,
				userEmail: packageOwnerEntitlementEmail(owner),
				lineage: requestLineage(requireMcpRequest(ctx.callerContext)),
				idempotencyParts: buildExternalPublishIdempotencyParts(semanticInput),
				workflowName: 'packagePublishExternalPush',
				packageContext: {
					packageId,
					kodyId,
					sourceId: source.id,
				},
				enqueuedCommit: newCommit,
				durableCode: durablePublishWorkflowCode,
				durableParams,
				// Publishing a commit again is how its artifacts are repaired,
				// and a finished run's stored result expires: run it again.
				rerunComplete: true,
			})

			switch (outcome.kind) {
				case 'dispatched':
					if (publishBuildId) {
						const { reportBuildUpload } =
							await import('#worker/run-records/build-progress.ts')
						await reportBuildUpload(ctx.env, userId, {
							type: 'published',
							id: publishBuildId,
							workflowId: outcome.handle.workflow_id,
						})
					}
					// The durable run finishes as the owning org, which is not a
					// person. Note who asked, so the finish step can record them
					// as publisher once this commit is published.
					await runD1WithRetry(
						() =>
							notePackageAppPublishRequester({
								db: ctx.env.APP_DB,
								scope: { orgId: owner.ownerUserId, packageId },
								personId: publishRequesterPersonId(ctx.callerContext),
								commit: newCommit,
							}),
						{ maxAttempts: 3, baseDelayMs: 150, jitter: true },
					)
					return {
						...outcome.handle,
						phase_timings: withPublishAttemptTotalMs({}, dispatchStartedAt),
					}
				case 'failed':
					// Preserve typed errors (EntitlementLimitError, …) for toApiError.
					if (outcome.error instanceof Error) throw outcome.error
					throw new Error(getErrorMessage(outcome.error))
				default: {
					const exhaustive: never = outcome
					throw new Error(
						`Unexpected durable escalation outcome: ${JSON.stringify(exhaustive)}`,
					)
				}
			}
		},
	},
)
