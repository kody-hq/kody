import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import type {
	PackageMergeRequestDetailLoaderData,
	PackageMergeRequestsLoaderData,
} from '#universal/loader-data.ts'

function validate(data: {
	username: string
	kodyId: string
	requestId?: string
}) {
	if (
		!data ||
		typeof data.username !== 'string' ||
		!data.username ||
		typeof data.kodyId !== 'string' ||
		!data.kodyId ||
		(data.requestId !== undefined &&
			(typeof data.requestId !== 'string' || !data.requestId))
	) {
		throw notFound()
	}
	return data
}

async function orPageNotFound<T>(read: Promise<T>) {
	try {
		return await read
	} catch (error) {
		const { isPackageMergeRequestNotFound } =
			await import('#worker/package-capabilities/package-merge-requests.ts')
		if (isPackageMergeRequestNotFound(error)) throw notFound()
		throw error
	}
}

async function mergeRequestPage(data: ReturnType<typeof validate>) {
	const [
		{ env },
		{ getEnv },
		{ getRequest, setResponseHeader },
		{ setAuthSessionSecret },
		{ requireAuthenticatedPageUser },
		{ loadPackagePage },
	] = await Promise.all([
		import('cloudflare:workers'),
		import('../../src/app/env.ts'),
		import('@tanstack/react-start/server'),
		import('../../src/app/auth-session.ts'),
		import('../../src/app/page-auth.ts'),
		import('../../src/app/package-page.ts'),
	])
	const bindings = getEnv(env)
	setAuthSessionSecret(bindings.COOKIE_SECRET)
	const request = getRequest()
	const requestPath =
		`/@${encodeURIComponent(data.username)}/${encodeURIComponent(data.kodyId)}` +
		`/merge-requests${data.requestId ? `/${encodeURIComponent(data.requestId)}` : ''}`
	setResponseHeader('Cache-Control', 'private, no-store')
	const user = await requireAuthenticatedPageUser(request, bindings, {
		redirectTo: `${requestPath}${new URL(request.url).search}`,
	})
	if (user instanceof Response) {
		const cookies = user.headers.getSetCookie()
		if (cookies.length) setResponseHeader('Set-Cookie', cookies)
		throw redirect({
			href: user.headers.get('Location') ?? '/login',
			statusCode: user.status,
		})
	}
	const page = await loadPackagePage({
		view: 'tab',
		includeOpenMergeRequestCount: !data.requestId,
		includeRepoActions: !data.requestId,
		env: bindings,
		request,
		username: data.username,
		kodyId: data.kodyId,
		viewer: user.mcpUser,
	})
	if (page.kind === 'redirect') {
		const destination = new URL(page.to, request.url)
		destination.pathname += `/merge-requests${data.requestId ? `/${encodeURIComponent(data.requestId)}` : ''}`
		setResponseHeader('Cache-Control', 'private, no-store')
		throw redirect({ href: destination.toString(), statusCode: 302 })
	}
	if (page.kind !== 'page' || !page.ownerPackage) throw notFound()

	return { bindings, request, user, page, ownerPackage: page.ownerPackage }
}

async function review(
	data: ReturnType<typeof validate>,
): Promise<
	| { kind: 'list'; data: PackageMergeRequestsLoaderData }
	| { kind: 'detail'; data: PackageMergeRequestDetailLoaderData }
> {
	const [
		{ bindings, request, user, page, ownerPackage },
		{
			getPackageMergeRequestForPackage,
			listPackageMergeRequestsForPackage,
			packageBranchList,
		},
	] = await Promise.all([
		mergeRequestPage(data),
		import('#worker/package-capabilities/package-merge-requests.ts'),
	])

	const packageId = ownerPackage.id
	const actorUserId = user.mcpUser.userId
	if (!data.requestId) {
		const [{ buildPackageRepoShell }, { loadPackageMergeRequestActivity }] =
			await Promise.all([
				import('../../src/app/package-repo-shell.ts'),
				import('#worker/package-capabilities/merge-request-activity.ts'),
			])
		const packageAccess = {
			env: bindings,
			ownerUserId: page.ownerUserId,
			packageId,
			actorUserId,
		}
		const [requests, branches, shell, activityFor] = await Promise.all([
			orPageNotFound(listPackageMergeRequestsForPackage(packageAccess)),
			page.viewerCanManage
				? packageBranchList(packageAccess).catch(async (error) => {
						const { reportHandledError } =
							await import('../../src/outbound/typed-failure.ts')
						reportHandledError('load-package-merge-request-branches', error)
						return []
					})
				: [],
			buildPackageRepoShell(page, bindings, request),
			loadPackageMergeRequestActivity(bindings.APP_DB, packageAccess),
		])
		const requestedBranches = new Set(
			requests
				.filter((request) => request.status === 'open')
				.map((request) => request.branch),
		)
		const labels = await requesterLabels(
			bindings.APP_DB,
			requests.flatMap((request) =>
				request.kody_migration ? [] : [request.requestedByUserId],
			),
		)
		const mapped = requests.map((mergeRequest) => ({
			...mergeRequest,
			...activityFor(mergeRequest),
			requestedByLabel: mergeRequest.kody_migration
				? 'Kody'
				: (labels.get(mergeRequest.requestedByUserId) ??
					fallbackRequesterLabel),
		}))
		mapped.sort((left, right) => {
			if (left.status === 'open' && right.status !== 'open') return -1
			if (left.status !== 'open' && right.status === 'open') return 1
			return right.createdAt.localeCompare(left.createdAt)
		})
		return {
			kind: 'list',
			data: {
				shell,
				package: { id: packageId, name: ownerPackage.name },
				requests: mapped,
				branchesWithoutRequests: branches
					.filter(
						(branch) =>
							!branch.default &&
							!requestedBranches.has(branch.branch) &&
							!branch.branch.startsWith('kody/') &&
							!branch.branch.startsWith('sessions/') &&
							branch.branch !== 'kody-published' &&
							branch.branch !== 'kody-source-repair',
					)
					.map(({ branch, commit }) => ({ branch, commit })),
			},
		}
	}

	const mergeRequest = await orPageNotFound(
		getPackageMergeRequestForPackage({
			env: bindings,
			ownerUserId: page.ownerUserId,
			packageId,
			actorUserId,
			requestId: data.requestId,
		}),
	)
	return {
		kind: 'detail',
		data: {
			package: {
				id: packageId,
				name: ownerPackage.name,
				lockedAt: ownerPackage.lockedAt,
				publishedCommit: ownerPackage.publishedCommit,
			},
			request: {
				...mergeRequest,
				requestedByLabel: mergeRequest.kody_migration
					? 'Kody'
					: ((
							await requesterLabels(bindings.APP_DB, [
								mergeRequest.requestedByUserId,
							])
						).get(mergeRequest.requestedByUserId) ?? fallbackRequesterLabel),
				kody_migration: mergeRequest.kody_migration,
			},
			currentBaseCommit: mergeRequest.current_base_commit,
			viewerCanPublish: page.viewerCanPublish,
			viewerCanReject:
				page.viewerCanPublish || actorUserId === mergeRequest.requestedByUserId,
		},
	}
}

const fallbackRequesterLabel = 'A package collaborator'

async function requesterLabels(db: D1Database, userIds: ReadonlyArray<string>) {
	if (!userIds.length) return new Map<string, string>()
	const { results } = await db
		.prepare(
			`SELECT stable_user_id, display_name, username FROM users
			 WHERE stable_user_id IN (SELECT value FROM json_each(?))
				AND deleting_at IS NULL`,
		)
		.bind(JSON.stringify([...new Set(userIds)]))
		.all<{
			stable_user_id: string
			display_name: string | null
			username: string | null
		}>()
	return new Map(
		results.map((user) => {
			const name = user.display_name?.trim()
			const username = user.username?.trim()
			const label =
				name && username
					? `${name} (@${username})`
					: name || (username ? `@${username}` : fallbackRequesterLabel)
			return [user.stable_user_id, label]
		}),
	)
}

export const loadPackageMergeRequestReview = createServerFn({ method: 'GET' })
	.validator(validate)
	.handler(async ({ data }) => review(data))

export const loadPackageMergeRequestDiff = createServerFn({ method: 'GET' })
	.validator(
		(data: { username: string; kodyId: string; requestId: string }) => {
			if (!validate(data).requestId) throw notFound()
			return data
		},
	)
	.handler(async ({ data }) => {
		const [
			{ bindings, user, page, ownerPackage },
			{ getPackageMergeRequestForPackage },
			{ loadPackageMergeRequestReviewDiff },
		] = await Promise.all([
			mergeRequestPage(data),
			import('#worker/package-capabilities/package-merge-requests.ts'),
			import('../../src/app/package-merge-request-review-diff.ts'),
		])
		const mergeRequest = await orPageNotFound(
			getPackageMergeRequestForPackage({
				env: bindings,
				ownerUserId: page.ownerUserId,
				packageId: ownerPackage.id,
				actorUserId: user.mcpUser.userId,
				requestId: data.requestId,
			}),
		)
		return loadPackageMergeRequestReviewDiff({
			env: bindings,
			repoId: ownerPackage.repoId ?? null,
			status: mergeRequest.status,
			baseCommit: mergeRequest.baseCommit,
			headCommit: mergeRequest.headCommit,
			mergedCommit: mergeRequest.mergedCommit,
			publishedCommit: ownerPackage.publishedCommit,
			currentBaseCommit: mergeRequest.current_base_commit,
			branch: mergeRequest.branch,
			requestId: mergeRequest.id,
			title: mergeRequest.title,
		})
	})
