import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { buildPublishCommitDiff } from '#app/package-publish-diff.ts'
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

async function review(
	data: ReturnType<typeof validate>,
): Promise<
	| { kind: 'list'; data: PackageMergeRequestsLoaderData }
	| { kind: 'detail'; data: PackageMergeRequestDetailLoaderData }
> {
	const [
		{ env },
		{ getEnv },
		{ getRequest, setResponseHeader },
		{ setAuthSessionSecret },
		{ requireAuthenticatedPageUser },
		{ loadPackagePage },
		{ getPackageMergeRequestForPackage, listPackageMergeRequestsForPackage },
		{ getEntitySourceById },
		{ readArtifactTreeAtCommit },
		{ readPackageMergeCandidateTree },
	] = await Promise.all([
		import('cloudflare:workers'),
		import('../../src/app/env.ts'),
		import('@tanstack/react-start/server'),
		import('../../src/app/auth-session.ts'),
		import('../../src/app/page-auth.ts'),
		import('../../src/app/package-page.ts'),
		import('../../src/app/package-merge-requests.ts'),
		import('../../src/repo/entity-sources.ts'),
		import('../../src/repo/artifact-file.ts'),
		import('../../src/repo/package-merge-preview.ts'),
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

	const packageId = page.ownerPackage.id
	const actorUserId = user.mcpUser.userId
	if (!data.requestId) {
		const requests = await listPackageMergeRequestsForPackage({
			env: bindings,
			ownerUserId: page.ownerUserId,
			packageId,
			actorUserId,
		})
		const mapped = await Promise.all(
			requests.map(async (mergeRequest) => ({
				...mergeRequest,
				requestedByLabel: mergeRequest.kody_migration
					? 'Kody'
					: await requesterLabel({
							db: bindings.APP_DB,
							userId: mergeRequest.requestedByUserId,
						}),
				kody_migration: mergeRequest.kody_migration,
			})),
		)
		mapped.sort((left, right) => {
			if (left.status === 'open' && right.status !== 'open') return -1
			if (left.status !== 'open' && right.status === 'open') return 1
			return right.createdAt.localeCompare(left.createdAt)
		})
		return {
			kind: 'list',
			data: {
				package: { id: packageId, name: page.ownerPackage.name },
				requests: mapped,
			},
		}
	}

	const mergeRequest = await getPackageMergeRequestForPackage({
		env: bindings,
		ownerUserId: page.ownerUserId,
		packageId,
		actorUserId,
		requestId: data.requestId,
	})
	const source = await getEntitySourceById(
		bindings.APP_DB,
		page.ownerPackage.sourceId,
	)
	const publishedCommit = source?.published_commit ?? null
	let publishedFiles: Record<string, string> | null = publishedCommit
		? null
		: {}
	let candidateFiles: Record<string, string> | null = null
	if (source?.repo_id && publishedCommit) {
		publishedFiles = await readArtifactTreeAtCommit({
			env: bindings,
			repoId: source.repo_id,
			commit: publishedCommit,
		})
	}
	if (source?.repo_id) {
		candidateFiles = await readPackageMergeCandidateTree({
			env: bindings,
			repoId: source.repo_id,
			defaultBranch: 'main',
			baseCommit: mergeRequest.current_base_commit,
			branch: mergeRequest.branch,
			headCommit: mergeRequest.headCommit,
			requestId: mergeRequest.id,
			title: mergeRequest.title,
		})
	}
	const diffAvailable = publishedFiles !== null && candidateFiles !== null
	const diff = diffAvailable
		? await buildPublishCommitDiff(publishedFiles ?? {}, candidateFiles ?? {})
		: { files: [], omittedCount: 0 }
	return {
		kind: 'detail',
		data: {
			package: {
				id: packageId,
				name: page.ownerPackage.name,
				lockedAt: page.ownerPackage.lockedAt,
				publishedCommit,
			},
			request: {
				...mergeRequest,
				requestedByLabel: mergeRequest.kody_migration
					? 'Kody'
					: await requesterLabel({
							db: bindings.APP_DB,
							userId: mergeRequest.requestedByUserId,
						}),
				kody_migration: mergeRequest.kody_migration,
			},
			currentBaseCommit: mergeRequest.current_base_commit,
			diff,
			diffAvailable,
			viewerCanPublish: page.viewerCanPublish,
			viewerCanReject:
				page.viewerCanPublish || actorUserId === mergeRequest.requestedByUserId,
		},
	}
}

async function requesterLabel(input: { db: D1Database; userId: string }) {
	const user = await input.db
		.prepare(
			`SELECT display_name, username FROM users
			 WHERE stable_user_id = ? AND deleting_at IS NULL LIMIT 1`,
		)
		.bind(input.userId)
		.first<{ display_name: string | null; username: string | null }>()
	const name = user?.display_name?.trim()
	const username = user?.username?.trim()
	if (name && username) return `${name} (@${username})`
	if (name) return name
	if (username) return `@${username}`
	return 'A package collaborator'
}

export const loadPackageMergeRequestReview = createServerFn({ method: 'GET' })
	.validator(validate)
	.handler(async ({ data }) => review(data))
