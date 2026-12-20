/**
 * Package merge request operations for the website and MCP. Start with the
 * public open, list, review, and merge functions; the migration and history
 * helpers serve platform-managed changes.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { waitUntil } from 'cloudflare:workers'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { writeD1OnViewIfChanged } from '#worker/d1-replica-reads.ts'
import { buildMcpUserContextFromGrantProps } from '#worker/mcp-auth-user-context.ts'
import {
	AuthorizationError,
	authorize,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import {
	getSavedPackageById,
	getSavedPackageByIdInAnyOrg,
} from '#worker/package-registry/repo.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	getCommunityForkByForkedPackageId,
	getCommunityListingById,
} from '#worker/community/repo.ts'
import { absorbCommunityForkUpstream } from '#worker/community/service.ts'
import { checkSourceRepoCommitAncestry } from '#worker/repo/commit-ancestry.ts'
import { isSavedPackageLocked } from '#worker/package-registry/package-publish-lock.ts'
import {
	listArtifactServerRefs,
	resolveArtifactDefaultBranchHead,
	resolveArtifactSourceRepo,
} from '#worker/repo/artifacts.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import {
	getPackageMergeRequest,
	getPackageMergeRequestForBranch,
	getPackageMergeRequestForOwner,
	insertPackageMergeRequest,
	insertMergedPackageMergeRequestHistory,
	listPackageMergeRequests,
	refreshPackageMergeRequestHead,
	resolvePackageMergeRequest,
	updatePackageMergeRequestDraft,
	KODY_PACKAGE_MIGRATION_ACTOR_ID,
	type PackageMergeRequest,
	type PackageMergeRequestStatus,
} from '#worker/package-capabilities/merge-requests-repo.ts'
import { deletePackageSourceBranch } from '#worker/repo/package-merge-engine.ts'
import { updatePackageCodemodRunItem } from '#worker/package-codemods/ledger.ts'
import { decidePackagePushRef } from '#worker/repo/package-push-ref-policy.ts'
import type { PackageMergeRequestResult } from '#worker/repo/package-merge-result.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { packageHrefFromScope } from '#universal/community-links.ts'
import {
	findProtectedMainOwnerPersonId,
	migrateProtectedMainPackage,
} from '#worker/repo/protected-main-migration.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	loadOrgOwnerRecipientEmails,
	loadOrgSlug,
	loadOrgUsernameFallback,
} from '#worker/orgs/owner-emails.ts'

class PackageMergeRequestError extends McpCallerError {
	readonly code:
		| 'not_found'
		| 'permission_denied'
		| 'invalid_branch'
		| 'already_open'
		| 'not_open'
		| 'invalid_reason'

	constructor(
		message: string,
		code:
			| 'not_found'
			| 'permission_denied'
			| 'invalid_branch'
			| 'already_open'
			| 'not_open'
			| 'invalid_reason',
	) {
		super(message)
		this.code = code
	}
}

/**
 * A read that should render as a missing page. A package the viewer cannot
 * read says "Package not found." too, so the page does not reveal it exists.
 */
export function isPackageMergeRequestNotFound(error: unknown) {
	return (
		error instanceof PackageMergeRequestError &&
		(error.code === 'not_found' || error.code === 'permission_denied')
	)
}

export async function runProtectedMainMigrationForPackage(input: {
	env: Env
	packageId: string
	dryRun?: boolean
}) {
	try {
		return await migrateProtectedMainPackage({
			env: input.env,
			packageId: input.packageId,
			dryRun: input.dryRun === true,
			openMergeRequest: async (requestInput) => {
				const savedPackage = await getSavedPackageById(input.env.APP_DB, {
					userId: requestInput.ownerUserId as OwnerId,
					packageId: requestInput.packageId,
				})
				if (!savedPackage) {
					throw new PackageMergeRequestError('Package not found.', 'not_found')
				}
				const ownerPersonId = await findProtectedMainOwnerPersonId(
					input.env.APP_DB,
					requestInput.ownerUserId,
				)
				let request: PackageMergeRequest
				const existing = await getPackageMergeRequestForBranch(
					input.env.APP_DB,
					{
						packageId: requestInput.packageId,
						ownerUserId: requestInput.ownerUserId,
						branch: requestInput.branch,
					},
				)
				if (existing) {
					await refreshPackageMergeRequestHead(input.env.APP_DB, {
						id: existing.id,
						packageId: existing.packageId,
						ownerUserId: existing.ownerUserId,
						headCommit: requestInput.headCommit,
						baseCommit: requestInput.baseCommit,
					})
					await updatePackageMergeRequestDraft(input.env.APP_DB, {
						id: existing.id,
						packageId: existing.packageId,
						ownerUserId: existing.ownerUserId,
						title: requestInput.title,
						description: requestInput.description,
					})
					request =
						(await getPackageMergeRequest(input.env.APP_DB, {
							id: existing.id,
							packageId: existing.packageId,
							ownerUserId: existing.ownerUserId,
						})) ?? existing
				} else {
					try {
						request = await openPackageMergeRequest({
							env: input.env,
							ownerUserId: requestInput.ownerUserId,
							packageId: requestInput.packageId,
							actorUserId: requestInput.actorUserId,
							branch: requestInput.branch,
							title: requestInput.title,
							description: requestInput.description,
							baseCommit: requestInput.baseCommit,
						})
					} catch (error) {
						if (
							!(error instanceof PackageMergeRequestError) ||
							error.code !== 'permission_denied' ||
							!ownerPersonId ||
							ownerPersonId === requestInput.actorUserId
						) {
							throw error
						}
						request = await openPackageMergeRequest({
							env: input.env,
							ownerUserId: requestInput.ownerUserId,
							packageId: requestInput.packageId,
							actorUserId: ownerPersonId,
							branch: requestInput.branch,
							title: requestInput.title,
							description: requestInput.description,
							baseCommit: requestInput.baseCommit,
						})
					}
				}
				const fallbackUsername =
					(await loadOrgUsernameFallback(
						input.env.APP_DB,
						requestInput.ownerUserId,
					)) ??
					(await loadOrgSlug(input.env.APP_DB, requestInput.ownerUserId)) ??
					'packages'
				return {
					id: request.id,
					url: await packageMergeRequestUrl({
						env: input.env,
						savedPackage,
						ownerUserId: requestInput.ownerUserId,
						fallbackUsername,
						requestId: request.id,
					}),
				}
			},
		})
	} catch (error) {
		const savedPackage = await getSavedPackageByIdInAnyOrg(
			input.env.APP_DB,
			input.packageId,
		)
		return {
			packageId: input.packageId,
			ownerUserId: savedPackage?.userId ?? '',
			sourceId: savedPackage?.sourceId ?? '',
			outcome: 'failed' as const,
			error: getErrorMessage(error),
		}
	}
}

function escapeHtml(value: string) {
	return value.replace(/[&<>"']/gu, (character) => {
		switch (character) {
			case '&':
				return '&amp;'
			case '<':
				return '&lt;'
			case '>':
				return '&gt;'
			case '"':
				return '&quot;'
			case "'":
				return '&#39;'
			default:
				return character
		}
	})
}

function reportMergeRequestOwnerEmailFailure(
	requestId: string,
	error: unknown,
) {
	console.warn('package-merge-request-owner-email-failed', {
		requestId,
		error,
	})
	try {
		Sentry.captureException(error, {
			tags: { scope: 'package-merge-request.owner-email' },
			extra: { requestId },
		})
	} catch (captureError) {
		console.warn('package-merge-request-owner-email-sentry-failed', {
			requestId,
			error: captureError,
		})
	}
}

async function emitMergeRequestEvent(input: {
	env: Env
	request: PackageMergeRequest
	savedPackage: SavedPackageRecord
	event: 'opened' | 'merged' | 'rejected' | 'closed'
	actorUserId: string | null
}) {
	const queue = (input.env as Partial<Env>).PACKAGE_EVENTS_DISPATCH_QUEUE
	if (!queue) return
	try {
		await withDeadline(
			{
				label: 'queue.package_merge_request_event',
				timeoutMs: outboundTimeoutMs.queue,
			},
			() =>
				queue.send({
					userId: input.request.ownerUserId as OwnerId,
					topic: `package.merge_request.${input.event}`,
					idempotencyKey: `package-merge-request:${input.request.id}:${input.event}`,
					payload: {
						request_id: input.request.id,
						package_id: input.request.packageId,
						branch: input.request.branch,
						title: input.request.title,
						status: input.request.status,
						actor_user_id: input.actorUserId,
						merged_commit: input.request.mergedCommit,
					},
					source: {
						packageId: input.savedPackage.id,
						kodyId: input.savedPackage.kodyId,
					},
					invokeDepth: 0,
					lineage: { actor: null },
				}),
		)
	} catch (error) {
		console.warn('package-merge-request-event-send-failed', {
			requestId: input.request.id,
			event: input.event,
			error,
		})
	}
}

async function notifyOwnersOfMergeRequest(input: {
	env: Env
	request: PackageMergeRequest
	savedPackage: SavedPackageRecord
	opener: string
	url: string
}) {
	try {
		const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
		if (!emailConfig) return
		const recipients = await loadOrgOwnerRecipientEmails(
			input.env.APP_DB,
			input.request.ownerUserId,
		)
		const text = [
			input.request.title,
			`Package: ${input.savedPackage.name}`,
			`Opened by: ${input.opener}`,
			`Review: ${input.url}`,
		].join('\n\n')
		for (const recipient of recipients) {
			try {
				const sent = await sendGatedTransactionalEmail({
					db: input.env.APP_DB,
					config: {
						accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
						apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
						apiToken: input.env.CLOUDFLARE_API_TOKEN,
					},
					category: 'essential',
					kind: 'package_owner_notice',
					message: {
						to: recipient.email,
						from: emailConfig.fromEmail,
						subject: `Merge request opened for ${input.savedPackage.name}`,
						text,
						html: escapeHtml(text),
					},
				})
				if (!sent.ok) {
					reportMergeRequestOwnerEmailFailure(
						input.request.id,
						new Error(sent.error ?? 'Transactional email skipped.'),
					)
				}
			} catch (error) {
				reportMergeRequestOwnerEmailFailure(input.request.id, error)
			}
		}
	} catch (error) {
		reportMergeRequestOwnerEmailFailure(input.request.id, error)
	}
}

function scheduleOwnersOfMergeRequest(input: {
	env: Env
	request: PackageMergeRequest
	savedPackage: SavedPackageRecord
	opener: string
	url: string
}) {
	const pending = Promise.resolve()
		.then(() => notifyOwnersOfMergeRequest(input))
		.catch((error: unknown) => {
			reportMergeRequestOwnerEmailFailure(input.request.id, error)
		})
	try {
		waitUntil(pending)
	} catch (error) {
		reportMergeRequestOwnerEmailFailure(input.request.id, error)
	}
}

function packageMergeRequestOpenerLabel(user: {
	displayName?: string | null
	username?: string | null
}) {
	const displayName = user.displayName?.trim() ?? ''
	const username = user.username?.trim()
	if (displayName && username) return `${displayName} (@${username})`
	if (displayName) return displayName
	if (username) return `@${username}`
	return 'A package collaborator'
}

async function packageMergeRequestUrl(input: {
	env: Env
	savedPackage: SavedPackageRecord
	ownerUserId: string
	fallbackUsername: string
	requestId: string
}) {
	const username =
		(await loadOrgSlug(input.env.APP_DB, input.ownerUserId)) ??
		input.fallbackUsername
	const url = new URL(
		packageHrefFromScope({
			ownerUsername: username,
			kodyId: input.savedPackage.kodyId,
		}),
		getAppBaseUrl({ env: input.env }),
	)
	url.searchParams.set('merge_request', input.requestId)
	return url.toString()
}

async function loadPackageAccess(input: {
	env: Env
	ownerUserId: string
	packageId: string
	actorUserId: string
	permission: 'package:read' | 'package:write' | 'package:publish'
}) {
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId as OwnerId,
		packageId: input.packageId,
	})
	if (!savedPackage) {
		throw new PackageMergeRequestError('Package not found.', 'not_found')
	}
	const viewer = await buildMcpUserContextFromGrantProps(input.env, {
		userId: input.actorUserId,
	})
	if (!viewer) {
		throw new PackageMergeRequestError('Package not found.', 'not_found')
	}
	const orgBinding = await loadOrgBindingForOrg(
		input.env.APP_DB,
		viewer.user.userId,
		input.ownerUserId,
	)
	if (!orgBinding) {
		throw new PackageMergeRequestError('Package not found.', 'not_found')
	}
	const request = deriveRequestContext({
		user: viewer.user,
		source: { kind: 'session' },
		orgBinding,
	})
	try {
		await authorize(
			{ env: input.env, request },
			input.permission,
			packageResource(savedPackage),
		)
	} catch (error) {
		if (!(error instanceof AuthorizationError)) throw error
		throw new PackageMergeRequestError(
			'Package not found.',
			'permission_denied',
		)
	}
	return { savedPackage, viewer, orgBinding, request }
}

async function sourceGitForSourceId(input: { env: Env; sourceId: string }) {
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source) {
		throw new PackageMergeRequestError('Package source not found.', 'not_found')
	}
	const repo = await withDeadline(
		{
			label: 'artifacts.source_repo',
			timeoutMs: outboundTimeoutMs.artifacts,
		},
		() => resolveArtifactSourceRepo(input.env, source.repo_id),
	)
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.info(),
	)
	if (!info?.remote) {
		throw new PackageMergeRequestError(
			'Package Git remote is unavailable.',
			'not_found',
		)
	}
	const token = await withDeadline(
		{ label: 'artifacts.create_token', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.createToken('read', 300),
	)
	const head = await resolveArtifactDefaultBranchHead({
		repo,
		token: token.plaintext,
		info,
	})
	if (!head) {
		throw new PackageMergeRequestError(
			'Package default branch is missing.',
			'not_found',
		)
	}
	return { source, repo, info, token: token.plaintext, head }
}

async function sourceGit(input: { env: Env; package: SavedPackageRecord }) {
	return sourceGitForSourceId({
		env: input.env,
		sourceId: input.package.sourceId,
	})
}

async function liveRequest(input: {
	env: Env
	request: PackageMergeRequest
	packageGit?: {
		savedPackage: SavedPackageRecord
		git: Awaited<ReturnType<typeof sourceGit>>
	}
}): Promise<PackageMergeRequest> {
	if (input.request.status !== 'open') return input.request
	const savedPackage =
		input.packageGit?.savedPackage ??
		(await getSavedPackageById(input.env.APP_DB, {
			userId: input.request.ownerUserId as OwnerId,
			packageId: input.request.packageId,
		}))
	if (!savedPackage) {
		throw new PackageMergeRequestError('Package not found.', 'not_found')
	}
	const git =
		input.packageGit?.git ??
		(await sourceGit({
			env: input.env,
			package: savedPackage,
		}))
	const refs = await listArtifactServerRefs({
		remote: git.info.remote,
		token: git.token,
		prefix: 'refs/heads/',
	})
	return liveRequestWithRefs({
		env: input.env,
		request: input.request,
		savedPackage,
		defaultBranchCommit: git.head.commit,
		refs,
	})
}

async function liveRequestWithRefs(input: {
	env: Env
	request: PackageMergeRequest
	savedPackage: SavedPackageRecord
	defaultBranchCommit: string
	refs: Awaited<ReturnType<typeof listArtifactServerRefs>>
}): Promise<PackageMergeRequest> {
	if (input.request.status !== 'open') return input.request
	const branchRef = `refs/heads/${input.request.branch}`
	const branch = input.refs.find((ref) => ref.ref === branchRef)
	if (!branch?.oid) {
		const mergeRef = `refs/heads/kody/merge/${input.request.id}`
		const merge = input.refs.find((ref) => ref.ref === mergeRef)
		if (
			merge?.oid === input.defaultBranchCommit ||
			input.request.headCommit === input.defaultBranchCommit
		) {
			return input.request
		}
		await resolvePackageMergeRequest(input.env.APP_DB, {
			id: input.request.id,
			packageId: input.request.packageId,
			ownerUserId: input.request.ownerUserId,
			status: 'closed',
			resolvedByUserId: null,
			rejectReason: 'branch deleted',
		})
		const closed =
			(await getPackageMergeRequest(input.env.APP_DB, {
				id: input.request.id,
				packageId: input.request.packageId,
				ownerUserId: input.request.ownerUserId,
			})) ?? input.request
		await emitMergeRequestEvent({
			env: input.env,
			request: closed,
			savedPackage: input.savedPackage,
			event: 'closed',
			actorUserId: null,
		})
		return closed
	}
	const key = {
		id: input.request.id,
		packageId: input.request.packageId,
		ownerUserId: input.request.ownerUserId,
	}
	const current =
		(await getPackageMergeRequest(input.env.APP_DB, key)) ?? input.request
	if (current.status !== 'open') return current
	const refreshed = await writeD1OnViewIfChanged(
		current.headCommit,
		branch.oid,
		async (headCommit) => {
			await refreshPackageMergeRequestHead(input.env.APP_DB, {
				...key,
				headCommit,
			})
			return getPackageMergeRequest(input.env.APP_DB, key)
		},
	)
	return refreshed ?? current
}

async function updateKodyMigrationLedger(input: {
	env: Env
	request: PackageMergeRequest
	status: 'applied' | 'declined' | 'reverted'
	afterCommit?: string | null
}) {
	if (
		input.request.requestedByUserId !== KODY_PACKAGE_MIGRATION_ACTOR_ID ||
		input.request.codemodId == null
	) {
		return
	}
	const item = await input.env.APP_DB.prepare(
		`SELECT items.id, runs.revert_of_run_id
		FROM package_codemod_run_items AS items
		JOIN package_codemod_runs AS runs ON runs.id = items.run_id
		WHERE items.package_id = ?
			AND items.proposed_commit = ?
			AND runs.codemod_id = ?
		ORDER BY items.created_at DESC
		LIMIT 1`,
	)
		.bind(
			input.request.packageId,
			input.request.headCommit,
			input.request.codemodId,
		)
		.first<{ id: string; revert_of_run_id: string | null }>()
	if (!item) return
	await updatePackageCodemodRunItem(input.env.APP_DB, {
		id: item.id,
		status: input.status,
		...(input.afterCommit !== undefined
			? { afterCommit: input.afterCommit }
			: {}),
	})
	if (input.status === 'reverted' && item.revert_of_run_id) {
		const original = await input.env.APP_DB.prepare(
			`SELECT id
			FROM package_codemod_run_items
			WHERE run_id = ? AND package_id = ?
			ORDER BY created_at DESC
			LIMIT 1`,
		)
			.bind(item.revert_of_run_id, input.request.packageId)
			.first<{ id: string }>()
		if (original) {
			await updatePackageCodemodRunItem(input.env.APP_DB, {
				id: original.id,
				status: 'reverted',
				...(input.afterCommit !== undefined
					? { afterCommit: input.afterCommit }
					: {}),
			})
		}
	}
}

export async function openKodyPackageMergeRequest(input: {
	env: Env
	ownerUserId: string
	packageId: string
	branch: string
	codemodId: string
	title: string
	description: string
}) {
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId as OwnerId,
		packageId: input.packageId,
	})
	if (!savedPackage) {
		throw new PackageMergeRequestError('Package not found.', 'not_found')
	}
	const branch = input.branch.replace(/^refs\/heads\//u, '')
	if (
		!branch.startsWith('kody/codemod-') &&
		!branch.startsWith('kody/revert-')
	) {
		throw new PackageMergeRequestError(
			'Kody migration branches must use a Kody-owned migration branch.',
			'invalid_branch',
		)
	}
	const git = await sourceGit({ env: input.env, package: savedPackage })
	const refs = await listArtifactServerRefs({
		remote: git.info.remote,
		token: git.token,
		prefix: `refs/heads/${branch}`,
	})
	const branchHead = refs.find((ref) => ref.ref === `refs/heads/${branch}`)?.oid
	if (!branchHead) {
		throw new PackageMergeRequestError('Branch not found.', 'invalid_branch')
	}
	const existing = await getPackageMergeRequestForBranch(input.env.APP_DB, {
		packageId: input.packageId,
		ownerUserId: savedPackage.userId,
		branch,
	})
	if (existing?.status === 'open') {
		await refreshPackageMergeRequestHead(input.env.APP_DB, {
			id: existing.id,
			packageId: existing.packageId,
			ownerUserId: existing.ownerUserId,
			headCommit: branchHead,
			baseCommit: git.head.commit,
		})
		await updatePackageMergeRequestDraft(input.env.APP_DB, {
			id: existing.id,
			packageId: existing.packageId,
			ownerUserId: existing.ownerUserId,
			title: input.title.trim(),
			description: input.description.trim(),
		})
		return (
			(await getPackageMergeRequest(input.env.APP_DB, {
				id: existing.id,
				packageId: existing.packageId,
				ownerUserId: existing.ownerUserId,
			})) ?? existing
		)
	}
	const request = await insertPackageMergeRequest(input.env.APP_DB, {
		packageId: input.packageId,
		ownerUserId: savedPackage.userId,
		branch,
		baseCommit: git.head.commit,
		headCommit: branchHead,
		title: input.title.trim(),
		description: input.description.trim(),
		requestedByUserId: KODY_PACKAGE_MIGRATION_ACTOR_ID,
		codemodId: input.codemodId,
	})
	if (!request) {
		throw new PackageMergeRequestError(
			'A merge request is already open for this branch.',
			'already_open',
		)
	}
	await emitMergeRequestEvent({
		env: input.env,
		request,
		savedPackage,
		event: 'opened',
		actorUserId: KODY_PACKAGE_MIGRATION_ACTOR_ID,
	})
	return request
}

export async function recordKodyPackageMergeRequestHistory(input: {
	env: Env
	ownerUserId: string
	packageId: string
	branch: string
	codemodId: string
	baseCommit: string
	headCommit: string
	mergedCommit: string
	title: string
	description: string
}) {
	return insertMergedPackageMergeRequestHistory(input.env.APP_DB, {
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
		branch: input.branch,
		codemodId: input.codemodId,
		baseCommit: input.baseCommit,
		headCommit: input.headCommit,
		mergedCommit: input.mergedCommit,
		title: input.title,
		description: input.description,
		requestedByUserId: KODY_PACKAGE_MIGRATION_ACTOR_ID,
	})
}

export async function closeKodyPackageMergeRequest(input: {
	env: Env
	ownerUserId: string
	packageId: string
	branch: string
	codemodId: string
	updateLedger?: boolean
}) {
	const request = await getPackageMergeRequestForBranch(input.env.APP_DB, {
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
		branch: input.branch,
	})
	if (
		!request ||
		request.requestedByUserId !== KODY_PACKAGE_MIGRATION_ACTOR_ID ||
		request.codemodId !== input.codemodId
	) {
		return null
	}
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId as OwnerId,
		packageId: input.packageId,
	})
	if (!savedPackage) return null
	await resolvePackageMergeRequest(input.env.APP_DB, {
		id: request.id,
		packageId: request.packageId,
		ownerUserId: request.ownerUserId,
		status: 'closed',
		resolvedByUserId: null,
		rejectReason: 'Kody migration reverted.',
	})
	const closed = await getPackageMergeRequest(input.env.APP_DB, {
		id: request.id,
		packageId: request.packageId,
		ownerUserId: request.ownerUserId,
	})
	if (!closed) return null
	if (input.updateLedger !== false) {
		await updateKodyMigrationLedger({
			env: input.env,
			request,
			status: 'reverted',
			afterCommit: request.baseCommit,
		})
	}
	await emitMergeRequestEvent({
		env: input.env,
		request: closed,
		savedPackage,
		event: 'closed',
		actorUserId: KODY_PACKAGE_MIGRATION_ACTOR_ID,
	})
	try {
		await deletePackageSourceBranch({
			env: input.env,
			sourceId: savedPackage.sourceId,
			ownerUserId: savedPackage.userId,
			branch: request.branch,
		})
	} catch (error) {
		Sentry.captureException(error, {
			tags: { operation: 'close-kody-package-merge-request' },
			extra: { packageId: input.packageId, requestId: request.id },
		})
	}
	return closed
}

export async function openPackageMergeRequest(input: {
	env: Env
	ownerUserId: string
	packageId: string
	actorUserId: string
	branch: string
	title: string
	description?: string
	codemodId?: string | null
	baseCommit?: string | null
	absorbedUpstreamCommit?: string
}) {
	const access = await loadPackageAccess({
		...input,
		permission: 'package:write',
	})
	const branch = input.branch.replace(/^refs\/heads\//u, '')
	const git = await sourceGit({ env: input.env, package: access.savedPackage })
	const refusal = decidePackagePushRef({
		ref: `refs/heads/${branch}`,
		defaultBranch: git.head.defaultBranch,
		mainProtected: false,
	})
	if (branch === git.head.defaultBranch || refusal) {
		throw new PackageMergeRequestError(
			refusal?.reason ?? 'The default branch cannot have a merge request.',
			'invalid_branch',
		)
	}
	const refs = await listArtifactServerRefs({
		remote: git.info.remote,
		token: git.token,
		prefix: `refs/heads/${branch}`,
	})
	const branchHead = refs.find((ref) => ref.ref === `refs/heads/${branch}`)?.oid
	if (!branchHead) {
		throw new PackageMergeRequestError('Branch not found.', 'invalid_branch')
	}
	const request = await insertPackageMergeRequest(input.env.APP_DB, {
		packageId: input.packageId,
		ownerUserId: access.savedPackage.userId,
		branch,
		baseCommit: input.baseCommit ?? git.head.commit,
		headCommit: branchHead,
		...(input.absorbedUpstreamCommit && {
			absorbedUpstreamCommit: input.absorbedUpstreamCommit,
		}),
		title: input.title.trim(),
		description: input.description?.trim() ?? '',
		requestedByUserId: input.actorUserId,
		codemodId: input.codemodId,
	})
	if (!request) {
		throw new PackageMergeRequestError(
			'A merge request is already open for this branch.',
			'already_open',
		)
	}
	await emitMergeRequestEvent({
		env: input.env,
		request,
		savedPackage: access.savedPackage,
		event: 'opened',
		actorUserId: input.actorUserId,
	})
	if (
		!(await packageOwner({
			env: input.env,
			ownerUserId: access.savedPackage.userId,
			actorUserId: input.actorUserId,
		}))
	) {
		const url = await packageMergeRequestUrl({
			env: input.env,
			savedPackage: access.savedPackage,
			ownerUserId: access.savedPackage.userId,
			fallbackUsername:
				access.viewer.user.username ??
				access.savedPackage.name.split('/')[0]?.replace(/^@/u, '') ??
				'',
			requestId: request.id,
		})
		scheduleOwnersOfMergeRequest({
			env: input.env,
			request,
			savedPackage: access.savedPackage,
			opener: packageMergeRequestOpenerLabel(access.viewer.user),
			url,
		})
	}
	return request
}

type PackageMergeRequestListInput = {
	env: Env
	ownerUserId: string
	packageId: string
	actorUserId: string
	status?: PackageMergeRequestStatus
}

export async function listPackageMergeRequestsForPackage(
	input: PackageMergeRequestListInput,
) {
	return (await listPackageMergeRequestsForReview(input, false)).requests
}

export async function listPackageMergeRequestsForReview(
	input: PackageMergeRequestListInput,
	includeBranches: boolean,
) {
	const { savedPackage } = await loadPackageAccess({
		...input,
		permission: 'package:read',
	})
	const requests = await listPackageMergeRequests(input.env.APP_DB, {
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
		status: input.status,
	})
	const hasOpenRequests = requests.some((request) => request.status === 'open')
	const snapshot =
		hasOpenRequests || includeBranches
			? await loadPackageBranches(input.env, savedPackage).catch((error) => {
					if (hasOpenRequests) throw error
					reportHandledError('load-package-merge-request-branches', error)
					return null
				})
			: null
	return {
		currentBaseCommit: snapshot?.defaultBranchCommit ?? null,
		branches: snapshot && includeBranches ? packageBranches(snapshot) : [],
		requests: await Promise.all(
			requests.map(async (request) => {
				const live = snapshot
					? await liveRequestWithRefs({
							...snapshot,
							env: input.env,
							request,
							savedPackage,
						})
					: request
				return {
					...live,
					kody_migration: await kodyMigrationLabel(input.env, live),
				}
			}),
		),
	}
}

export async function getPackageMergeRequestForPackage(input: {
	env: Env
	ownerUserId: string
	packageId: string
	actorUserId: string
	requestId: string
}) {
	const access = await loadPackageAccess({
		...input,
		permission: 'package:read',
	})
	const request = await getPackageMergeRequest(input.env.APP_DB, {
		id: input.requestId,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
	})
	if (!request) {
		throw new PackageMergeRequestError('Merge request not found.', 'not_found')
	}
	const git = await sourceGit({ env: input.env, package: access.savedPackage })
	const live = await liveRequest({
		env: input.env,
		request,
		packageGit: { savedPackage: access.savedPackage, git },
	})
	return {
		...live,
		current_base_commit: git.head.commit,
		kody_migration: await kodyMigrationLabel(input.env, live),
		canEditDescription:
			request.requestedByUserId === input.actorUserId ||
			(await packageOwner({
				env: input.env,
				ownerUserId: input.ownerUserId,
				actorUserId: input.actorUserId,
			})),
	}
}

async function kodyMigrationLabel(
	env: Env,
	request: PackageMergeRequest,
): Promise<{ codemod_id: string } | null> {
	if (
		request.requestedByUserId !== KODY_PACKAGE_MIGRATION_ACTOR_ID ||
		request.codemodId == null
	) {
		return null
	}
	const match = await env.APP_DB.prepare(
		`SELECT 1 AS found
		FROM package_codemod_run_items AS items
		JOIN package_codemod_runs AS runs ON runs.id = items.run_id
		WHERE items.package_id = ?
			AND items.proposed_commit = ?
			AND runs.codemod_id = ?
		LIMIT 1`,
	)
		.bind(request.packageId, request.headCommit, request.codemodId)
		.first<{ found: number }>()
	return match ? { codemod_id: request.codemodId } : null
}

async function packageOwner(input: {
	env: Env
	ownerUserId: string
	actorUserId: string
}) {
	if (input.ownerUserId === input.actorUserId) return true
	return Boolean(
		await input.env.APP_DB.prepare(
			`SELECT 1 FROM org_memberships
			WHERE org_id = ? AND user_id = ? AND role = 'owner'
				AND deleted_at IS NULL LIMIT 1`,
		)
			.bind(input.ownerUserId, input.actorUserId)
			.first(),
	)
}

export async function updatePackageMergeRequest(input: {
	env: Env
	ownerUserId: string
	packageId: string
	actorUserId: string
	requestId: string
	title: string
	description: string
}) {
	const { savedPackage } = await loadPackageAccess({
		...input,
		permission: 'package:write',
	})
	const request = await getPackageMergeRequest(input.env.APP_DB, {
		id: input.requestId,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
	})
	if (!request) {
		throw new PackageMergeRequestError('Merge request not found.', 'not_found')
	}
	if (request.status !== 'open') {
		throw new PackageMergeRequestError('Merge request is not open.', 'not_open')
	}
	if (
		request.requestedByUserId !== input.actorUserId &&
		!(await packageOwner({
			env: input.env,
			ownerUserId: savedPackage.userId,
			actorUserId: input.actorUserId,
		}))
	) {
		throw new PackageMergeRequestError(
			'Package not found.',
			'permission_denied',
		)
	}
	await updatePackageMergeRequestDraft(input.env.APP_DB, {
		id: request.id,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
		title: input.title.trim(),
		description: input.description.trim(),
	})
	return await getPackageMergeRequest(input.env.APP_DB, {
		id: input.requestId,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
	})
}

function normalizedReason(reason: string | undefined) {
	const value = reason?.trim() ?? ''
	if (value.length > 200) {
		throw new PackageMergeRequestError(
			'Merge request reason must be 200 characters or fewer.',
			'invalid_reason',
		)
	}
	return value || null
}

export async function rejectPackageMergeRequest(input: {
	env: Env
	ownerUserId: string
	packageId: string
	actorUserId: string
	requestId: string
	reason?: string
}) {
	const request = await getPackageMergeRequest(input.env.APP_DB, {
		id: input.requestId,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
	})
	if (!request || request.status !== 'open') {
		throw new PackageMergeRequestError('Merge request is not open.', 'not_open')
	}
	let savedPackage: SavedPackageRecord
	try {
		savedPackage = (
			await loadPackageAccess({
				...input,
				permission: 'package:publish',
			})
		).savedPackage
	} catch (error) {
		if (
			request.requestedByUserId === input.actorUserId &&
			error instanceof PackageMergeRequestError &&
			error.code === 'permission_denied'
		) {
			return await closePackageMergeRequest(input)
		}
		throw error
	}
	const reason = normalizedReason(input.reason)
	const git = await sourceGit({
		env: input.env,
		package: savedPackage,
	})
	await withDeadline(
		{
			label: 'repo_session.delete_merge_request_branch',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionRpc(input.env, git.source.id).deleteMergeRequestBranch({
				sourceId: git.source.id,
				ownerUserId: input.ownerUserId,
				branch: request.branch,
			}),
	)
	await resolvePackageMergeRequest(input.env.APP_DB, {
		id: request.id,
		packageId: request.packageId,
		ownerUserId: request.ownerUserId,
		status: 'rejected',
		resolvedByUserId: input.actorUserId,
		rejectReason: reason,
	})
	const rejected = await getPackageMergeRequest(input.env.APP_DB, {
		id: request.id,
		packageId: request.packageId,
		ownerUserId: request.ownerUserId,
	})
	if (rejected) {
		await updateKodyMigrationLedger({
			env: input.env,
			request,
			status: 'declined',
		})
		await emitMergeRequestEvent({
			env: input.env,
			request: rejected,
			savedPackage,
			event: 'rejected',
			actorUserId: input.actorUserId,
		})
	}
	return rejected
}

export async function closePackageMergeRequest(input: {
	env: Env
	ownerUserId: string
	packageId: string
	actorUserId: string
	requestId: string
	reason?: string
}) {
	const request = await getPackageMergeRequest(input.env.APP_DB, {
		id: input.requestId,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
	})
	if (!request || request.status !== 'open') {
		throw new PackageMergeRequestError('Merge request is not open.', 'not_open')
	}
	if (
		request.requestedByUserId !== input.actorUserId &&
		!(await packageOwner({
			env: input.env,
			ownerUserId: request.ownerUserId,
			actorUserId: input.actorUserId,
		}))
	) {
		throw new PackageMergeRequestError(
			'Package not found.',
			'permission_denied',
		)
	}
	const reason = normalizedReason(input.reason)
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId as OwnerId,
		packageId: input.packageId,
	})
	if (!savedPackage) {
		throw new PackageMergeRequestError('Package not found.', 'not_found')
	}
	const git = await sourceGit({
		env: input.env,
		package: savedPackage,
	})
	await withDeadline(
		{
			label: 'repo_session.delete_merge_request_branch',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionRpc(input.env, git.source.id).deleteMergeRequestBranch({
				sourceId: git.source.id,
				ownerUserId: input.ownerUserId,
				branch: request.branch,
			}),
	)
	await resolvePackageMergeRequest(input.env.APP_DB, {
		id: request.id,
		packageId: request.packageId,
		ownerUserId: request.ownerUserId,
		status: 'closed',
		resolvedByUserId: input.actorUserId,
		rejectReason: reason,
	})
	const closed = await getPackageMergeRequest(input.env.APP_DB, {
		id: request.id,
		packageId: request.packageId,
		ownerUserId: request.ownerUserId,
	})
	if (closed) {
		await updateKodyMigrationLedger({
			env: input.env,
			request,
			status: 'declined',
		})
		await emitMergeRequestEvent({
			env: input.env,
			request: closed,
			savedPackage,
			event: 'closed',
			actorUserId: input.actorUserId,
		})
	}
	return closed
}

export async function packageBranchList(input: {
	env: Env
	ownerUserId: string
	packageId: string
	actorUserId: string
}) {
	const { savedPackage } = await loadPackageAccess({
		...input,
		permission: 'package:read',
	})
	return packageBranches(await loadPackageBranches(input.env, savedPackage))
}

async function loadPackageBranches(env: Env, savedPackage: SavedPackageRecord) {
	const git = await sourceGit({ env, package: savedPackage })
	const refs = await listArtifactServerRefs({
		remote: git.info.remote,
		token: git.token,
		prefix: 'refs/heads/',
	})
	const defaultRef = `refs/heads/${git.head.defaultBranch}`
	return {
		refs,
		defaultRef,
		defaultBranchCommit:
			refs.find((ref) => ref.ref === defaultRef)?.oid ?? git.head.commit,
	}
}

function packageBranches({
	refs,
	defaultRef,
}: Awaited<ReturnType<typeof loadPackageBranches>>) {
	return refs
		.filter((ref) => ref.ref.startsWith('refs/heads/'))
		.map((ref) => ({
			branch: ref.ref.slice('refs/heads/'.length),
			commit: ref.oid,
			default: ref.ref === defaultRef,
		}))
}

export async function mergePackageMergeRequest(input: {
	env: Env
	packageId: string
	requestId: string
	ownerUserId: string
	mergerUserId: string
	via: 'website' | 'agent'
	expectedHeadCommit: string
	expectedBaseCommit: string
	credentialNeedsApproved?: boolean
}): Promise<PackageMergeRequestResult & { upstream_absorb_warning?: string }> {
	const access = await loadPackageAccess({
		env: input.env,
		ownerUserId: input.ownerUserId,
		packageId: input.packageId,
		actorUserId: input.mergerUserId,
		permission: 'package:publish',
	})
	const storedRequest = await getPackageMergeRequestForOwner(input.env.APP_DB, {
		id: input.requestId,
		ownerUserId: input.ownerUserId,
	})
	if (
		!storedRequest ||
		storedRequest.packageId !== input.packageId ||
		storedRequest.status !== 'open'
	) {
		throw new PackageMergeRequestError('Merge request not found.', 'not_found')
	}
	const request = await liveRequest({
		env: input.env,
		request: storedRequest,
	})
	const git = await sourceGit({ env: input.env, package: access.savedPackage })
	const merger = await input.env.APP_DB.prepare(
		`SELECT display_name, username, email FROM users
			WHERE stable_user_id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()} LIMIT 1`,
	)
		.bind(input.mergerUserId)
		.first<{
			display_name: string | null
			username: string | null
			email: string | null
		}>()
	if (!merger) {
		throw new PackageMergeRequestError('Merger not found.', 'not_found')
	}
	const url = await packageMergeRequestUrl({
		env: input.env,
		savedPackage: access.savedPackage,
		ownerUserId: input.ownerUserId,
		fallbackUsername: merger.username || '',
		requestId: request.id,
	})
	let baseMatchesOrAlreadyLanded = git.head.commit === input.expectedBaseCommit
	if (
		!baseMatchesOrAlreadyLanded &&
		request.status === 'open' &&
		request.headCommit === input.expectedHeadCommit
	) {
		if (
			git.source.published_commit === git.head.commit &&
			git.head.commit === input.expectedHeadCommit
		) {
			baseMatchesOrAlreadyLanded = true
		} else {
			const mergeRef = `refs/heads/kody/merge/${request.id}`
			const refs = await listArtifactServerRefs({
				remote: git.info.remote,
				token: git.token,
				prefix: mergeRef,
			})
			const candidate = refs.find((entry) => entry.ref === mergeRef)
			if (candidate?.oid === git.head.commit) {
				baseMatchesOrAlreadyLanded = true
			}
		}
	}
	if (
		request.status !== 'open' ||
		request.headCommit !== input.expectedHeadCommit ||
		!baseMatchesOrAlreadyLanded
	) {
		return {
			status: 'stale',
			current_branch_commit:
				request.status === 'open' ? request.headCommit : null,
			current_base_commit: git.head.commit,
		}
	}
	const platformMigration = await kodyMigrationLabel(input.env, request)
	const result = await withDeadline(
		{
			label: 'repo_session.merge_package_request',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			repoSessionRpc(input.env, git.source.id).mergePackageRequest({
				sessionId: git.source.id,
				requestId: request.id,
				packageId: request.packageId,
				ownerUserId: input.ownerUserId,
				sourceId: git.source.id,
				branch: request.branch,
				title: request.title,
				defaultBranch: git.head.defaultBranch,
				expectedHeadCommit: input.expectedHeadCommit,
				expectedBaseCommit: input.expectedBaseCommit,
				mergerUserId: input.mergerUserId,
				mergerName:
					merger.display_name?.trim() || merger.username || 'Kody user',
				mergerEmail:
					merger.email?.trim() ||
					`${input.mergerUserId}@users.noreply.kody.com`,
				via: input.via,
				protectedMainMerge: input.via === 'website',
				credentialNeedsApproved: input.credentialNeedsApproved === true,
				...(platformMigration ? { enforceAppCapabilities: false } : {}),
				requestUrl: url,
			}),
	)
	if (result.status === 'merged') {
		let upstreamAbsorbWarning: string | undefined
		if (
			input.via === 'website' &&
			(request.absorbedUpstreamCommit ||
				isSavedPackageLocked(access.savedPackage.lockedAt))
		) {
			try {
				if (request.absorbedUpstreamCommit) {
					await absorbCommunityForkUpstream({
						env: input.env,
						userId: input.ownerUserId as OwnerId,
						packageId: request.packageId,
						originCommit: request.absorbedUpstreamCommit,
						publishedRevision: {
							sourceId: git.source.id,
							commit: result.merged_commit,
						},
					})
				} else {
					const fork = await getCommunityForkByForkedPackageId(
						input.env.APP_DB,
						{
							forkerUserId: input.ownerUserId,
							forkedPackageId: request.packageId,
						},
					)
					if (fork?.listingId) {
						const listing = await getCommunityListingById(input.env.APP_DB, {
							listingId: fork.listingId,
							includeDelisted: false,
						})
						if (listing) {
							const ancestry = await checkSourceRepoCommitAncestry({
								env: input.env,
								repoId: git.source.repo_id,
								ancestor: listing.pinnedCommit,
								descendant: result.merged_commit,
							})
							if (ancestry.isAncestor) {
								await absorbCommunityForkUpstream({
									env: input.env,
									userId: input.ownerUserId as OwnerId,
									packageId: request.packageId,
									originCommit: listing.pinnedCommit,
								})
							}
						}
					}
				}
			} catch (error) {
				reportHandledError(
					'acknowledge-community-fork-upstream-after-merge',
					error,
				)
				if (request.absorbedUpstreamCommit) {
					upstreamAbsorbWarning = `Upstream commit ${request.absorbedUpstreamCommit} was not recorded as absorbed. If it is still valid, you can absorb it separately with repoPublishSession and absorbed_upstream_commit.`
				}
			}
		}
		await resolvePackageMergeRequest(input.env.APP_DB, {
			id: request.id,
			packageId: request.packageId,
			ownerUserId: request.ownerUserId,
			status: 'merged',
			resolvedByUserId: input.mergerUserId,
			mergedCommit: result.merged_commit,
			...(input.expectedBaseCommit !== result.merged_commit
				? { baseCommit: input.expectedBaseCommit }
				: {}),
		})
		const merged = await getPackageMergeRequest(input.env.APP_DB, {
			id: request.id,
			packageId: request.packageId,
			ownerUserId: request.ownerUserId,
		})
		if (merged) {
			await updateKodyMigrationLedger({
				env: input.env,
				request,
				status: request.branch.startsWith('kody/revert-')
					? 'reverted'
					: 'applied',
				afterCommit: result.merged_commit,
			})
			await emitMergeRequestEvent({
				env: input.env,
				request: merged,
				savedPackage: access.savedPackage,
				event: 'merged',
				actorUserId: input.mergerUserId,
			})
		}
		if (upstreamAbsorbWarning) {
			return { ...result, upstream_absorb_warning: upstreamAbsorbWarning }
		}
	}
	return result
}
