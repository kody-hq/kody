import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	getAuthSessionExpiresAtMs,
	isSecureRequest,
	readParsedAuthSession,
} from '#app/auth-session.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import {
	consumePackageAppHandoffToken,
	createPackageAppHandoffToken,
	packageAppHandoffQueryParam,
} from '#app/package-app-handoff.ts'
import { resolvePackageAppOwnerByStableUserId } from '#app/package-app-owner.ts'
import {
	createPackageAppSessionCookie,
	readPackageAppSession,
	remainingCookieMaxAgeSeconds,
} from '#app/package-app-session.ts'
import { viewerCanReadSavedPackage } from '#app/package-viewer-access.ts'
import {
	getCanonicalAppBaseUrl,
	getPackageAppBaseUrl,
	type PackageAppRequestHost,
} from '#worker/app-base-url.ts'
import { deferWork } from '#worker/deferred-work.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { checkPackageAppRateLimit } from '#worker/package-runtime/package-app-rate-limit.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { authorizeStaticPreviewPass } from './access.ts'
import {
	buildPreviewUrl,
	parseInlinePreviewPath,
	previewPassQueryParam,
} from './address.ts'
import { readDirectDeploymentAsset } from './assets.ts'
import { getActivePackagePreview, type PackagePreviewRow } from './repo.ts'

const html = 'text/html'

function headers() {
	return new Headers({
		'Cache-Control': 'private, no-store',
		'Referrer-Policy': 'no-referrer',
		'X-Content-Type-Options': 'nosniff',
		'X-Robots-Tag': 'noindex, nofollow',
	})
}

function reject(status = 404) {
	return new Response(null, { status, headers: headers() })
}

function redirect(url: URL, cookies: ReadonlyArray<string> = []) {
	const responseHeaders = headers()
	responseHeaders.set('Location', url.href)
	for (const cookie of cookies) responseHeaders.append('Set-Cookie', cookie)
	return new Response(null, { status: 302, headers: responseHeaders })
}

async function canAccess(input: {
	env: Env
	preview: PackagePreviewRow
	userId: string
	username: string
}) {
	const { env, preview } = input
	if (preview.source_package_id) {
		return await viewerCanReadSavedPackage({
			env,
			viewer: {
				userId: personIdFromStored(input.userId),
				username: input.username,
			},
			ownerId: preview.org_id,
			packageId: preview.source_package_id,
		})
	}
	if (preview.creator_user_id !== input.userId) return false
	const binding = await loadOrgBindingForOrg(
		env.APP_DB,
		input.userId,
		preview.org_id,
	)
	return binding?.role != null
}

function passCookieName(secure: boolean, previewId: string) {
	return `${secure ? '__Host-' : ''}kody_preview_pass_${previewId}`
}

function getCookie(request: Request, name: string) {
	const part = request.headers
		.get('Cookie')
		?.split(';')
		.map((value) => value.trim())
		.find((value) => value.startsWith(`${name}=`))
	return part?.slice(name.length + 1) ?? null
}

export async function servePackagePreviewRequest(input: {
	env: Env
	request: Request
	host: PackageAppRequestHost | null
}) {
	const { env, request, host } = input
	const url = new URL(request.url)
	const hosted = host?.kind === 'preview-subdomain' ? host : null
	const inline = host ? null : parseInlinePreviewPath(url.pathname)
	if (!hosted && !inline) return null
	if (
		request.headers.has('Upgrade') ||
		request.headers.get('Service-Worker') === 'script' ||
		(request.method !== 'GET' && request.method !== 'HEAD')
	)
		return reject(405)
	const packageAppOrigin = getPackageAppBaseUrl({ env })
	const appOrigin = getCanonicalAppBaseUrl({
		env,
		requestUrl: hosted ? null : url,
	})
	if (
		!hosted &&
		(url.origin !== appOrigin ||
			(!packageAppOrigin && !isNonProductionRuntime(env)))
	)
		return reject()
	const preview = await getActivePackagePreview({
		db: env.APP_DB,
		target: hosted ? { hostLabel: hosted.label } : { id: inline!.id },
	})
	if (
		!preview ||
		preview.kind !== 'static' ||
		!preview.build_id ||
		!preview.deployment_digest
	)
		return reject()
	const secure = isSecureRequest(request)
	const hostedUrl = buildPreviewUrl({
		previewId: preview.id,
		hostLabel: preview.host_label,
		appOrigin,
		packageAppOrigin,
	})
	const sessionNamespace = `preview:${hostedUrl.origin}`
	const assignAssetPath = (target: URL, path: string) => {
		target.pathname = path
		target.search = url.search
		target.searchParams.delete(previewPassQueryParam)
		target.searchParams.delete(packageAppHandoffQueryParam)
		return target
	}

	let member = false
	const passedToken = url.searchParams.get(previewPassQueryParam)
	if (!hosted) {
		if (packageAppOrigin && passedToken !== null) return reject()
		const user =
			passedToken === null ? await readAuthenticatedAppUser(request, env) : null
		member =
			user !== null &&
			(await canAccess({
				env,
				preview,
				userId: user.mcpUser.userId,
				username: user.username,
			}))
		if (packageAppOrigin) {
			if (!member || !user) return reject()
			const auth = await readParsedAuthSession(request)
			if (!auth) return reject()
			const next = assignAssetPath(hostedUrl, inline!.assetPath)
			next.searchParams.set(
				packageAppHandoffQueryParam,
				await createPackageAppHandoffToken({
					env,
					claims: {
						stableUserId: user.mcpUser.userId,
						username: sessionNamespace,
						kodyId: preview.id,
					},
					sessionExpiresAt: getAuthSessionExpiresAtMs({
						rememberMe: auth.session.rememberMe,
						issuedAt: auth.issuedAt,
					}),
				}),
			)
			return redirect(next)
		}
	} else {
		const handoff = url.searchParams.get(packageAppHandoffQueryParam)
		if (handoff) {
			const consumed = await consumePackageAppHandoffToken({
				env,
				token: handoff,
				expected: { username: sessionNamespace, kodyId: preview.id },
			})
			if (!consumed || passedToken !== null) return reject()
			const expiresAt = Math.min(
				consumed.sessionExpiresAt,
				Date.parse(preview.expires_at),
			)
			if (remainingCookieMaxAgeSeconds(expiresAt, Date.now()) == null)
				return reject()
			return redirect(
				assignAssetPath(hostedUrl, url.pathname),
				await createPackageAppSessionCookie({
					env,
					slug: preview.id,
					secure,
					session: {
						stableUserId: consumed.stableUserId,
						username: sessionNamespace,
					},
					expiresAt,
				}),
			)
		}
		const session =
			passedToken === null
				? await readPackageAppSession({ request, env, slug: preview.id })
				: null
		if (
			session?.session.username === sessionNamespace &&
			!session.session.credential
		) {
			const { stableUserId } = session.session
			const person = await resolvePackageAppOwnerByStableUserId({
				env,
				stableUserId,
				issuedAt: session.issuedAt,
			})
			member =
				person !== null &&
				(await canAccess({
					env,
					preview,
					userId: stableUserId,
					username: person.username,
				}))
		}
	}

	const cookieName = passCookieName(secure, preview.id)
	const viaPass = !member || passedToken !== null
	if (viaPass) {
		const token = passedToken ?? getCookie(request, cookieName)
		const pass = token
			? await authorizeStaticPreviewPass({
					db: env.APP_DB,
					previewId: preview.id,
					request,
					token,
				})
			: null
		if (!token || !pass) return reject()
		for (const [key, limit] of [
			[`pass:${token}`, 300],
			['all-passes', 600],
		] as const) {
			const rate = await checkPackageAppRateLimit({
				buckets: env.PACKAGE_APP_RATE_LIMIT_BUCKET,
				packageId: `preview:${preview.id}`,
				key,
				limit,
				windowSeconds: 60,
			})
			if (!rate.allowed) {
				const response = reject(429)
				response.headers.set('Retry-After', String(rate.retryAfterSeconds))
				return response
			}
		}
		if (passedToken) {
			url.searchParams.delete(previewPassQueryParam)
			const maxAge = remainingCookieMaxAgeSeconds(
				Date.parse(pass.pass_expires_at),
				Date.now(),
			)
			if (maxAge == null) return reject()
			return redirect(url, [
				`${cookieName}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`,
			])
		}
	}

	const asset = await readDirectDeploymentAsset({
		bucket: env.REPO_SESSION_BLOBS,
		buildId: preview.build_id,
		deploymentDigest: preview.deployment_digest,
		method: request.method,
		pathname: inline?.assetPath ?? url.pathname,
	})
	if (!asset) return reject()
	if (viaPass) {
		void deferWork('Preview share usage recording failed.', () =>
			recordUsage(env, {
				userId: preview.org_id,
				actorUserId: null,
				entityId: preview.id,
				eventType: 'api_call',
				outcome: 'success',
				bytes: request.method === 'HEAD' ? 0 : asset.size,
			}),
		)
	}
	const responseHeaders = headers()
	responseHeaders.set('Content-Type', asset.contentType)
	responseHeaders.set(
		'Content-Security-Policy',
		hosted
			? "frame-ancestors 'none'"
			: "sandbox allow-scripts; frame-ancestors 'none'",
	)
	const isHtml = asset.contentType.startsWith(html)
	if (!isHtml) responseHeaders.set('Content-Length', String(asset.size))
	const response = new Response(asset.body, { headers: responseHeaders })
	if (!isHtml || request.method === 'HEAD') return response
	const banner = '<aside>Preview</aside>'
	let hasBody = false
	return new HTMLRewriter()
		.on('body', {
			element(element) {
				if (hasBody) return
				hasBody = true
				element.prepend(banner, { html: true })
			},
		})
		.onDocument({
			end(document) {
				if (!hasBody) document.append(banner, { html: true })
			},
		})
		.transform(response)
}
