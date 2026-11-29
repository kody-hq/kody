// effect-edge: MCP capability handler must return a Promise
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import * as Cause from 'effect/Cause'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
import { McpCallerError } from '#mcp/caller-error.ts'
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
import {
	buildPackagePublishApprovalUrl,
	createPackagePublishLockedMessage,
	isPackagePublishLockedError,
} from '#worker/package-registry/package-publish-lock.ts'
import {
	isRepoChecksFailedError,
	repoChecksFailedCallerMessage,
} from '#worker/repo/repo-checks-failed-error.ts'
import { syncArtifactSourceSnapshot } from '#worker/repo/source-sync.ts'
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
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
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
import { secretPageOrgSlugFromCaller } from '#mcp/secrets/package-approval-url.ts'
import {
	buildPendingPackageSecretApprovalsSummary,
	formatPendingPackageSecretApprovalsGuidance,
} from '#mcp/secrets/pending-package-secret-approvals.ts'
import {
	packageFileSchema,
	packageSummarySchema,
	pendingPackageSecretApprovalsSchema,
} from './shared.ts'
import { credentialPatternNoticeForFiles } from '#worker/repo/credential-pattern-check.ts'
import { buildCredentialAllowedPackagesPublishWarningNotice } from '#worker/credentials/credential-allowed-packages-publish-warning.ts'
import {
	heldForApprovalStatusDescription,
	heldForApprovalStatusShape,
	loadHeldForApprovalPublishStatus,
} from './held-for-approval-publish-status.ts'

const parseSavedPackageManifest = Effect.fn(
	'save-package.parseSavedPackageManifest',
)(function* (input: { content: string; expectedPackageScope: string }) {
	return yield* Effect.try({
		try: () => {
			const manifest = parseAuthoredPackageJson({
				content: input.content,
				manifestPath: 'package.json',
				expectedPackageScope: input.expectedPackageScope,
			})
			assertKodyDescriptionLength(manifest.kody.description)
			return manifest
		},
		catch: (error) => {
			// Caller-authored package.json mistakes (wrong kody.dependencies shape,
			// scope mismatches, etc.) — keep them off Sentry via McpCallerError.
			return new McpCallerError(getErrorMessage(error), { cause: error })
		},
	})
})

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

const rollBackNewPackageSave = Effect.fn('save-package.rollBackNewPackageSave')(
	function* (input: {
		env: Env
		userId: Parameters<typeof deleteSavedPackageProjection>[0]['userId']
		actorUserId: string
		packageId: string
	}) {
		yield* legacy('deleteSavedPackageProjection', () =>
			deleteSavedPackageProjection({ ...input, audit: null }),
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn(
						JSON.stringify({
							message: 'package save rollback failed',
							packageId: input.packageId,
							error: getErrorMessage(error),
						}),
					)
				}),
			),
		)
	},
)

export function buildPackageSaveNextSteps(input: {
	packageId: string
	pendingSecretApprovalsGuidance?: string | null
	credentialPatternsNotice?: string | null
	allowedPackagesPublishNotice?: string | null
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
		input.credentialPatternsNotice,
		input.allowedPackagesPublishNotice,
	].filter((notice): notice is string => Boolean(notice?.trim()))
	const next = steps.join(' ')
	return notices.length > 0 ? `${next}\n\n${notices.join('\n\n')}` : next
}

/**
 * Per-user `saved_packages` uniqueness is on (user_id, name) and
 * (user_id, kody_id). packageSave resolves "existing" by package_id when
 * provided, otherwise by kody_id. A wrong/new package_id must not skip the
 * kody_id check and fall into INSERT — that surfaces as a raw D1 UNIQUE on
 * name (KODY-CLOUDFLARE-5J).
 */
export function buildSavedPackageNameCollisionMessage(input: {
	name: string
	existingKodyId: string
	existingPackageId: string
}) {
	return `A saved package named "${input.name}" already exists (name leaf "${input.existingKodyId}", package_id "${input.existingPackageId}"). Change package.json#name, or call packageSave with package_id "${input.existingPackageId}" to update that package (set confirm_destructive_overwrite: true only after the user explicitly approves overwriting).`
}

export function buildSavedPackageIdMismatchMessage(input: {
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

const packageSaveEffect = Effect.fn('save-package.packageSave')(function* (
	args: InferCapabilitySchema<typeof inputSchema>,
	ctx: CapabilityContext,
) {
	const user = yield* Effect.try({
		try: () => requireMcpUser(ctx.callerContext),
		catch: (error) => error,
	})
	const owner = yield* legacy('resolvePackageOwnerContext', () =>
		resolvePackageOwnerContext(ctx.env, {
			user,
			request: requireMcpRequest(ctx.callerContext),
		}),
	)
	let files = normalizeFiles(args.files)
	let packageJsonContent = files['package.json']
	if (!packageJsonContent) {
		return yield* Effect.fail(
			new McpCallerError('Saved packages require a root package.json file.'),
		)
	}
	const expectedPackageScope = owner.ownerScope
	const lookupManifest = yield* parseSavedPackageManifest({
		content: packageJsonContent,
		expectedPackageScope,
	})
	const { package_id } = args
	let existing =
		package_id !== undefined
			? yield* legacy('getSavedPackageById', () =>
					getSavedPackageById(ctx.env.APP_DB, {
						userId: owner.ownerUserId,
						packageId: package_id,
					}),
				)
			: yield* legacy('resolveSavedPackageRef', () =>
					resolveSavedPackageRef(ctx.env.APP_DB, {
						userId: owner.ownerUserId,
						ref: lookupManifest.kody.id,
						match: 'slug',
					}),
				)
	if (!existing && package_id !== undefined) {
		const byKodyId = yield* legacy('resolveSavedPackageRef', () =>
			resolveSavedPackageRef(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
				ref: lookupManifest.kody.id,
				match: 'slug',
			}),
		)
		if (byKodyId) {
			return yield* Effect.fail(
				new McpCallerError(
					buildSavedPackageIdMismatchMessage({
						requestedPackageId: package_id,
						existingKodyId: byKodyId.kodyId,
						existingPackageId: byKodyId.id,
					}),
				),
			)
		}
	}
	const authorizeCtx = {
		env: ctx.env,
		request: ctx.callerContext.request,
	}
	if (existing) {
		yield* legacy('authorizePackageWrite', () =>
			authorizePackageWrite(authorizeCtx, {
				id: existing.id,
				userId: existing.userId,
				label: existing.name,
			}),
		)
	} else {
		yield* legacy('authorizePackageCreate', () =>
			authorizePackageCreate(authorizeCtx),
		)
	}
	if (!existing) {
		yield* legacy('assertWithinEntitlement', () =>
			assertWithinEntitlement({
				db: ctx.env.APP_DB,
				userId: owner.ownerUserId,
				email: packageOwnerEntitlementEmail(owner),
				resource: 'saved_packages',
			}),
		)
		packageJsonContent = injectDefaultPrivateField(packageJsonContent)
		files = { ...files, 'package.json': packageJsonContent }
	}
	// Gate on the final file set (after injectDefaultPrivateField) so the
	// exact bytes handed to syncArtifactSourceSnapshot are what was checked.
	const oversizedFile = findOversizedRepoSourceFile(Object.entries(files))
	if (oversizedFile) {
		return yield* Effect.fail(
			new McpCallerError(buildRepoLargeFileMessage(oversizedFile)),
		)
	}
	const manifest = yield* parseSavedPackageManifest({
		content: packageJsonContent,
		expectedPackageScope,
	})
	const packageId = existing?.id ?? args.package_id ?? crypto.randomUUID()
	const nameOwner = yield* legacy('getSavedPackageByName', () =>
		getSavedPackageByName(ctx.env.APP_DB, {
			userId: owner.ownerUserId,
			name: manifest.name,
		}),
	)
	if (nameOwner && nameOwner.id !== packageId) {
		return yield* Effect.fail(
			new McpCallerError(
				buildSavedPackageNameCollisionMessage({
					name: manifest.name,
					existingKodyId: nameOwner.kodyId,
					existingPackageId: nameOwner.id,
				}),
			),
		)
	}
	yield* legacy('assertProfileCanPublishImports', () =>
		assertProfileCanPublishImports({
			env: ctx.env,
			request: ctx.callerContext.request,
			ownerUserId: owner.ownerUserId,
			packageName: lookupManifest.name,
			dependencies: lookupManifest.kody.dependencies,
		}),
	)
	const canonicalExistingSource =
		existing == null
			? null
			: yield* legacy('getEntitySourceByEntity', () =>
					getEntitySourceByEntity(ctx.env.APP_DB, {
						userId: owner.ownerUserId,
						entityKind: 'package',
						entityId: packageId,
					}),
				)
	const ensuredSource = yield* legacy('ensureEntitySource', () =>
		ensureEntitySource({
			db: ctx.env.APP_DB,
			env: ctx.env,
			userId: owner.ownerUserId,
			entityKind: 'package',
			entityId: packageId,
			sourceRoot: '/',
			manifestPath: 'package.json',
			requirePersistence: true,
		}),
	)
	const priorManifestContent =
		existing == null
			? null
			: yield* legacy('loadPriorPackageManifestContent', () =>
					loadPriorPackageManifestContent({
						env: ctx.env,
						userId: owner.ownerUserId,
						source:
							canonicalExistingSource?.id === ensuredSource.id
								? canonicalExistingSource
								: ensuredSource,
					}),
				)
	yield* Effect.gen(function* () {
		yield* Effect.try({
			try: () =>
				assertPackagePrivateVisibilityChangeAllowed({
					beforeContent: priorManifestContent,
					afterContent: packageJsonContent,
					isNewPackage: existing == null,
					operation: 'packageSave',
					confirmed: args.confirm_private_visibility_change,
				}),
			catch: (error) => error,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				const message = getErrorMessage(error)
				if (isPrivateVisibilityChangeConfirmationMessage(message)) {
					return yield* Effect.fail(
						new McpCallerError(message, { cause: error }),
					)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (existing) {
		yield* legacy('assertPackageSourceOverwriteAllowed', () =>
			assertPackageSourceOverwriteAllowed({
				env: ctx.env,
				userId: owner.ownerUserId,
				source:
					canonicalExistingSource?.id === ensuredSource.id
						? canonicalExistingSource
						: ensuredSource,
				operation: 'packageSave',
				confirmed: args.confirm_destructive_overwrite,
			}),
		).pipe(
			Effect.catch((error) =>
				Effect.gen(function* () {
					const message = getErrorMessage(error)
					// Shared policy helpers throw plain Errors; reclassify the
					// confirmation gate so agents see McpCallerError and Sentry
					// does not open platform-bug issues (KODY issue 7661329778).
					if (isDestructiveOverwriteConfirmationMessage(message)) {
						return yield* Effect.fail(
							new McpCallerError(message, { cause: error }),
						)
					}
					return yield* Effect.fail(error)
				}),
			),
		)
	}
	yield* legacy('reportCapabilityProgress', () =>
		reportCapabilityProgress(ctx.reportProgress, {
			progress: 1,
			total: 4,
			message: 'Syncing your package source — filing bits into the vault…',
		}),
	)
	yield* legacy('syncArtifactSourceSnapshot', () =>
		syncArtifactSourceSnapshot({
			env: ctx.env,
			userId: owner.ownerUserId,
			baseUrl: ctx.callerContext.baseUrl,
			sourceId: ensuredSource.id,
			bootstrapAccess: ensuredSource.bootstrapAccess ?? null,
			files,
			destructiveOverwriteConfirmed: args.confirm_destructive_overwrite,
			privateVisibilityChangeConfirmed: args.confirm_private_visibility_change,
			requestedByUserId: ctx.callerContext.user?.userId ?? null,
		}),
	).pipe(
		Effect.catch((error) =>
			Effect.gen(function* () {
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
					const bundle = yield* legacy('bundlePausedPublishes', () =>
						bundlePausedPublishes({
							viewer: optionalApprovalViewerForCaller(ctx),
							ownerUserId: owner.ownerUserId,
						}),
					)
					return yield* Effect.fail(
						new McpCallerError(
							bundle
								? `${message} ${pausedPublishBundleMessage(bundle)}`
								: message,
							{ cause: error },
						),
					)
				}
				if (isPackagePublishLockedError(error)) {
					return yield* Effect.fail(
						new McpCallerError(
							createPackagePublishLockedMessage({
								packageName: error.packageName,
								approvalUrl: buildPackagePublishApprovalUrl({
									baseUrl: ctx.callerContext.baseUrl,
									username: owner.ownerScope,
									kodyId: existing?.kodyId ?? manifest.kody.id,
									commit: error.pendingCommit,
								}),
							}),
							{ cause: error },
						),
					)
				}
				// Failed publish/repo checks (typecheck, docs, …) are caller
				// package bugs. Subclass identity may not survive RepoSession
				// DO RPC on the bootstrap path — match name / JSRPC prefix.
				// KODY-96.
				if (isRepoChecksFailedError(error)) {
					return yield* Effect.fail(
						new McpCallerError(repoChecksFailedCallerMessage(error), {
							cause: error,
						}),
					)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (!existing) {
		const now = DateTime.formatIso(yield* DateTime.now)
		yield* Effect.gen(function* () {
			// Stamp happens here; projection refresh below sees an existing
			// row and will not Kit-sync. Sync now when the actor was newly
			// activated.
			const stamped = yield* legacy('insertSavedPackage', () =>
				insertSavedPackage(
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
				),
			)
			if (stamped) {
				scheduleKitSubscriberSync({
					env: ctx.env,
					stableUserId: owner.actorUserId,
				})
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)
					const message = getErrorMessage(error)
					// Pre-check covers the common path; this catches races where
					// another create won the (user_id, name) or (user_id, kody_id)
					// unique index between lookup and insert. Drop only the source
					// this invocation just created so a retry does not orphan it.
					if (isSavedPackageUniqueConstraintMessage(message)) {
						yield* legacy('deleteEntitySource', () =>
							deleteEntitySource(ctx.env, {
								id: ensuredSource.id,
								userId: owner.ownerUserId,
							}),
						)
						return yield* Effect.fail(
							new McpCallerError(
								buildSavedPackageUniqueConstraintCallerMessage({
									name: manifest.name,
									kodyId: manifest.kody.id,
									message,
								}),
								{ cause: error },
							),
						)
					}
					return yield* Effect.fail(error)
				}),
			),
		)
	}
	yield* legacy('reportCapabilityProgress', () =>
		reportCapabilityProgress(ctx.reportProgress, {
			progress: 2,
			total: 4,
			message:
				'Publishing the saved-package projection — jobs, artifacts, and a tidy D1 row…',
		}),
	)
	const refreshed = yield* legacy('refreshSavedPackageProjection', () =>
		refreshSavedPackageProjection({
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
			creatorProfileId: ctx.callerContext.request?.credential.profileId ?? null,
			audit: optionalOrgAuditWriter(
				ctx.env,
				ctx.callerContext.request ?? null,
				orgAuditCauseFromCaller(ctx.callerContext),
			),
		}),
	).pipe(
		Effect.catch((error: unknown) =>
			Effect.gen(function* () {
				// A first save that fails projection (for example the plan's job
				// interval floor) must not leave a half-created package behind:
				// a retry with the fix would then hit the overwrite refusal.
				if (!existing) {
					yield* rollBackNewPackageSave({
						env: ctx.env,
						userId: owner.ownerUserId,
						actorUserId: owner.actorUserId,
						packageId,
					})
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	const saved = refreshed.record
	yield* legacy('reportCapabilityProgress', () =>
		reportCapabilityProgress(ctx.reportProgress, {
			progress: 3,
			total: 4,
			message: 'Checking pending secret approvals — no spoilers, just gates…',
		}),
	)
	const publishedFiles = refreshed.files ?? files
	const pendingSecretApprovals = yield* legacy(
		'buildPendingPackageSecretApprovalsSummary',
		() =>
			buildPendingPackageSecretApprovalsSummary({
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
			}),
	)
	// Warning is best-effort: never fail save after persistence.
	const allowedPackagesPublishNotice = yield* legacy(
		'buildCredentialAllowedPackagesPublishWarningNotice',
		() =>
			buildCredentialAllowedPackagesPublishWarningNotice({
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
			}),
	).pipe(Effect.catch(() => Effect.succeed(null)))
	const held = yield* loadHeldForApprovalPublishStatus({
		env: ctx.env,
		baseUrl: ctx.callerContext.baseUrl,
		ownerUserId: owner.ownerUserId,
		ownerScope: owner.ownerScope,
		packageId: saved.id,
		kodyId: saved.kodyId,
	})
	yield* legacy('reportCapabilityProgress', () =>
		reportCapabilityProgress(ctx.reportProgress, {
			progress: 4,
			total: 4,
			message: 'Package save complete — ready when you are.',
		}),
	)
	return {
		package_id: saved.id,
		kody_id: saved.kodyId,
		slug: saved.kodyId,
		name: saved.name,
		description: saved.description,
		tags: saved.tags,
		has_app: saved.hasApp,
		hidden: saved.hidden,
		visibility: saved.isPrivate ? ('private' as const) : ('public' as const),
		internet_visible: saved.isInternetVisible,
		locked_at: saved.lockedAt ?? null,
		source_id: saved.sourceId,
		created_at: saved.createdAt,
		updated_at: saved.updatedAt,
		pending_secret_package_approvals: pendingSecretApprovals,
		...(held
			? { status: 'held_for_approval' as const, ...held }
			: { status: 'published' as const }),
		next_steps: buildPackageSaveNextSteps({
			packageId: saved.id,
			pendingSecretApprovalsGuidance: pendingSecretApprovals
				? formatPendingPackageSecretApprovalsGuidance(pendingSecretApprovals)
				: null,
			credentialPatternsNotice: yield* legacy(
				'credentialPatternNoticeForFiles',
				() => credentialPatternNoticeForFiles(publishedFiles),
			),
			allowedPackagesPublishNotice,
		}),
	}
})

export const savePackageCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageSave',
		walletGuard: 'repo_change',
		contextRuns: 'allow',
		orgPermission: ['package:write', 'package:create'],
		description: `Create or replace a saved package by writing a complete UTF-8 text file set (no binary assets). Coding agents with local filesystem/git access should prefer packageGetGitRemote (pass create: true for new packages) to clone, edit, push, and publish with packagePublishExternalPush; tool-only agents use packageSave or repo sessions. The package repo is rooted at package.json and package.json#kody is the Kody-specific metadata block. Publish requires non-empty root README.md (human-focused: what it does, prerequisites, setup, done-when, plus a concise Intent section) and AGENTS.md (agent-focused: imports, smoke tests, edge cases). Ask the user if intent is unclear. ${defaultPackagePrivateGuidance} ${productionPackageSourceSafetyPolicy}`,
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
			status: z
				.enum(['published', 'held_for_approval'])
				.describe(
					`published: the saved files are live. held_for_approval: ${heldForApprovalStatusDescription}`,
				),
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
		handler: (args, ctx) => runEdge(packageSaveEffect(args, ctx)),
	},
)
