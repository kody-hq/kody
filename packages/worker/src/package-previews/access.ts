import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import {
	getPreviewForPass,
	insertStaticPreviewPass,
	maxPackagePreviewTtlSeconds,
} from './repo.ts'

const previewPassPattern = /^[0-9a-f]{64}$/

export async function issueStaticPreviewPass(input: {
	db: D1Database
	orgId: string
	previewId: string
	origin: string
	ttlSeconds: number
	now?: number
}) {
	const now = input.now ?? Date.now()
	if (
		!Number.isInteger(input.ttlSeconds) ||
		input.ttlSeconds <= 0 ||
		input.ttlSeconds > maxPackagePreviewTtlSeconds
	) {
		throw new RangeError('Pass TTL must be between 1 second and 30 days.')
	}
	const origin = new URL(input.origin).origin
	const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
	const row = await insertStaticPreviewPass({
		...input,
		origin,
		now,
		tokenSha256: await sha256Hex(token),
		expiresAt: new Date(now + input.ttlSeconds * 1000).toISOString(),
	})
	return row ? { token, expiresAt: row.expires_at } : null
}

export async function authorizeStaticPreviewPass(input: {
	db: D1Database
	previewId: string
	request: Request
	token: string
	now?: number
}) {
	if (
		(input.request.method !== 'GET' && input.request.method !== 'HEAD') ||
		!previewPassPattern.test(input.token)
	) {
		return null
	}
	return await getPreviewForPass({
		db: input.db,
		previewId: input.previewId,
		origin: new URL(input.request.url).origin,
		tokenSha256: await sha256Hex(input.token),
		now: input.now ?? Date.now(),
	})
}
