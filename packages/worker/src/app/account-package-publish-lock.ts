import { reportHandledError } from '#worker/outbound/typed-failure.ts'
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
import { runProtectedMainMigrationForPackage } from '#worker/package-capabilities/package-merge-requests.ts'
import { guestWebsiteWriteError } from '#worker/guest/guest-policy.ts'
import { resolveListingBehindPublishHint } from '#worker/community/resolve-listing-behind-publish-hint.ts'
import { loadSecretMountCompatNotice } from '#worker/package-runtime/secret-mount-compat.ts'
import { buildCredentialAllowedPackagesPublishWarningNotice } from '#worker/credentials/credential-allowed-packages-publish-warning.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	buildOidcWebhookPublishNotice,
	loadPublishedOidcWebhookNotice,
} from '#worker/package-registry/oidc-webhook-publish.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export async function loadAccountPackageApprovePublishData(input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
	commit?: string
}): Promise<
	AccountPackageApprovePublishLoaderData | { ok: false; error: string }
> {
	const resolved = await loadWritableAccountSavedPackage({
		env: input.env,
		user: input.user,
		packageId: input.packageId,
		permission: 'package:publish',
	})
	if (!resolved.ok) {
		return { ok: false, error: 'Package not found.' }
	}
	const { savedPackage, ownerUserId } = resolved.package
	const source = await getEntitySourceById(
		input.env.APP_DB,
		savedPackage.sourceId,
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
		const head = await withDeadline(
			{
				label: 'artifacts.source_head',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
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
		: await Promise.all([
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
			])
	const unpublishedCompare = publishedCommit != null && !publishedFiles.resolved
	const pendingMissing = !pendingFiles.resolved
	const ownerBinding = await loadOrgBindingForOrg(
		input.env.APP_DB,
		input.user.mcpUser.userId,
		ownerUserId,
	)
	const ownerUsername = ownerBinding?.org.slug ?? input.user.username
	if (isSavedPackageLocked(savedPackage.lockedAt)) {
		const mergeRequestsUrl = new URL(
			routes.communityPackageMergeRequests.href({
				username: ownerUsername,
				kodyId: savedPackage.kodyId,
			}),
			getAppBaseUrl({ env: input.env, requestUrl: input.request.url }),
		).toString()
		return {
			ok: false,
			error: `This package is protected. Push changes to a branch and open a merge request: ${mergeRequestsUrl}`,
		}
	}
	const oidcNotice = alreadyPublished
		? loadPublishedOidcWebhookNotice({
				env: input.env,
				userId: ownerUserId,
				sourceId: source.id,
				source,
			})
		: buildPendingOidcWebhookNotice({
				manifestPath: source.manifest_path,
				publishedContent: publishedFiles.files[source.manifest_path],
				pendingContent: pendingFiles.files[source.manifest_path],
			})
	// The listing, publish notices, and diff use the same resolved commits.
	const [listing, secretMountCompatNotice, allowedPackagesPublishNotice, diff] =
		await Promise.all([
			publishedCommit == null
				? null
				: resolveListingBehindPublishHint({
						db: input.env.APP_DB,
						ownerUserId,
						packageId: savedPackage.id,
						ownerUsername,
						kodyId: savedPackage.kodyId,
						promotedCommit: publishedCommit,
					}),
			pendingCommit == null
				? null
				: loadSecretMountCompatNotice({
						env: input.env,
						userId: ownerUserId,
						sourceId: source.id,
						nextCommit: pendingCommit,
						nextFiles: pendingFiles.files,
						previousCommit: publishedCommit,
						previousFiles: publishedFiles.files,
						sourceRoot: source.source_root,
					}),
			pendingCommit == null
				? null
				: buildCredentialAllowedPackagesPublishWarningNotice({
						env: input.env,
						baseUrl: getAppBaseUrl({ env: input.env }),
						userId: ownerUserId,
						orgSlug: ownerUsername,
						packageId: savedPackage.id,
						packageDisplayName: savedPackage.name,
						kodyId: savedPackage.kodyId,
						files: pendingFiles.files,
						sourceRoot: source.source_root,
					}).catch((error: unknown) => {
						reportHandledError(
							'load-account-package-approve-publish-pending-checks',
							error,
						)
						return null
					}),
			unpublishedCompare || pendingMissing
				? { files: [], omittedCount: 0 }
				: buildPublishCommitDiff(publishedFiles.files, pendingFiles.files),
		])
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
		secretMountCompatNotice,
		allowedPackagesPublishNotice,
		oidcWebhookPublishNotice: await oidcNotice,
		diff,
	}
}

function buildPendingOidcWebhookNotice(input: {
	manifestPath: string
	publishedContent: string | undefined
	pendingContent: string | undefined
}) {
	if (input.publishedContent == null || input.pendingContent == null) {
		return null
	}
	try {
		const previous = parseAuthoredPackageJson({
			content: input.publishedContent,
			manifestPath: input.manifestPath,
			mode: 'published',
		})
		const pending = parseAuthoredPackageJson({
			content: input.pendingContent,
			manifestPath: input.manifestPath,
		})
		return buildOidcWebhookPublishNotice(pending, previous)
	} catch (error) {
		reportHandledError(
			'load-account-package-approve-publish-oidc-notice',
			error,
		)
		return null
	}
}

async function loadPublishCompareTree(input: {
	env: Env
	request: Request
	sourceId: string
	sourceRepoId: string | null
	commit: string | null
}): Promise<{ files: Record<string, string>; resolved: boolean }> {
	if (!input.commit) return { files: {}, resolved: false }
	const publicTree = await loadPublicTreeFiles({
		env: input.env,
		request: input.request,
		sourceId: input.sourceId,
		sourceRepoId: input.sourceRepoId,
		commit: input.commit,
		pinnedCommit: input.commit,
	})
	if (Object.keys(publicTree.files).length > 0) {
		return { files: publicTree.files, resolved: true }
	}
	if (!input.sourceRepoId) return { files: {}, resolved: false }
	try {
		const files = await readArtifactTreeAtCommit({
			env: input.env,
			repoId: input.sourceRepoId,
			commit: input.commit,
		})
		if (files == null) return { files: {}, resolved: false }
		return { files, resolved: true }
	} catch (error) {
		reportHandledError('load-publish-compare-tree-artifact-read', error)
		return { files: {}, resolved: false }
	}
}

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
	input: PublishMutationContext & {
		commit: string
		target?: 'head' | 'pinned'
	},
) {
	return changePackagePublishState({ ...input, action: 'approve-publish' })
}
async function changePackagePublishState(
	input: PublishMutationContext &
		(
			| { action: 'lock' | 'unlock' }
			| {
					action: 'approve-publish'
					commit: string
					target?: 'head' | 'pinned'
			  }
		),
): Promise<PackageMutationResult> {
	const action = input.action
	const packageId = input.packageId.trim()
	if (!packageId) {
		return packageMutationResult(
			{ ok: false, error: 'Package id is required.' },
			400,
		)
	}
	const resolved = await loadWritableAccountSavedPackage({
		env: input.env,
		user: input.user,
		packageId,
		permission: 'package:publish',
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
		const changed = await setSavedPackageLockedAt(input.env.APP_DB, {
			userId: ownerUserId,
			packageId,
			lockedAt: action === 'lock' ? new Date().toISOString() : null,
		})
		if (!changed) {
			return packageMutationResult(
				{ ok: false, error: 'Package not found.' },
				404,
			)
		}
		const protectedMainMigration =
			action === 'lock'
				? await runProtectedMainMigrationForPackage({
						env: input.env,
						packageId,
						dryRun: false,
					})
				: undefined
		return packageMutationResult({
			ok: true,
			packageId,
			...(protectedMainMigration
				? { protected_main_migration: protectedMainMigration }
				: {}),
		})
	}

	if (!savedPackage.isPrivate || savedPackage.isInternetVisible) {
		const guestError = await guestWebsiteWriteError({
			env: input.env,
			baseUrl: new URL(input.request.url).origin,
			email: input.user.email,
			personId: input.user.mcpUser.userId,
			capability: { name: 'packagePublishExternalPush' },
		})
		if (guestError)
			return packageMutationResult(
				{ ok: false, error: guestError.message },
				403,
			)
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
	if (locked) {
		const ownerBinding = await loadOrgBindingForOrg(
			input.env.APP_DB,
			input.user.mcpUser.userId,
			ownerUserId,
		)
		const ownerUsername = ownerBinding?.org.slug ?? input.user.username
		const mergeRequestsUrl = new URL(
			routes.communityPackageMergeRequests.href({
				username: ownerUsername,
				kodyId: savedPackage.kodyId,
			}),
			getAppBaseUrl({ env: input.env, requestUrl: input.request.url }),
		).toString()
		return packageMutationResult(
			{
				ok: false,
				error: `This package is protected. Open a merge request to publish changes: ${mergeRequestsUrl}`,
			},
			409,
		)
	}
	const source = await getEntitySourceById(
		input.env.APP_DB,
		savedPackage.sourceId,
	)
	if (!source || source.user_id !== ownerUserId) {
		return packageMutationResult(
			{ ok: false, error: 'Package source not found.' },
			404,
		)
	}
	const sessionId = `approve-publish-${savedPackage.id}`
	if (input.action === 'approve-publish' && input.target === 'head') {
		const head = await withDeadline(
			{
				label: 'artifacts.source_head',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => resolveArtifactSourceHead(input.env, source.repo_id),
		)
		if (head.commit !== commit) {
			return packageMutationResult(
				{
					ok: false,
					error:
						'Default-branch HEAD changed. Reload and review it before publishing.',
				},
				409,
			)
		}
	}
	let publishResult: Awaited<
		ReturnType<ReturnType<typeof repoSessionRpc>['publishFromExternalRef']>
	>
	try {
		publishResult = await withDeadline(
			{
				label: 'repo_session.publish_from_external_ref',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() =>
				repoSessionRpc(input.env, sessionId).publishFromExternalRef({
					sessionId,
					sourceId: source.id,
					userId: ownerUserId,
					newCommit: commit,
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
	} catch (error) {
		// Only the checkout classifier's message. A later NotFoundError
		// (ancestry walk, missing blob) must not be relabeled as this commit.
		const message = getErrorMessage(error)
		if (isUnknownRequestedCommitMessage(message)) {
			return packageMutationResult({ ok: false, error: message }, 400)
		}
		throw error
	}
	switch (publishResult.status) {
		case 'published':
		case 'already_published': {
			const ownerBinding = await loadOrgBindingForOrg(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				ownerUserId,
			)
			const ownerUsername = ownerBinding?.org.slug ?? input.user.username
			const listing = await resolveListingBehindPublishHint({
				db: input.env.APP_DB,
				ownerUserId,
				packageId,
				ownerUsername,
				kodyId: savedPackage.kodyId,
				promotedCommit: commit,
			})
			const secretMountCompat = await loadSecretMountCompatNotice({
				env: input.env,
				userId: ownerUserId,
				sourceId: source.id,
				nextCommit: commit,
				previousCommit: source.published_commit,
			})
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
		case 'protected':
			return packageMutationResult(
				{ ok: false, error: publishResult.message },
				409,
			)
		case 'approval_required':
			return packageMutationResult(
				{ ok: false, error: publishResult.message },
				409,
			)
		default: {
			const exhaustive: never = publishResult
			throw new Error(`Unknown approve-publish status: ${String(exhaustive)}`)
		}
	}
}

const publishChecksFailedLead =
	'Publish checks failed for this commit. Fix the package, push a new commit, and approve that one.'

/** Lead line plus each failed check message, as publish reports them. */
function formatPublishChecksFailedMessage(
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
export async function checkAccountPackagePublishCommit(input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
	commit: string
}): Promise<{ data: AccountPackagePublishCheckPayload; status: number }> {
	const packageId = input.packageId.trim()
	const resolved = packageId
		? await loadWritableAccountSavedPackage({
				env: input.env,
				user: input.user,
				packageId,
				permission: 'package:publish',
			})
		: null
	if (!resolved?.ok) {
		return { data: { ok: false, error: 'Package not found.' }, status: 404 }
	}
	if (isSavedPackageLocked(resolved.package.savedPackage.lockedAt)) {
		const { savedPackage, ownerUserId } = resolved.package
		const ownerBinding = await loadOrgBindingForOrg(
			input.env.APP_DB,
			input.user.mcpUser.userId,
			ownerUserId,
		)
		const mergeRequestsUrl = new URL(
			routes.communityPackageMergeRequests.href({
				username: ownerBinding?.org.slug ?? input.user.username,
				kodyId: savedPackage.kodyId,
			}),
			getAppBaseUrl({ env: input.env, requestUrl: input.request.url }),
		).toString()
		return {
			data: {
				ok: false,
				error: `This package is protected. Push changes to a branch and open a merge request: ${mergeRequestsUrl}`,
			},
			status: 409,
		}
	}
	const commit = input.commit.trim().toLowerCase()
	if (!isGitCommitSha(commit)) {
		return {
			data: { ok: false, error: fullGitCommitShaRequiredMessage },
			status: 400,
		}
	}
	const { savedPackage, ownerUserId } = resolved.package
	const source = await getEntitySourceById(
		input.env.APP_DB,
		savedPackage.sourceId,
	)
	if (!source || source.user_id !== ownerUserId) {
		return {
			data: { ok: false, error: 'Package source not found.' },
			status: 404,
		}
	}
	const sessionId = `approve-publish-check-${savedPackage.id}`
	try {
		const result = await withDeadline(
			{
				label: 'repo_session.check_external_ref',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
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
				ok: true,
				commit: result.commit,
				checksOk: result.ok,
				failedChecks: result.results
					.filter((check) => !check.ok)
					.map((check) => ({ kind: check.kind, message: check.message })),
			},
			status: 200,
		}
	} catch (error) {
		const message = getErrorMessage(error)
		if (isUnknownRequestedCommitMessage(message)) {
			return { data: { ok: false, error: message }, status: 400 }
		}
		throw error
	}
}
