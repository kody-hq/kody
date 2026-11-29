import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as DateTime from 'effect/DateTime'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { loadWritableAccountSavedPackage } from '#app/account-package-write-access.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadPublicTreeFiles } from '#app/package-files-data.ts'
import { buildPublishCommitDiff } from '#app/package-publish-diff.ts'
import type {
	AccountPackageApprovePublishLoaderData,
	AccountPackagePublishCheckPayload,
} from '#universal/loader-data.ts'
import { getPackageTreeHref } from '#universal/package-files.ts'
import { routes } from '#universal/routes.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	packageMutationResult,
	type PackageMutationResult,
} from './package-mutation-result.ts'
import {
	fullGitCommitShaRequiredMessage,
	isGitCommitSha,
	isSavedPackageLocked,
} from '#worker/package-registry/package-publish-lock.ts'
import { isUnknownRequestedCommitMessage } from '#worker/repo/requested-commit-error.ts'
import { setSavedPackageLockedAt } from '#worker/package-registry/repo.ts'
import { readArtifactTreeAtCommit } from '#worker/repo/artifact-file.ts'
import { resolveArtifactSourceHead } from '#worker/repo/artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { resolveListingBehindPublishHint } from '#worker/community/resolve-listing-behind-publish-hint.ts'
import { loadSecretMountCompatNotice } from '#worker/package-runtime/secret-mount-compat.ts'
import { buildCredentialAllowedPackagesPublishWarningNotice } from '#worker/credentials/credential-allowed-packages-publish-warning.ts'

type AuthenticatedUser = NonNullable<
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
>

export const loadAccountPackageApprovePublishData = Effect.fn(
	'account-package-publish-lock.loadAccountPackageApprovePublishData',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
	commit?: string
}): Effect.fn.Return<
	AccountPackageApprovePublishLoaderData | { ok: false; error: string },
	unknown
> {
	const resolved = yield* loadWritableAccountSavedPackage({
		env: input.env,
		user: input.user,
		packageId: input.packageId,
		permission: 'package:write',
	})
	if (!resolved.ok) {
		return { ok: false, error: 'Package not found.' }
	}
	const { savedPackage, ownerUserId } = resolved.package
	const source = yield* legacy(
		'account-package-publish-lock.getEntitySourceById',
		() => getEntitySourceById(input.env.APP_DB, savedPackage.sourceId),
	)
	if (!source || source.user_id !== ownerUserId) {
		return { ok: false, error: 'Package source not found.' }
	}
	const requestUrl = new URL(input.request.url)
	const requestedCommit =
		input.commit?.trim() ?? requestUrl.searchParams.get('commit')?.trim() ?? ''
	const pendingIsDefaultHead = !requestedCommit
	let pendingCommit: string | null = null
	if (requestedCommit) {
		if (!isGitCommitSha(requestedCommit)) {
			return { ok: false, error: fullGitCommitShaRequiredMessage }
		}
		pendingCommit = requestedCommit.toLowerCase()
	} else {
		const head = yield* legacy(
			'account-package-publish-lock.resolveArtifactSourceHead',
			() => resolveArtifactSourceHead(input.env, source.repo_id),
		)
		pendingCommit = head.commit
	}
	const publishedCommit = source.published_commit
	const alreadyPublished =
		pendingCommit != null &&
		publishedCommit != null &&
		pendingCommit === publishedCommit
	const [publishedFiles, pendingFiles] = alreadyPublished
		? [
				{ files: {}, resolved: true },
				{ files: {}, resolved: true },
			]
		: yield* Effect.all(
				[
					loadPublishCompareTree({
						env: input.env,
						request: input.request,
						sourceId: source.id,
						sourceRepoId: source.repo_id,
						commit: publishedCommit,
					}),
					loadPublishCompareTree({
						env: input.env,
						request: input.request,
						sourceId: source.id,
						sourceRepoId: source.repo_id,
						commit: pendingCommit,
					}),
				],
				{ concurrency: 'unbounded' },
			)
	const unpublishedCompare = publishedCommit != null && !publishedFiles.resolved
	const pendingMissing = !pendingFiles.resolved
	const ownerBinding = yield* legacy(
		'account-package-publish-lock.loadOrgBindingForOrg',
		() =>
			loadOrgBindingForOrg(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				ownerUserId,
			),
	)
	const ownerUsername = ownerBinding?.org.slug ?? input.user.username
	// Listing auto-follows promote. A behind hint here means sync or backfill
	// has not caught up yet — rare, and not a manual republish step.
	const listing =
		publishedCommit == null
			? null
			: yield* legacy(
					'account-package-publish-lock.resolveListingBehindPublishHint',
					() =>
						resolveListingBehindPublishHint({
							db: input.env.APP_DB,
							ownerUserId,
							packageId: savedPackage.id,
							ownerUsername,
							kodyId: savedPackage.kodyId,
							promotedCommit: publishedCommit,
						}),
				)
	return {
		ok: true,
		email: input.user.email,
		package: {
			id: savedPackage.id,
			name: savedPackage.name,
			kodyId: savedPackage.kodyId,
			sourceId: savedPackage.sourceId,
			lockedAt: savedPackage.lockedAt,
		},
		publishedCommit,
		pendingCommit,
		alreadyPublished,
		pendingIsDefaultHead,
		filesHref: getPackageTreeHref({
			username: ownerUsername,
			kodyId: savedPackage.kodyId,
		}),
		packageHref: routes.communityPackage.href({
			username: ownerUsername,
			kodyId: savedPackage.kodyId,
		}),
		listing,
		secretMountCompatNotice:
			pendingCommit == null
				? null
				: yield* legacy(
						'account-package-publish-lock.loadSecretMountCompatNotice',
						() =>
							loadSecretMountCompatNotice({
								env: input.env,
								userId: ownerUserId,
								sourceId: source.id,
								nextCommit: pendingCommit,
								nextFiles: pendingFiles.files,
								previousCommit: publishedCommit,
								previousFiles: publishedFiles.files,
								sourceRoot: source.source_root,
							}),
					),
		allowedPackagesPublishNotice:
			pendingCommit == null
				? null
				: yield* legacy(
						'account-package-publish-lock.buildCredentialAllowedPackagesPublishWarningNotice',
						() =>
							buildCredentialAllowedPackagesPublishWarningNotice({
								env: input.env,
								baseUrl: getAppBaseUrl({ env: input.env }),
								userId: ownerUserId,
								orgSlug: ownerUsername,
								packageId: savedPackage.id,
								packageDisplayName: savedPackage.name,
								kodyId: savedPackage.kodyId,
								files: pendingFiles.files,
								sourceRoot: source.source_root,
							}),
					).pipe(Effect.catch(() => Effect.sync(() => null))),
		diff:
			unpublishedCompare || pendingMissing
				? { files: [], omittedCount: 0 }
				: yield* legacy(
						'account-package-publish-lock.buildPublishCommitDiff',
						() =>
							buildPublishCommitDiff(publishedFiles.files, pendingFiles.files),
					),
	}
})

const loadPublishCompareTree = Effect.fn(
	'account-package-publish-lock.loadPublishCompareTree',
)(function* (input: {
	env: Env
	request: Request
	sourceId: string
	sourceRepoId: string | null
	commit: string | null
}): Effect.fn.Return<
	{ files: Record<string, string>; resolved: boolean },
	unknown
> {
	const { commit, sourceRepoId } = input
	if (!commit) return { files: {}, resolved: false }
	const publicTree = yield* legacy(
		'account-package-publish-lock.loadPublicTreeFiles',
		() =>
			loadPublicTreeFiles({
				env: input.env,
				request: input.request,
				sourceId: input.sourceId,
				sourceRepoId: input.sourceRepoId,
				commit,
				pinnedCommit: commit,
			}),
	)
	if (Object.keys(publicTree.files).length > 0) {
		return { files: publicTree.files, resolved: true }
	}
	if (!sourceRepoId) return { files: {}, resolved: false }
	return yield* Effect.gen(function* () {
		const files = yield* legacy(
			'account-package-publish-lock.readArtifactTreeAtCommit',
			() =>
				readArtifactTreeAtCommit({
					env: input.env,
					repoId: sourceRepoId,
					commit,
				}),
		)
		if (files == null) return { files: {}, resolved: false }
		return { files, resolved: true }
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				return { files: {}, resolved: false }
			}),
		),
	)
})

type PublishMutationContext = {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
}
export function lockAccountPackage(input: PublishMutationContext) {
	return changePackagePublishState({ ...input, action: 'lock' })
}
export function unlockAccountPackage(input: PublishMutationContext) {
	return changePackagePublishState({ ...input, action: 'unlock' })
}
export function approveAccountPackagePublish(
	input: PublishMutationContext & { commit: string },
) {
	return changePackagePublishState({ ...input, action: 'approve-publish' })
}
const changePackagePublishState = Effect.fn(
	'account-package-publish-lock.changePackagePublishState',
)(function* (
	input: PublishMutationContext &
		(
			| { action: 'lock' | 'unlock' }
			| { action: 'approve-publish'; commit: string }
		),
): Effect.fn.Return<PackageMutationResult, unknown> {
	const action = input.action
	const packageId = input.packageId.trim()
	if (!packageId) {
		return packageMutationResult(
			{ ok: false, error: 'Package id is required.' },
			400,
		)
	}
	const resolved = yield* loadWritableAccountSavedPackage({
		env: input.env,
		user: input.user,
		packageId,
		permission: 'package:write',
	})
	if (!resolved.ok)
		return packageMutationResult(
			{ ok: false, error: 'Package not found.' },
			404,
		)
	const { savedPackage, ownerUserId, actorUserId } = resolved.package

	if (action === 'lock' || action === 'unlock') {
		if (action === 'lock' && isSavedPackageLocked(savedPackage.lockedAt)) {
			return packageMutationResult({ ok: true, packageId })
		}
		const changed = yield* legacy(
			'account-package-publish-lock.setSavedPackageLockedAt',
			() =>
				setSavedPackageLockedAt(input.env.APP_DB, {
					userId: ownerUserId,
					packageId,
					lockedAt:
						action === 'lock'
							? DateTime.toDate(DateTime.nowUnsafe()).toISOString()
							: null,
				}),
		)
		if (!changed) {
			return packageMutationResult(
				{ ok: false, error: 'Package not found.' },
				404,
			)
		}
		return packageMutationResult({ ok: true, packageId })
	}

	const commit = ('commit' in input ? input.commit : '').trim().toLowerCase()
	if (!isGitCommitSha(commit)) {
		return packageMutationResult(
			{
				ok: false,
				error: fullGitCommitShaRequiredMessage,
			},
			400,
		)
	}
	const locked = isSavedPackageLocked(savedPackage.lockedAt)
	const source = yield* legacy(
		'account-package-publish-lock.getEntitySourceById',
		() => getEntitySourceById(input.env.APP_DB, savedPackage.sourceId),
	)
	if (!source || source.user_id !== ownerUserId) {
		return packageMutationResult(
			{ ok: false, error: 'Package source not found.' },
			404,
		)
	}
	const sessionId = `approve-publish-${savedPackage.id}`
	let publishResult: Awaited<
		ReturnType<ReturnType<typeof repoSessionRpc>['publishFromExternalRef']>
	>
	{
		const attempt2 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* legacy(
					'account-package-publish-lock.publishFromExternalRef',
					() =>
						repoSessionRpc(input.env, sessionId).publishFromExternalRef({
							sessionId,
							sourceId: source.id,
							userId: ownerUserId,
							newCommit: commit,
							...(locked ? { allowLockedPublish: true } : {}),
							requestedByUserId: actorUserId,
							// Owner explicitly chose this commit on approve-publish. If a
							// published-only fleet migration advanced published_commit to a sibling
							// of pending HEAD, this is not a fast-forward; allowForce + overwrite
							// confirmation (this click) still requires a restorable backup.
							allowForce: true,
							destructiveOverwriteConfirmed: true,
							baseUrl: getAppBaseUrl({
								env: input.env,
								requestUrl: input.request.url,
							}),
							rebuildPackageArtifacts: true,
						}),
				)
			}),
		)
		if (Exit.isFailure(attempt2)) {
			const error = Cause.squash(attempt2.cause)

			// Only the checkout classifier's message. A later NotFoundError
			// (ancestry walk, missing blob) must not be relabeled as this commit.
			const message = getErrorMessage(error)
			if (isUnknownRequestedCommitMessage(message)) {
				return packageMutationResult({ ok: false, error: message }, 400)
			}
			return yield* Effect.fail(error)
		} else {
			publishResult = attempt2.value
		}
	}
	switch (publishResult.status) {
		case 'published':
		case 'already_published': {
			const ownerBinding = yield* legacy(
				'account-package-publish-lock.loadOrgBindingForOrg',
				() =>
					loadOrgBindingForOrg(
						input.env.APP_DB,
						input.user.mcpUser.userId,
						ownerUserId,
					),
			)
			const ownerUsername = ownerBinding?.org.slug ?? input.user.username
			const listing = yield* legacy(
				'account-package-publish-lock.resolveListingBehindPublishHint',
				() =>
					resolveListingBehindPublishHint({
						db: input.env.APP_DB,
						ownerUserId,
						packageId,
						ownerUsername,
						kodyId: savedPackage.kodyId,
						promotedCommit: commit,
					}),
			)
			const secretMountCompat = yield* legacy(
				'account-package-publish-lock.loadSecretMountCompatNotice',
				() =>
					loadSecretMountCompatNotice({
						env: input.env,
						userId: ownerUserId,
						sourceId: source.id,
						nextCommit: commit,
						previousCommit: source.published_commit,
					}),
			)
			return packageMutationResult({
				ok: true,
				packageId,
				listing,
				secret_mount_compat: secretMountCompat,
			})
		}
		case 'checks_failed':
			return packageMutationResult(
				{
					ok: false,
					error: formatPublishChecksFailedMessage(publishResult.failed_checks),
					failed_checks: publishResult.failed_checks,
				},
				400,
			)
		case 'not_fast_forward':
			return packageMutationResult(
				{ ok: false, error: publishResult.message },
				400,
			)
		case 'locked':
			return packageMutationResult(
				{
					ok: false,
					error: 'Could not promote this locked package. Reload and try again.',
				},
				409,
			)
		case 'approval_required':
			return packageMutationResult(
				{ ok: false, error: publishResult.message },
				409,
			)
		default: {
			const exhaustive: never = publishResult
			return yield* Effect.fail(
				new Error(`Unknown approve-publish status: ${String(exhaustive)}`),
			)
		}
	}
})

export const publishChecksFailedLead =
	'Publish checks failed for this commit. Fix the package, push a new commit, and approve that one.'

/** Lead line plus each failed check message, as publish reports them. */
export function formatPublishChecksFailedMessage(
	failedChecks: ReadonlyArray<{ ok?: boolean; message: string }>,
): string {
	const messages = failedChecks
		.filter((check) => check.ok !== true)
		.map((check) => check.message.trim())
		.filter((message) => message.length > 0)
	return messages.length > 0
		? `${publishChecksFailedLead}\n\n${messages.join('\n\n')}`
		: publishChecksFailedLead
}

/**
 * Run the authoring publish checks on the commit an approve-publish page
 * would promote, without publishing it. Same clone and checks Promote runs
 * (RepoSession `checkExternalRef`), so a failing commit shows its failures
 * on the page instead of at Promote. Promote still re-runs the checks.
 */
export const checkAccountPackagePublishCommit = Effect.fn(
	'account-package-publish-lock.checkAccountPackagePublishCommit',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
	commit: string
}): Effect.fn.Return<
	{ data: AccountPackagePublishCheckPayload; status: number },
	unknown
> {
	const packageId = input.packageId.trim()
	const resolved = packageId
		? yield* loadWritableAccountSavedPackage({
				env: input.env,
				user: input.user,
				packageId,
				permission: 'package:write',
			})
		: null
	if (!resolved?.ok) {
		return { data: { ok: false, error: 'Package not found.' }, status: 404 }
	}
	const commit = input.commit.trim().toLowerCase()
	if (!isGitCommitSha(commit)) {
		return {
			data: { ok: false, error: fullGitCommitShaRequiredMessage },
			status: 400,
		}
	}
	const { savedPackage, ownerUserId } = resolved.package
	const source = yield* legacy(
		'account-package-publish-lock.getEntitySourceById',
		() => getEntitySourceById(input.env.APP_DB, savedPackage.sourceId),
	)
	if (!source || source.user_id !== ownerUserId) {
		return {
			data: { ok: false, error: 'Package source not found.' },
			status: 404,
		}
	}
	const sessionId = `approve-publish-check-${savedPackage.id}`
	return yield* Effect.gen(function* () {
		const result = yield* legacy(
			'account-package-publish-lock.checkExternalRef',
			() =>
				repoSessionRpc(input.env, sessionId).checkExternalRef({
					sourceId: source.id,
					userId: ownerUserId,
					commit,
					baseUrl: getAppBaseUrl({
						env: input.env,
						requestUrl: input.request.url,
					}),
				}),
		)
		return {
			data: {
				ok: true as const,
				commit: result.commit,
				checksOk: result.ok,
				failedChecks: result.results
					.filter((check) => !check.ok)
					.map((check) => ({ kind: check.kind, message: check.message })),
			},
			status: 200,
		}
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				const message = getErrorMessage(error)
				if (isUnknownRequestedCommitMessage(message)) {
					return { data: { ok: false as const, error: message }, status: 400 }
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
