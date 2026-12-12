import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	getCanonicalAppBaseUrl,
	getPackageAppBaseUrl,
	getPackageAppOriginConfigurationError,
} from '#worker/app-base-url.ts'
import { getLiveOrgMembership } from '#worker/orgs/org-members-list.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { servePackageAppRequest } from '#worker/package-runtime/package-app-serve.ts'
import { isWebSocketUpgradeRequest } from '#worker/package-runtime/websocket-upgrade.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	getAuthSessionExpiresAtMs,
	isSecureRequest,
	readParsedAuthSession,
} from '#app/auth-session.ts'
import {
	createPackageAppSessionCookie,
	readPackageAppSession,
} from '#app/package-app-session.ts'
import {
	consumePackageAppHandoffToken,
	createPackageAppHandoffToken,
	packageAppHandoffQueryParam,
} from '#app/package-app-handoff.ts'
import { resolvePackageAppOwnerByStableUserId } from '#app/package-app-owner.ts'
import { loadPackagePreviewArtifact } from './artifact.ts'
import { getActivePackagePreview } from './repo.ts'
import { isPackagePreviewRunnable } from './prod-review.ts'
import {
	authorizePackagePreviewShare,
	packagePreviewShareHostId,
} from './shares.ts'

const previewIdPattern = /^[a-f0-9]{32}$/
const openPath = '/-/package-preview/'

export function packagePreviewOrigin(env: Env, id: string) {
	if (!previewIdPattern.test(id) || getPackageAppOriginConfigurationError(env))
		return null
	const base = getPackageAppBaseUrl({ env })
	if (!base) return null
	const origin = new URL(base)
	origin.hostname = `preview---${id}.${origin.hostname}`
	if (origin.origin === getCanonicalAppBaseUrl({ env })) return null
	return origin.origin
}

export async function loadPreviewMember(input: {
	env: Env
	orgId: string
	stableUserId: string
	issuedAt: number
}) {
	const { env, orgId, stableUserId } = input
	const [person, membership] = await Promise.all([
		resolvePackageAppOwnerByStableUserId(input),
		getLiveOrgMembership(env.APP_DB, orgId, stableUserId),
	])
	return person && membership
		? {
				userId: personIdFromStored(stableUserId),
				username: person.username,
				role: membership.role,
			}
		: null
}

function unavailable(status = 404) {
	return new Response('Preview unavailable.', {
		status,
		headers: { 'Cache-Control': 'private, no-store' },
	})
}

async function servePackagePreviewShare(
	request: Request,
	env: Env,
	id: string,
) {
	const url = new URL(request.url)
	const requestOrigin = request.headers.get('Origin')
	const response = await (async () => {
		if (isWebSocketUpgradeRequest(request)) return unavailable()
		if (
			!['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
			requestOrigin !== url.origin
		)
			return unavailable(403)
		const share = await authorizePackagePreviewShare({ request, env, id })
		if (!share || !(await isPackagePreviewRunnable(env, share.row)))
			return unavailable()
		return (
			share.redirect ??
			serveAuthorizedPackagePreview({
				request,
				env,
				row: share.row,
				visitor: null,
				anonymousShare: true,
			})
		)
	})()
	const result = new Response(response.body, response)
	result.headers.set('Cache-Control', 'private, no-store')
	result.headers.set('X-Robots-Tag', 'noindex')
	result.headers.set('Referrer-Policy', 'no-referrer')
	return result
}

export async function handlePackagePreviewOrigin(request: Request, env: Env) {
	const url = new URL(request.url)
	const shareId = packagePreviewShareHostId(env, url)
	if (shareId) return servePackagePreviewShare(request, env, shareId)
	const appOrigin = getCanonicalAppBaseUrl({ env })
	const opening = url.origin === appOrigin && url.pathname.startsWith(openPath)
	const hostId = /^preview---([a-f0-9]{32})\./.exec(url.hostname)?.[1]
	const id = opening ? url.pathname.slice(openPath.length) : hostId
	if (!id) return null
	const origin = packagePreviewOrigin(env, id)
	if (!origin || (!opening && origin !== url.origin))
		return opening ? unavailable() : null
	const row = await getActivePackagePreview({ db: env.APP_DB, id })
	if (!row?.artifact_digest || !(await isPackagePreviewRunnable(env, row)))
		return unavailable()

	const slug = `preview---${id}`
	const scope = row.org_id
	if (opening) {
		if (request.method !== 'GET') return unavailable(405)
		const user = await readAuthenticatedAppUser(request, env)
		const auth = user ? await readParsedAuthSession(request) : null
		if (!user || !auth?.issuedAt) return unavailable(403)
		if (
			!(await loadPreviewMember({
				env,
				orgId: scope,
				stableUserId: user.mcpUser.userId,
				issuedAt: auth.issuedAt,
			}))
		)
			return unavailable(403)
		const sessionExpiresAt = Math.min(
			Date.parse(row.expires_at),
			getAuthSessionExpiresAtMs({
				issuedAt: auth.issuedAt,
				rememberMe: auth.session.rememberMe,
			}),
		)
		const target = new URL(origin)
		target.searchParams.set(
			packageAppHandoffQueryParam,
			await createPackageAppHandoffToken({
				env,
				claims: {
					stableUserId: user.mcpUser.userId,
					username: scope,
					kodyId: slug,
				},
				sessionExpiresAt,
			}),
		)
		return new Response(null, {
			status: 302,
			headers: {
				Location: target.href,
				'Cache-Control': 'no-store',
				'Referrer-Policy': 'no-referrer',
			},
		})
	}

	if (url.searchParams.has(packageAppHandoffQueryParam)) {
		if (request.method !== 'GET') return unavailable(405)
		const token = url.searchParams.get(packageAppHandoffQueryParam) ?? ''
		const claims = await consumePackageAppHandoffToken({
			env,
			token,
			expected: { username: scope, kodyId: slug },
		})
		if (!claims) return unavailable(403)
		const cookies = await createPackageAppSessionCookie({
			env,
			session: { stableUserId: claims.stableUserId, username: scope },
			slug,
			secure: isSecureRequest(request),
			expiresAt: claims.sessionExpiresAt,
		})
		url.searchParams.delete(packageAppHandoffQueryParam)
		const headers = new Headers({
			Location: url.href,
			'Cache-Control': 'no-store',
			'Referrer-Policy': 'no-referrer',
		})
		for (const cookie of cookies) headers.append('Set-Cookie', cookie)
		return new Response(null, { status: 302, headers })
	}

	const callerOrigin = request.headers.get('Origin')
	if (
		callerOrigin !== null &&
		callerOrigin !== origin &&
		(isWebSocketUpgradeRequest(request) ||
			!['GET', 'HEAD', 'OPTIONS'].includes(request.method))
	) {
		return unavailable(403)
	}
	const session = await readPackageAppSession({ request, env, slug })
	if (
		!session ||
		session.session.credential ||
		session.session.username !== scope
	)
		return unavailable(403)
	const visitor = await loadPreviewMember({
		env,
		orgId: scope,
		stableUserId: session.session.stableUserId,
		issuedAt: session.issuedAt,
	})
	if (!visitor) return unavailable(403)
	return serveAuthorizedPackagePreview({
		env,
		request,
		row,
		visitor,
		visitSession: {
			stableUserId: visitor.userId,
			issuedAt: session.issuedAt,
			expiresAt: session.expiresAt,
			handle: scope,
			kodyId: slug,
		},
	})
}

export async function serveAuthorizedPackagePreview(input: {
	env: Env
	request: Request
	row: NonNullable<Awaited<ReturnType<typeof getActivePackagePreview>>>
	visitor: Awaited<ReturnType<typeof loadPreviewMember>>
	anonymousShare?: boolean
	visitSession?: Parameters<typeof servePackageAppRequest>[0]['visitSession']
}) {
	const { env, request, row, visitor } = input
	const scope = row.org_id
	const [sealed, saved] = await Promise.all([
		loadPackagePreviewArtifact({ env, id: row.id }),
		getSavedPackageById(env.APP_DB, {
			userId: ownerIdFromStored(scope),
			packageId: row.source_package_id,
		}),
	])
	if (
		!sealed ||
		sealed.row.artifact_digest !== row.artifact_digest ||
		!saved ||
		saved.sourceId !== row.source_id
	)
		return unavailable()
	return await servePackageAppRequest({
		request,
		env,
		visitor,
		owner: {
			userId: ownerIdFromStored(scope),
			username: '',
			email: '',
			displayName: '',
		},
		packagePath: {
			username: '',
			kodyId: saved.kodyId,
			restPath: new URL(request.url).pathname,
			mount: 'custom-hostname',
		},
		visitSession: input.visitSession ?? null,
		previewDispatch: {
			sealed,
			anonymousShare: input.anonymousShare,
			savedPackage: {
				...saved,
				publishedCommit: sealed.row.source_commit,
				manifestPath: 'package.json',
				sourceRoot: '',
			},
		},
	})
}

export function packagePreviewOpenUrl(env: Env, id: string) {
	return packagePreviewOrigin(env, id)
		? new URL(openPath + id, getCanonicalAppBaseUrl({ env })).href
		: null
}

export function isPackagePreviewOpenPath(pathname: string) {
	return pathname.startsWith(openPath)
}
