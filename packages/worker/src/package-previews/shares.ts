import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { z } from 'zod'
import {
	getPackageAppBaseUrl,
	getPackageAppOriginConfigurationError,
} from '#worker/app-base-url.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import { notFound } from '#worker/open-api/errors.ts'
import {
	createPackagePreviewShare,
	getActivePackagePreview,
	getSharedPackagePreview,
	listPackagePreviewShares,
	revokePackagePreviewShare,
} from './repo.ts'

export const previewShareCreateSchema = z
	.object({
		artifactDigest: z.string().regex(/^[a-f0-9]{64}$/),
		ttlSeconds: z
			.number()
			.int()
			.min(1)
			.max(30 * 86_400)
			.default(86_400),
	})
	.strict()

export const previewShareSchema = z.object({
	id: z.string().regex(/^[a-f0-9]{32}$/),
	created_at: z.string(),
	expires_at: z.string(),
})

export async function managePackagePreviewShare(
	ctx: { env: Env; request: RequestContext | null },
	input: { id: string } & (
		| { operation: 'list' }
		| { operation: 'create'; artifactDigest: string; ttlSeconds: number }
		| { operation: 'revoke'; shareId: string }
	),
) {
	const { env, request } = ctx
	const orgId = request?.org.id
	const db = env.APP_DB
	const row = await getActivePackagePreview({ db, id: input.id })
	if (!orgId || !request.membership || row?.org_id !== orgId)
		throw notFound('Preview not found.')
	await authorizePackageWrite(ctx, { id: row.source_package_id, userId: orgId })
	const scope = { db, previewId: row.id, orgId }
	switch (input.operation) {
		case 'list':
			return { shares: await listPackagePreviewShares(scope) }
		case 'create': {
			const share = await issuePackagePreviewShare({
				env,
				previewId: row.id,
				orgId,
				artifactDigest: input.artifactDigest,
				expiresAt: new Date(Date.now() + input.ttlSeconds * 1000).toISOString(),
			})
			if (!share)
				throw notFound('Preview revision or hosted share origin unavailable.')
			return share
		}
		case 'revoke': {
			const share = await revokePackagePreviewShare({
				...scope,
				id: input.shareId,
			})
			if (!share) throw notFound('Preview share not found.')
			return { ...share, revoked: true as const }
		}
	}
}

const shareLabel = 'preview-share-'
const shareCookie = '__Host-kody_preview_share'
const tokenPattern = /^[a-f0-9]{64}$/
const redeemPath = '/-/open-preview-share'

function shareOrigin(env: Env, id: string) {
	if (getPackageAppOriginConfigurationError(env)) return null
	const base = getPackageAppBaseUrl({ env })
	if (!base || new URL(base).protocol !== 'https:') return null
	const url = new URL(base)
	url.hostname = `${shareLabel}${id}.${url.hostname}`
	return url.origin
}

export function packagePreviewShareHostId(env: Env, url: URL) {
	const id = /^preview-share-([a-f0-9]{32})\./.exec(url.hostname)?.[1]
	return id && shareOrigin(env, id) === url.origin ? id : null
}

export async function issuePackagePreviewShare(input: {
	env: Env
	previewId: string
	orgId: string
	artifactDigest: string
	expiresAt: string
}) {
	const id = crypto.randomUUID().replaceAll('-', '')
	const origin = shareOrigin(input.env, id)
	if (!origin) return null
	const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
	const row = await createPackagePreviewShare({
		...input,
		db: input.env.APP_DB,
		id,
		origin,
		tokenDigest: await sha256Hex(token),
	})
	if (!row) return null
	const url = new URL(redeemPath, origin)
	url.searchParams.set('token', token)
	return { ...row, url: url.href }
}

export async function authorizePackagePreviewShare(input: {
	env: Env
	id: string
	request: Request
}) {
	const url = new URL(input.request.url)
	const redeem = url.pathname === redeemPath
	if (redeem && input.request.method !== 'GET') return null
	const token = redeem
		? url.searchParams.get('token')
		: input.request.headers
				.get('Cookie')
				?.split(';')
				.map((part) => part.trim())
				.find((part) => part.startsWith(`${shareCookie}=`))
				?.slice(shareCookie.length + 1)
	if (!token || !tokenPattern.test(token)) return null
	const row = await getSharedPackagePreview({
		db: input.env.APP_DB,
		id: input.id,
		origin: url.origin,
		tokenDigest: await sha256Hex(token),
	})
	if (!row) return null
	return {
		row,
		redirect: redeem
			? new Response(null, {
					status: 302,
					headers: {
						Location: '/',
						'Set-Cookie': `${shareCookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax`,
					},
				})
			: null,
	}
}
