import { claimAppGuide } from '#mcp/capabilities/packages/app-guide.ts'
import { assertProfileCanPublishImports } from '#worker/profiles/publish-imports.ts'
import {
	optionalOrgAuditWriter,
	orgAuditCauseFromCaller,
} from '#worker/orgs/org-audit.ts'
import { z } from 'zod'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import {
	bundlePausedPublishes,
	pausedPublishBundleMessage,
} from '#worker/approval-bundles/paused-publishes.ts'
import { optionalApprovalViewerForCaller } from './approval-bundle-shared.ts'
import {
	createCredentialNeedsApprovalMessage,
	PackageCredentialNeedsApprovalError,
} from '#worker/credentials/credential-needs-approval.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	authorizePackageWrite,
	authorizePackageCreate,
} from '#worker/authorization/authorize.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { ensureEntitySource } from '#worker/repo/source-service.ts'
import { publishUserComputeLimitMessage } from '#worker/repo/isolated-runner-limit-message.ts'
import { UserCodeError } from '#worker/user-code-error.ts'
import {
	isRepoChecksFailedError,
	repoChecksFailedCallerMessage,
} from '#worker/repo/repo-checks-failed-error.ts'
import {
	PackageMergeRequestReadyError,
	syncArtifactSourceSnapshot,
} from '#worker/repo/source-sync.ts'
import { openPackageMergeRequest } from '#worker/package-capabilities/package-merge-requests.ts'
import { routes } from '#universal/routes.ts'
import {
	deleteEntitySource,
	getEntitySourceByEntity,
} from '#worker/repo/entity-sources.ts'
import {
	buildRepoLargeFileMessage,
	findOversizedRepoSourceFile,
} from '#worker/repo/large-file-policy.ts'
import {
	assertPackageSourceOverwriteAllowed,
	assertPackagePrivateVisibilityChangeAllowed,
	defaultPackagePrivateGuidance,
	destructiveOverwriteConfirmationDescription,
	isDestructiveOverwriteConfirmationMessage,
	isPrivateVisibilityChangeConfirmationMessage,
	loadPriorPackageManifestContent,
	privateVisibilityChangeConfirmationDescription,
	productionPackageSourceSafetyPolicy,
} from '#worker/repo/source-safety-policy.ts'
import { injectDefaultPrivateField } from '#worker/package-registry/package-private.ts'
import {
	getSavedPackageById,
	resolveSavedPackageRef,
	getSavedPackageByName,
	insertSavedPackage,
} from '#worker/package-registry/repo.ts'
import {
	credentialSupplierAliasPublishNotice,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import { assertKodyDescriptionLength } from '#worker/package-registry/types.ts'
import {
	packageOwnerEntitlementEmail,
	resolvePackageOwnerContext,
} from '#worker/package-registry/package-owner.ts'
import {
	deleteSavedPackageProjection,
	refreshSavedPackageProjection,
} from '#worker/package-registry/service.ts'
import { scheduleKitSubscriberSync } from '#worker/kit/subscriber-sync.ts'
import { reportCapabilityProgress } from '#mcp/progress.ts'
import { assertWithinEntitlement } from '#worker/entitlements/service.ts'
import { secretPageOrgSlugFromCaller } from '#worker/secrets/package-approval-url.ts'
import {
	buildPendingPackageSecretApprovalsSummary,
	formatPendingPackageSecretApprovalsGuidance,
} from '#worker/secrets/pending-package-secret-approvals.ts'
import {
	packageFileSchema,
	packageSummarySchema,
	pendingPackageSecretApprovalsSchema,
} from './shared.ts'
import {
	packageOwnerRedirectEndedNotice,
	type StoredPackageOwnerRedirect,
	readPackageOwnerRedirect,
	restorePackageOwnerRedirect,
} from '#worker/community/package-url.ts'
import { buildCredentialAllowedPackagesPublishWarningNotice } from '#worker/credentials/credential-allowed-packages-publish-warning.ts'
import { buildOidcWebhookPublishNotice } from '#worker/package-registry/oidc-webhook-publish.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import {
	heldForApprovalStatusDescription,
	heldForApprovalStatusShape,
	appAccessApprovalNoticeSchema,
	loadAppAccessApprovalNotice,
	loadHeldForApprovalPublishStatus,
} from './held-for-approval-publish-status.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

function toPackageSavePublishError(error: unknown) {
	const message = publishUserComputeLimitMessage(error)
	return message === null
		? error
		: new McpCallerError(message, {
				cause: new UserCodeError(message, { cause: error }),
			})
}

function parseSavedPackageManifest(input: {
	content: string
	expectedPackageScope: string
}) {
	try {
		const manifest = parseAuthoredPackageJson({
			content: input.content,
			manifestPath: 'package.json',
			expectedPackageScope: input.expectedPackageScope,
		})
		assertKodyDescriptionLength(manifest.kody.description)
		return manifest
	} catch (error) {
		// Caller-authored package.json mistakes (wrong kody.dependencies shape,
		// scope mismatches, etc.) — keep them off Sentry via McpCallerError.
		throw new McpCallerError(getErrorMessage(error), { cause: error })
	}
}

const inputSchema = z
	.object({
		package_id: z
			.string()
			.min(1)
			.optional()
			.describe(
				'Optional saved package id to update in place. Omit to create a new saved package.',
			),
		files: z
			.array(packageFileSchema)
			.min(1)
			.describe(
				'Full package file set to write. Must include package.json at the repo root.',
			),
		confirm_destructive_overwrite: z
			.boolean()
			.optional()
			.default(false)
			.describe(destructiveOverwriteConfirmationDescription),
		confirm_private_visibility_change: z
			.boolean()
			.optional()
			.default(false)
			.describe(privateVisibilityChangeConfirmationDescription),
	})
	.superRefine((value, ctx) => {
		const hasPackageJson = value.files.some(
			(file) => file.path.trim().replace(/^\.?\//, '') === 'package.json',
		)
		if (!hasPackageJson) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['files'],
				message: 'Saved packages require a root package.json file.',
			})
		}
	})

function normalizeFiles(files: Array<z.infer<typeof packageFileSchema>>) {
	const next: Record<string, string> = {}
	for (const file of files) {
		const normalizedPath = file.path.trim().replace(/^\.?\//, '')
		next[normalizedPath] = file.content.trimEnd() + '\n'
	}
	return next
}

async function rollBackNewPackageSave(input: {
	env: Env
	userId: Parameters<typeof deleteSavedPackageProjection>[0]['userId']
	actorUserId: string
	packageId: string
	/** The owner redirect the new package's insert ended. */
	endedRedirect: StoredPackageOwnerRedirect | null
}) {
	const { endedRedirect, ...target } = input
	try {
		await deleteSavedPackageProjection({ ...target, audit: null })
		if (endedRedirect) {
			await restorePackageOwnerRedirect(input.env.APP_DB, endedRedirect)
		}
	} catch (error) {
		console.warn(
			JSON.stringify({
				message: 'package save rollback failed',
				packageId: input.packageId,
				error: getErrorMessage(error),
			}),
		)
	}
}

function buildPackageSaveNextSteps(input: {
	packageId: string
	mergeRequestUrl?: string | null
	pendingSecretApprovalsGuidance?: string | null
	allowedPackagesPublishNotice?: string | null
	legacyPlaceholderPublishNotice?: string | null
	oidcWebhookPublishNotice?: string | null
	credentialSupplierAliasNotice?: string | null
	redirectEndedNotice?: string | null
	appAccessApprovalNotice?: string | null
}) {
	const steps = [
		'Coding agents with local filesystem/git access should use the git lane for further edits instead of re-sending full file sets:',
		`call packageGetGitRemote({ package_id: ${JSON.stringify(input.packageId)} }), run the returned setup_commands to clone into a temporary directory, edit and push normally, then publish with packagePublishExternalPush.`,
		'Binary assets and multi-file refactors are only supported through that git lane.',
		'Tool-only agents without local git can continue with packageSave or repo sessions.',
	]
	const guidance = input.pendingSecretApprovalsGuidance?.trim()
	if (guidance) {
		steps.push(guidance)
	}
	const notices = [
		input.allowedPackagesPublishNotice,
		input.legacyPlaceholderPublishNotice,
		input.oidcWebhookPublishNotice,
		input.credentialSupplierAliasNotice,
		input.redirectEndedNotice,
		input.appAccessApprovalNotice,
	].filter((notice): notice is string => Boolean(notice?.trim()))
	const next = steps.join(' ')
	const mergeRequestStep = input.mergeRequestUrl
		? `Review and merge the proposed changes: ${input.mergeRequestUrl}.`
		: null
	return [mergeRequestStep, next, ...(notices.length > 0 ? notices : [])]
		.filter((step): step is string => Boolean(step))
		.join('\n\n')
}

/**
 * Per-user `saved_packages` uniqueness is on (user_id, name) and
 * (user_id, kody_id). packageSave resolves "existing" by package_id when
 * provided, otherwise by kody_id. A wrong/new package_id must not skip the
 * kody_id check and fall into INSERT — that surfaces as a raw D1 UNIQUE on
 * name (KODY-CLOUDFLARE-5J).
 */
function buildSavedPackageNameCollisionMessage(input: {
	name: string
	existingKodyId: string
	existingPackageId: string
}) {
	return `A saved package named "${input.name}" already exists (name leaf "${input.existingKodyId}", package_id "${input.existingPackageId}"). Change package.json#name, or call packageSave with package_id "${input.existingPackageId}" to update that package (set confirm_destructive_overwrite: true only after the user explicitly approves overwriting).`
}

function buildSavedPackageIdMismatchMessage(input: {
	requestedPackageId: string
	existingKodyId: string
	existingPackageId: string
}) {
	return `package_id "${input.requestedPackageId}" was not found. A saved package with name leaf "${input.existingKodyId}" already exists as package_id "${input.existingPackageId}". Omit package_id or pass package_id "${input.existingPackageId}" to update it (set confirm_destructive_overwrite: true only after the user explicitly approves overwriting).`
}

function isSavedPackageUniqueConstraintMessage(message: string) {
	return (
		/UNIQUE constraint failed/i.test(message) &&
		/saved_packages\.(name|kody_id|user_id)/i.test(message)
	)
}

function buildSavedPackageUniqueConstraintCallerMessage(input: {
	name: string
	kodyId: string
	message: string
}) {
	if (/saved_packages\.kody_id/i.test(input.message)) {
		return `A saved package with name leaf "${input.kodyId}" already exists. Call packageSave with that package's package_id to update it, or change package.json#name.`
	}
	return `A saved package named "${input.name}" already exists. Change package.json#name, or call packageSave with that package's package_id to update it.`
}

export const savePackageCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageSave',
		walletGuard: 'repo_change',
		contextRuns: 'allow',
		orgPermission: ['package:write', 'package:create'],
		description: `Create or replace a package with a complete UTF-8 tree, no binary assets. With local git, prefer packageGetGitRemote (create: true for new packages), clone/edit/push, then packagePublishExternalPush. Tool-only agents can use packageSave or repo sessions. Root package.json#kody holds Kody metadata. Publish needs nonempty root README.md (purpose, prerequisites, setup, done-when, Intent) and AGENTS.md (imports, smoke tests, edge cases). Ask if intent is unclear. ${defaultPackagePrivateGuidance} Use packageUpdate / repoUpdate, not package.json "private". ${productionPackageSourceSafetyPolicy}`,
		keywords: [
			'package',
			'save',
			'create',
			'update',
			'repo',
			'package.json',
			'readme',
			'intent',
		],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema,
		outputSchema: packageSummarySchema.extend({
			next_steps: z
				.string()
				.describe(
					'Follow-up guidance for continuing package work, including the git clone-edit-push lane for coding agents and any pending package secret approvals.',
				),
			pending_secret_package_approvals: pendingPackageSecretApprovalsSchema,
			app_guide: z.string().optional(),
			app_access_approval_notice: appAccessApprovalNoticeSchema,
			status: z
				.enum(['published', 'held_for_approval', 'merge_request_opened'])
				.describe(
					`published: the saved files are live. held_for_approval: ${heldForApprovalStatusDescription}. merge_request_opened: the protected package changes are ready for owner review.`,
				),
			request_id: z.string().optional(),
			merge_request_url: z.string().optional(),
			serving_commit: heldForApprovalStatusShape.serving_commit.optional(),
			held_commit: heldForApprovalStatusShape.held_commit.optional(),
			approval_url: heldForApprovalStatusShape.approval_url.optional(),
			message: z
				.string()
				.optional()
				.describe(
					'Set with held_for_approval: what is held and how to approve.',
				),
		}),
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			const owner = await resolvePackageOwnerContext(ctx.env, {
				user,
				request: requireMcpRequest(ctx.callerContext),
			})
			let files = normalizeFiles(args.files)
			let packageJsonContent = files['package.json']
			if (!packageJsonContent) {
				throw new McpCallerError(
					'Saved packages require a root package.json file.',
				)
			}
			const expectedPackageScope = owner.ownerScope
			const lookupManifest = parseSavedPackageManifest({
				content: packageJsonContent,
				expectedPackageScope,
			})
			let existing =
				args.package_id !== undefined
					? await getSavedPackageById(ctx.env.APP_DB, {
							userId: owner.ownerUserId,
							packageId: args.package_id,
						})
					: await resolveSavedPackageRef(ctx.env.APP_DB, {
							userId: owner.ownerUserId,
							ref: lookupManifest.kody.id,
							match: 'slug',
						})
			if (!existing && args.package_id !== undefined) {
				const byKodyId = await resolveSavedPackageRef(ctx.env.APP_DB, {
					userId: owner.ownerUserId,
					ref: lookupManifest.kody.id,
					match: 'slug',
				})
				if (byKodyId) {
					throw new McpCallerError(
						buildSavedPackageIdMismatchMessage({
							requestedPackageId: args.package_id,
							existingKodyId: byKodyId.kodyId,
							existingPackageId: byKodyId.id,
						}),
					)
				}
			}
			const authorizeCtx = {
				env: ctx.env,
				request: ctx.callerContext.request,
			}
			if (existing) {
				await authorizePackageWrite(authorizeCtx, {
					id: existing.id,
					userId: existing.userId,
					label: existing.name,
				})
			} else {
				await authorizePackageCreate(authorizeCtx)
			}
			if (!existing) {
				await assertWithinEntitlement({
					db: ctx.env.APP_DB,
					userId: owner.ownerUserId,
					email: packageOwnerEntitlementEmail(owner),
					resource: 'saved_packages',
				})
				packageJsonContent = injectDefaultPrivateField(packageJsonContent)
				files = { ...files, 'package.json': packageJsonContent }
			}
			// Gate on the final file set (after injectDefaultPrivateField) so the
			// exact bytes handed to syncArtifactSourceSnapshot are what was checked.
			const oversizedFile = findOversizedRepoSourceFile(Object.entries(files))
			if (oversizedFile) {
				throw new McpCallerError(buildRepoLargeFileMessage(oversizedFile))
			}
			const manifest = parseSavedPackageManifest({
				content: packageJsonContent,
				expectedPackageScope,
			})
			const packageId = existing?.id ?? args.package_id ?? crypto.randomUUID()
			const nameOwner = await getSavedPackageByName(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
				name: manifest.name,
			})
			if (nameOwner && nameOwner.id !== packageId) {
				throw new McpCallerError(
					buildSavedPackageNameCollisionMessage({
						name: manifest.name,
						existingKodyId: nameOwner.kodyId,
						existingPackageId: nameOwner.id,
					}),
				)
			}
			await assertProfileCanPublishImports({
				env: ctx.env,
				request: ctx.callerContext.request,
				ownerUserId: owner.ownerUserId,
				packageName: lookupManifest.name,
				dependencies: lookupManifest.kody.dependencies,
			})
			const canonicalExistingSource =
				existing == null
					? null
					: await getEntitySourceByEntity(ctx.env.APP_DB, {
							userId: owner.ownerUserId,
							entityKind: 'package',
							entityId: packageId,
						})
			const ensuredSource = await ensureEntitySource({
				db: ctx.env.APP_DB,
				env: ctx.env,
				userId: owner.ownerUserId,
				entityKind: 'package',
				entityId: packageId,
				sourceRoot: '/',
				manifestPath: 'package.json',
				requirePersistence: true,
			})
			const priorManifestContent =
				existing == null
					? null
					: await loadPriorPackageManifestContent({
							env: ctx.env,
							userId: owner.ownerUserId,
							source:
								canonicalExistingSource?.id === ensuredSource.id
									? canonicalExistingSource
									: ensuredSource,
						})
			try {
				assertPackagePrivateVisibilityChangeAllowed({
					beforeContent: priorManifestContent,
					afterContent: packageJsonContent,
					isNewPackage: existing == null,
					operation: 'packageSave',
					confirmed: args.confirm_private_visibility_change,
				})
			} catch (error) {
				const message = getErrorMessage(error)
				if (isPrivateVisibilityChangeConfirmationMessage(message)) {
					throw new McpCallerError(message, { cause: error })
				}
				throw error
			}
			if (existing) {
				try {
					await assertPackageSourceOverwriteAllowed({
						env: ctx.env,
						userId: owner.ownerUserId,
						source:
							canonicalExistingSource?.id === ensuredSource.id
								? canonicalExistingSource
								: ensuredSource,
						operation: 'packageSave',
						confirmed: args.confirm_destructive_overwrite,
					})
				} catch (error) {
					const message = getErrorMessage(error)
					// Shared policy helpers throw plain Errors; reclassify the
					// confirmation gate so agents see McpCallerError and Sentry
					// does not open platform-bug issues (KODY issue 7661329778).
					if (isDestructiveOverwriteConfirmationMessage(message)) {
						throw new McpCallerError(message, { cause: error })
					}
					throw error
				}
			}
			await reportCapabilityProgress(ctx.reportProgress, {
				progress: 1,
				total: 4,
				message: 'Syncing your package source — filing bits into the vault…',
			})
			let mergeRequestOpened: {
				requestId: string
				url: string
				credentialNotice: string | null
			} | null = null
			let legacyPlaceholderPublishNotice: string | null = null
			try {
				await syncArtifactSourceSnapshot({
					env: ctx.env,
					userId: owner.ownerUserId,
					baseUrl: ctx.callerContext.baseUrl,
					sourceId: ensuredSource.id,
					bootstrapAccess: ensuredSource.bootstrapAccess ?? null,
					files,
					onLegacyPlaceholderPublishNotice(notice) {
						legacyPlaceholderPublishNotice = notice
					},
					destructiveOverwriteConfirmed: args.confirm_destructive_overwrite,
					privateVisibilityChangeConfirmed:
						args.confirm_private_visibility_change,
					requestedByUserId: ctx.callerContext.user?.userId ?? null,
				})
			} catch (error) {
				if (error instanceof PackageCredentialNeedsApprovalError) {
					const message = createCredentialNeedsApprovalMessage({
						packageName: error.approval.packageName,
						changes: error.approval.changes,
						approvalUrl: buildPackageCapabilityApprovalUrl({
							baseUrl: ctx.callerContext.baseUrl,
							username: owner.ownerScope,
							kodyId: error.approval.kodyId,
						}),
					})
					const bundle = await bundlePausedPublishes({
						viewer: optionalApprovalViewerForCaller(ctx),
						ownerUserId: owner.ownerUserId,
					})
					throw new McpCallerError(
						[
							message,
							bundle ? pausedPublishBundleMessage(bundle) : null,
							legacyPlaceholderPublishNotice,
						]
							.filter(Boolean)
							.join(' '),
						{ cause: error },
					)
				}
				if (error instanceof PackageMergeRequestReadyError) {
					const request = await openPackageMergeRequest({
						env: ctx.env,
						ownerUserId: owner.ownerUserId,
						packageId: error.packageId,
						actorUserId: user.userId,
						branch: error.branch,
						title: error.title,
					})
					mergeRequestOpened = {
						requestId: request.id,
						url: new URL(
							routes.communityPackageMergeRequest.href({
								username: owner.ownerScope,
								kodyId: existing?.kodyId ?? manifest.kody.id,
								requestId: request.id,
							}),
							ctx.callerContext.baseUrl,
						).toString(),
						credentialNotice: error.credentialNotice,
					}
				} else {
					// Failed publish/repo checks (typecheck, docs, …) are caller
					// package bugs. Subclass identity may not survive RepoSession
					// DO RPC on the bootstrap path — match name / JSRPC prefix.
					// KODY-96.
					if (isRepoChecksFailedError(error)) {
						throw new McpCallerError(repoChecksFailedCallerMessage(error), {
							cause: error,
						})
					}
					throw toPackageSavePublishError(error)
				}
			}
			// Read before the insert below, which ends the redirect it counts.
			const [redirectEndedNotice, endedRedirect] = existing
				? [null, null]
				: await Promise.all([
						packageOwnerRedirectEndedNotice({
							db: ctx.env.APP_DB,
							userId: owner.ownerUserId,
							packageName: lookupManifest.name,
						}),
						readPackageOwnerRedirect({
							db: ctx.env.APP_DB,
							userId: owner.ownerUserId,
							slug: getPackageNameLeaf(lookupManifest.name),
						}),
					])
			if (!existing) {
				const now = new Date().toISOString()
				try {
					// Stamp happens here; projection refresh below sees an existing
					// row and will not Kit-sync. Sync now when the actor was newly
					// activated.
					const stamped = await insertSavedPackage(
						ctx.env.APP_DB,
						{
							id: packageId,
							user_id: owner.ownerUserId,
							name: manifest.name,
							description: manifest.kody.description,
							tags_json: JSON.stringify(manifest.kody.tags ?? []),
							search_text: manifest.kody.searchText ?? null,
							source_id: ensuredSource.id,
							has_app: manifest.kody.app ? 1 : 0,
							has_skills: 0,
							hidden: 0,
							is_private: 1,
							created_at: now,
							updated_at: now,
						},
						ctx.env,
						{ actorUserId: owner.actorUserId },
					)
					if (stamped) {
						scheduleKitSubscriberSync({
							env: ctx.env,
							stableUserId: owner.actorUserId,
						})
					}
				} catch (error) {
					const message = getErrorMessage(error)
					// Pre-check covers the common path; this catches races where
					// another create won the (user_id, name) or (user_id, kody_id)
					// unique index between lookup and insert. Drop only the source
					// this invocation just created so a retry does not orphan it.
					if (isSavedPackageUniqueConstraintMessage(message)) {
						await deleteEntitySource(ctx.env, {
							id: ensuredSource.id,
							userId: owner.ownerUserId,
						})
						throw new McpCallerError(
							buildSavedPackageUniqueConstraintCallerMessage({
								name: manifest.name,
								kodyId: manifest.kody.id,
								message,
							}),
							{ cause: error },
						)
					}
					throw error
				}
			}
			await reportCapabilityProgress(ctx.reportProgress, {
				progress: 2,
				total: 4,
				message:
					'Publishing the saved-package projection — jobs, artifacts, and a tidy D1 row…',
			})
			const refreshed = await refreshSavedPackageProjection({
				env: ctx.env,
				baseUrl: ctx.callerContext.baseUrl,
				userId: owner.ownerUserId,
				actorUserId: owner.actorUserId,
				actorCredential: ctx.callerContext.request?.credential ?? null,
				userEmail: packageOwnerEntitlementEmail(owner),
				packageId,
				sourceId: ensuredSource.id,
				waitUntil: ctx.waitUntil,
				firstPublish: !existing,
				creatorUserId: owner.actorUserId,
				creatorProfileId:
					ctx.callerContext.request?.credential.profileId ?? null,
				audit: optionalOrgAuditWriter(
					ctx.env,
					ctx.callerContext.request ?? null,
					orgAuditCauseFromCaller(ctx.callerContext),
				),
			}).catch(async (error: unknown) => {
				// A first save that fails projection (for example the plan's job
				// interval floor) must not leave a half-created package behind:
				// a retry with the fix would then hit the overwrite refusal.
				if (!existing) {
					await rollBackNewPackageSave({
						env: ctx.env,
						userId: owner.ownerUserId,
						actorUserId: owner.actorUserId,
						packageId,
						endedRedirect,
					})
				}
				throw toPackageSavePublishError(error)
			})
			const saved = refreshed.record
			await reportCapabilityProgress(ctx.reportProgress, {
				progress: 3,
				total: 4,
				message: 'Checking pending secret approvals — no spoilers, just gates…',
			})
			const publishedFiles = refreshed.files ?? files
			const pendingSecretApprovals =
				await buildPendingPackageSecretApprovalsSummary({
					env: ctx.env,
					baseUrl: ctx.callerContext.baseUrl,
					userId: owner.ownerUserId,
					orgSlug: secretPageOrgSlugFromCaller(ctx.callerContext),
					packageId: saved.id,
					kodyId: saved.kodyId,
					secretMounts: manifest.kody.secretMounts,
					files,
					storageContext: {
						sessionId: null,
						appId: null,
						packageId: saved.id,
						storageId: null,
					},
				})
			let allowedPackagesPublishNotice: string | null = null
			try {
				allowedPackagesPublishNotice =
					await buildCredentialAllowedPackagesPublishWarningNotice({
						env: ctx.env,
						baseUrl: ctx.callerContext.baseUrl,
						userId: owner.ownerUserId,
						orgSlug: secretPageOrgSlugFromCaller(ctx.callerContext),
						packageId: saved.id,
						packageDisplayName: saved.name,
						kodyId: saved.kodyId,
						// An existing package keeps files this save omits, so scan the
						// published set the projection loaded.
						files: publishedFiles,
						slots: manifest.kody.credentials,
					})
			} catch (error) {
				reportHandledError('package-save-allowed-packages-notice', error)
				// Warning is best-effort: never fail save after persistence.
				allowedPackagesPublishNotice = null
			}
			const held = await loadHeldForApprovalPublishStatus({
				env: ctx.env,
				baseUrl: ctx.callerContext.baseUrl,
				ownerUserId: owner.ownerUserId,
				ownerScope: owner.ownerScope,
				packageId: saved.id,
				kodyId: saved.kodyId,
			})
			// A merge request publishes nothing, so there is no new access to wait on.
			const appAccessApprovalNotice = mergeRequestOpened
				? null
				: await loadAppAccessApprovalNotice({
						env: ctx.env,
						baseUrl: ctx.callerContext.baseUrl,
						ownerUserId: owner.ownerUserId,
						ownerScope: owner.ownerScope,
						packageId: saved.id,
						kodyId: saved.kodyId,
					})
			await reportCapabilityProgress(ctx.reportProgress, {
				progress: 4,
				total: 4,
				message: 'Package save complete — ready when you are.',
			})
			return {
				package_id: saved.id,
				kody_id: saved.kodyId,
				slug: saved.kodyId,
				name: saved.name,
				description: saved.description,
				tags: saved.tags,
				has_app: saved.hasApp,
				hidden: saved.hidden,
				visibility: saved.isPrivate
					? ('private' as const)
					: ('public' as const),
				internet_visible: saved.isInternetVisible,
				redirect_page_to_app: saved.redirectPageToApp === true,
				locked_at: saved.lockedAt ?? null,
				source_id: saved.sourceId,
				created_at: saved.createdAt,
				updated_at: saved.updatedAt,
				pending_secret_package_approvals: pendingSecretApprovals,
				app_access_approval_notice: appAccessApprovalNotice,
				...(saved.hasApp &&
					!mergeRequestOpened &&
					(await claimAppGuide(ctx.env.APP_DB, saved.id))),
				...(mergeRequestOpened
					? {
							status: 'merge_request_opened' as const,
							request_id: mergeRequestOpened.requestId,
							merge_request_url: mergeRequestOpened.url,
							message:
								'Changes are ready in a merge request. The protected package remains unchanged until you merge it.',
						}
					: held
						? { status: 'held_for_approval' as const, ...held }
						: { status: 'published' as const }),
				next_steps: buildPackageSaveNextSteps({
					packageId: saved.id,
					mergeRequestUrl: mergeRequestOpened?.url,
					pendingSecretApprovalsGuidance: pendingSecretApprovals
						? formatPendingPackageSecretApprovalsGuidance(
								pendingSecretApprovals,
							)
						: null,
					allowedPackagesPublishNotice,
					legacyPlaceholderPublishNotice,
					oidcWebhookPublishNotice: buildOidcWebhookPublishNotice(manifest),
					credentialSupplierAliasNotice:
						credentialSupplierAliasPublishNotice(manifest),
					redirectEndedNotice,
					appAccessApprovalNotice,
				}),
			}
		},
	},
)
