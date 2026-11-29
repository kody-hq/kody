// effect-edge: Fork wait progress callback requires a Promise
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { refreshSavedPackageProjection } from '#worker/package-registry/service.ts'
import { recordPackageAppPublish } from '#worker/package-runtime/package-app-authority.ts'
import { isProfilesEnabledFor } from '#worker/profiles/flag.ts'
import {
	createSnapshotFilesWorkspace,
	runRepoChecks,
	type RepoCheckResult,
} from '#worker/repo/checks.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	buildAlreadyForkedMessage,
	persistPreparedCommunityFork,
	type PreparedCommunityFork,
	type PreparePrivatePackageForkInput,
	prepareCommunityFork,
	preparePrivatePackageFork,
	runIdempotentPrivatePackageFork,
	runIdempotentCommunityFork,
} from './service.ts'
import type {
	CommunityForkActor,
	CommunityForkRecord,
	CrossScopeReference,
	LeftoverOriginReference,
} from './types.ts'

type InstallProgressUpdate = {
	progress: number
	total?: number
	message?: string
}

type ReportInstallProgress = (
	update: InstallProgressUpdate,
) => void | Promise<void>

const reportInstallProgress = Effect.fn(
	'community.install.reportInstallProgress',
)(function* (
	reportProgress: ReportInstallProgress | null | undefined,
	update: InstallProgressUpdate,
) {
	if (!reportProgress) return undefined
	yield* outbound(
		'community.install.reportInstallProgress',
		() => reportProgress(update),
		{ timeout: '30 seconds' },
	)
})

function logInstallPhaseTiming(input: {
	phase: string
	durationMs: number
	listingId?: string
	packageId?: string
	filesCount?: number
	status?: string
}) {
	console.info(
		JSON.stringify({
			message: 'community-phase-timing',
			...input,
		}),
	)
}

type InstallForkSummary = {
	forkId: string
	packageId: string
	sourceId: string
	targetKodyId: string
	targetName: string
	originCommit: string
	/**
	 * True when the account already had a fork of this listing (or one was
	 * in flight and finished while this request waited). Nothing new was
	 * created; `message` says so.
	 */
	alreadyInstalled?: boolean
	message?: string
	/** Lines that still name the origin after the fork rewrite. */
	leftoverOriginReferences: Array<LeftoverOriginReference>
}

export type InstallCommunityListingResult =
	| (InstallForkSummary & { status: 'installed' })
	| (InstallForkSummary & {
			status: 'adaptation_required'
			failedChecks: Array<RepoCheckResult>
			crossScopeReferences: Array<CrossScopeReference>
	  })

type InstallCommunityListingInput = {
	env: Env
	baseUrl: string
	userId: OwnerId
	/** Org that should own the upstream follow. Defaults to `userId`. */
	followerOrgId?: OwnerId
	/** Acting person recorded on the follow. Defaults to `userId`. */
	creatorUserId?: string
	userEmail?: string | null
	expectedPackageScope: string
	listingId: string
	kodyId?: string
	/**
	 * The pinned commit the caller's trust/acknowledgement decision was made
	 * against; the fork rejects when an owner republish moved the listing to
	 * different content in the meantime.
	 */
	expectedPinnedCommit: string
	/**
	 * Defaults to `human`: one-click install is a person clicking a button.
	 * The MCP capability passes `agent` when it drives an install itself.
	 */
	actor?: CommunityForkActor | null
	waitUntil?: (promise: Promise<unknown>) => void
	reportProgress?: ReportInstallProgress
}

/**
 * One-click install: fork a community listing into the caller's scope and,
 * when the fork passes the same publish checks a repo session would run,
 * immediately publish it as a live saved package (which also schedules any
 * declared jobs). When checks fail — most commonly
 * because of cross-scope `kody:@` imports that cannot resolve in the
 * installer's account — the fork is kept as an inert source so an agent can
 * resume it through `repoOpenSession`, and no package is published.
 *
 * Callers are responsible for the acknowledgement gate: public listings
 * must only reach this after the user explicitly acknowledged the risk.
 *
 * Idempotent per (owner, listing): a repeat or concurrent install returns
 * the existing fork (`alreadyInstalled`) instead of creating a duplicate.
 */
export const installCommunityListing = Effect.fn(
	'community.install.installCommunityListing',
)(function* (input: InstallCommunityListingInput) {
	return yield* runIdempotentCommunityFork<InstallCommunityListingResult>(
		{
			env: input.env,
			userId: input.userId,
			listingId: input.listingId,
			kodyId: input.kodyId,
			creatorUserId: input.creatorUserId,
			onWaiting: () =>
				runEdge(
					reportInstallProgress(input.reportProgress, {
						progress: 1,
						total: 4,
						message:
							'A fork of this listing is already in progress; waiting for it instead of starting another.',
					}),
				),
		},
		{
			existing: (fork) => existingInstallResult(input, fork, 'listing'),
			create: (hold) =>
				createCommunityInstall(input, hold.claimId, () =>
					prepareCommunityFork({
						env: input.env,
						baseUrl: input.baseUrl,
						userId: input.userId,
						followerOrgId: input.followerOrgId,
						creatorUserId: input.creatorUserId,
						expectedPackageScope: input.expectedPackageScope,
						listingId: input.listingId,
						kodyId: input.kodyId,
						expectedPinnedCommit: input.expectedPinnedCommit,
						actor: input.actor ?? 'human',
					}),
				),
		},
	)
})

type InstallPrivatePackageForkInput = Omit<
	InstallCommunityListingInput,
	'listingId' | 'expectedPinnedCommit'
> &
	Pick<
		PreparePrivatePackageForkInput,
		'sourcePackage' | 'reader' | 'expectedOriginCommit'
	>

/**
 * One-click fork of a package the reader may read but that has no listing.
 * Same publish-or-keep-inert flow as {@link installCommunityListing}; the
 * fork row names the source package for upstream tracking. Idempotent per
 * (owner, source package).
 */
export const installPrivatePackageFork = Effect.fn(
	'community.install.installPrivatePackageFork',
)(function* (input: InstallPrivatePackageForkInput) {
	return yield* runIdempotentPrivatePackageFork<InstallCommunityListingResult>(
		{
			env: input.env,
			userId: input.userId,
			kodyId: input.kodyId,
			creatorUserId: input.creatorUserId,
			sourcePackage: input.sourcePackage,
			reader: input.reader,
			onWaiting: () =>
				runEdge(
					reportInstallProgress(input.reportProgress, {
						progress: 1,
						total: 4,
						message:
							'A fork of this package is already in progress; waiting for it instead of starting another.',
					}),
				),
		},
		{
			existing: (fork) => existingInstallResult(input, fork, 'package'),
			create: (hold) =>
				createCommunityInstall(input, hold.claimId, () =>
					preparePrivatePackageFork({
						env: input.env,
						baseUrl: input.baseUrl,
						userId: input.userId,
						followerOrgId: input.followerOrgId,
						creatorUserId: input.creatorUserId,
						expectedPackageScope: input.expectedPackageScope,
						kodyId: input.kodyId,
						sourcePackage: input.sourcePackage,
						reader: input.reader,
						expectedOriginCommit: input.expectedOriginCommit,
						actor: input.actor ?? 'human',
					}),
				),
		},
	)
})

const existingInstallResult = Effect.fn(
	'community.install.existingInstallResult',
)(function* (
	input: Pick<
		InstallCommunityListingInput,
		'env' | 'userId' | 'expectedPackageScope'
	>,
	fork: CommunityForkRecord,
	subject: 'listing' | 'package',
) {
	const saved = yield* legacy('getSavedPackageById', () =>
		getSavedPackageById(input.env.APP_DB, {
			userId: input.userId,
			packageId: fork.forkedPackageId,
		}),
	)
	const packageScope = input.expectedPackageScope.replace(/^@/, '')
	const targetName = saved?.name ?? `@${packageScope}/${fork.targetKodyId}`
	const summary: InstallForkSummary = {
		forkId: fork.id,
		packageId: fork.forkedPackageId,
		sourceId: saved?.sourceId ?? fork.forkedSourceId,
		targetKodyId: fork.targetKodyId,
		targetName,
		originCommit: fork.originCommit,
		leftoverOriginReferences: [],
		alreadyInstalled: true,
		message: buildAlreadyForkedMessage({
			targetName,
			forkedPackageId: fork.forkedPackageId,
			forkedSourceId: fork.forkedSourceId,
			subject,
		}),
	}
	if (saved)
		return {
			...summary,
			status: 'installed',
		} satisfies InstallCommunityListingResult
	return {
		...summary,
		status: 'adaptation_required',
		failedChecks: [],
		crossScopeReferences: [],
	} satisfies InstallCommunityListingResult
})

const createCommunityInstall = Effect.fn(
	'community.install.createCommunityInstall',
)(function* (
	input: Omit<
		InstallCommunityListingInput,
		'listingId' | 'expectedPinnedCommit'
	> & { listingId?: string },
	claimId: string,
	prepareFork: () => Effect.Effect<PreparedCommunityFork, unknown>,
) {
	const installStartedAt = yield* Clock.currentTimeMillis
	yield* reportInstallProgress(input.reportProgress, {
		progress: 1,
		total: 4,
		message: input.listingId
			? 'Forking the listing into your account — source sync inbound…'
			: 'Forking the package into your account.',
	})
	const prepareStartedAt = yield* Clock.currentTimeMillis
	const prepared = yield* prepareFork()
	logInstallPhaseTiming({
		phase: 'install-prepare',
		durationMs: (yield* Clock.currentTimeMillis) - prepareStartedAt,
		listingId: input.listingId,
		packageId: prepared.packageId,
		filesCount: Object.keys(prepared.files).length,
	})

	// Community snapshots are always rooted at package.json (community publish
	// reads the owner package's source root), and forked entity sources are
	// created with the default manifest path and root — see ensureEntitySource
	// in persistPreparedCommunityFork.
	yield* reportInstallProgress(input.reportProgress, {
		progress: 2,
		total: 4,
		message:
			'Typechecking and bundling npm deps — overlapping Artifacts bootstrap…',
	})
	const overlapStartedAt = yield* Clock.currentTimeMillis
	const persistEffect = persistPreparedCommunityFork(prepared, { claimId })
	const checksEffect = legacy('runRepoChecks', () =>
		runRepoChecks({
			workspace: createSnapshotFilesWorkspace(prepared.files),
			manifestPath: 'package.json',
			sourceRoot: '/',
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			expectedPackageScope: input.expectedPackageScope,
			requirePackageDocs: false,
			// Phase 1 stamp is authoring-publish only; forks stay adaptable (#3836).
			enforceCredentialStamp: false,
		}),
	)
	// Overlap is safe only if both sides finish before we return. Promise.all
	// would reject as soon as checks throw and abandon an in-flight persist,
	// leaving a fork the client never received (retry then collides).
	const [persistSettled, checksSettled] = yield* Effect.all(
		[
			persistEffect.pipe(
				Effect.exit,
				Effect.map((exit) =>
					Exit.isSuccess(exit)
						? { status: 'fulfilled' as const, value: exit.value }
						: { status: 'rejected' as const, reason: Cause.squash(exit.cause) },
				),
			),
			checksEffect.pipe(
				Effect.exit,
				Effect.map((exit) =>
					Exit.isSuccess(exit)
						? { status: 'fulfilled' as const, value: exit.value }
						: { status: 'rejected' as const, reason: Cause.squash(exit.cause) },
				),
			),
		],
		{ concurrency: 'unbounded' },
	)
	logInstallPhaseTiming({
		phase: 'install-persist-and-checks',
		durationMs: (yield* Clock.currentTimeMillis) - overlapStartedAt,
		listingId: input.listingId,
		packageId:
			persistSettled.status === 'fulfilled'
				? persistSettled.value.packageId
				: prepared.packageId,
		filesCount:
			persistSettled.status === 'fulfilled'
				? persistSettled.value.filesCount
				: Object.keys(prepared.files).length,
		status:
			persistSettled.status === 'rejected'
				? 'persist-failed'
				: checksSettled.status === 'rejected'
					? 'checks-threw'
					: checksSettled.value.ok
						? 'checks-ok'
						: 'checks-failed',
	})
	if (persistSettled.status === 'rejected') {
		return yield* Effect.fail(persistSettled.reason)
	}
	if (checksSettled.status === 'rejected') {
		return yield* Effect.fail(checksSettled.reason)
	}
	const fork = persistSettled.value
	// Overlapped checks used the prepared pin snapshot. When Artifacts dest
	// clone fallback syncs a newer dest-HEAD tree, re-check that tree before
	// projecting so install does not publish different contents than the fork.
	let checks = checksSettled.value
	if (fork.files !== prepared.files) {
		checks = yield* legacy('runRepoChecks', () =>
			runRepoChecks({
				workspace: createSnapshotFilesWorkspace(fork.files),
				manifestPath: 'package.json',
				sourceRoot: '/',
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				expectedPackageScope: input.expectedPackageScope,
				requirePackageDocs: false,
				enforceCredentialStamp: false,
			}),
		)
	}
	const summary: InstallForkSummary = {
		forkId: fork.forkId,
		packageId: fork.packageId,
		sourceId: fork.sourceId,
		targetKodyId: fork.targetKodyId,
		targetName: fork.targetName,
		originCommit: fork.originCommit,
		leftoverOriginReferences: fork.leftoverOriginReferences,
	}
	if (!checks.ok) {
		yield* reportInstallProgress(input.reportProgress, {
			progress: 4,
			total: 4,
			message:
				'Checks need a human/agent touch — keeping the fork inert for adaptation.',
		})
		logInstallPhaseTiming({
			phase: 'install-total',
			durationMs: (yield* Clock.currentTimeMillis) - installStartedAt,
			listingId: input.listingId,
			packageId: fork.packageId,
			status: 'adaptation_required',
		})
		return {
			...summary,
			status: 'adaptation_required',
			failedChecks: checks.results.filter((check) => !check.ok),
			crossScopeReferences: fork.crossScopeReferences,
		} satisfies InstallCommunityListingResult
	}

	yield* reportInstallProgress(input.reportProgress, {
		progress: 3,
		total: 4,
		message: 'Publishing and indexing — almost ready to invoke…',
	})
	// The installer publishes the fork, so its app acts as their profile.
	// Outside the profiles rollout a fork keeps no publisher, as before.
	// Remove when: the profiles flag is on for everyone (ADR 0104 rollout).
	const creatorUserId = input.creatorUserId
	if (
		creatorUserId &&
		(yield* legacy('isProfilesEnabledFor', () =>
			isProfilesEnabledFor(input.env.APP_DB, creatorUserId, input.userId),
		))
	) {
		yield* legacy('recordPackageAppPublish', () =>
			recordPackageAppPublish({
				db: input.env.APP_DB,
				scope: { orgId: input.userId, packageId: fork.packageId },
				personId: creatorUserId,
			}),
		)
	}
	const projectionStartedAt = yield* Clock.currentTimeMillis
	yield* legacy('refreshSavedPackageProjection', () =>
		refreshSavedPackageProjection({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			userEmail: input.userEmail,
			packageId: fork.packageId,
			sourceId: fork.sourceId,
			sourceFiles: fork.files,
			waitUntil: input.waitUntil,
			creatorUserId: input.creatorUserId ?? null,
			audit: optionalOrgAuditWriter(input.env, {
				userId: input.creatorUserId ?? null,
			}),
		}),
	)
	logInstallPhaseTiming({
		phase: 'install-projection',
		durationMs: (yield* Clock.currentTimeMillis) - projectionStartedAt,
		listingId: input.listingId,
		packageId: fork.packageId,
	})
	yield* reportInstallProgress(input.reportProgress, {
		progress: 4,
		total: 4,
		message: 'Installed. Your new package is live.',
	})
	logInstallPhaseTiming({
		phase: 'install-total',
		durationMs: (yield* Clock.currentTimeMillis) - installStartedAt,
		listingId: input.listingId,
		packageId: fork.packageId,
		status: 'installed',
	})
	return {
		...summary,
		status: 'installed',
	} satisfies InstallCommunityListingResult
})
