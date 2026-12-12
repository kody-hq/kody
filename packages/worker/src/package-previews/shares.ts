import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	getPackageAppBaseUrl,
	getPackageAppOriginConfigurationError,
} from '#worker/app-base-url.ts'
import { createPackagePreviewShare, getSharedPackagePreview } from './repo.ts'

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
