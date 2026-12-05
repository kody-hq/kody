import { isRecord } from '@kody-internal/shared/is-record.ts'
import { validateStatusPushProof } from '@kody-internal/shared/status-push-proof.ts'
import {
	isAllowedPushEndpoint,
	loadVapidKeys,
	type WebPushSubscriptionKeys,
} from '@kody-internal/shared/web-push.ts'
import { readBoundedBody } from './bounded-body.ts'

export const opsSubscriptionsPath = '/__maintenance/ops-notifications'
const subscriptionLimit = 16
const noStore = { 'Cache-Control': 'no-store' }

export type OpsSubscriptionChange = {
	nonce: string
	expiresAt: number
} & (
	| { action: 'subscribe'; subscription: WebPushSubscriptionKeys }
	| { action: 'unsubscribe'; endpoint: string }
)

export class OpsSubscriptions {
	private readonly storage: DurableObjectStorage

	constructor(storage: DurableObjectStorage) {
		this.storage = storage
	}

	initialize() {
		this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS ops_push_subscriptions (
			endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL
		)`)
		this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS ops_push_proofs (
			nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
		)`)
	}

	list(): Array<WebPushSubscriptionKeys> {
		return this.storage.sql
			.exec<WebPushSubscriptionKeys>(
				'SELECT endpoint, p256dh, auth FROM ops_push_subscriptions',
			)
			.toArray()
	}

	remove(endpoint: string) {
		this.storage.sql.exec(
			'DELETE FROM ops_push_subscriptions WHERE endpoint = ?',
			endpoint,
		)
	}

	change(change: OpsSubscriptionChange, now: number) {
		return this.storage.transactionSync(() => {
			const sql = this.storage.sql
			if (
				change.expiresAt <= now ||
				sql
					.exec('SELECT 1 FROM ops_push_proofs WHERE nonce = ?', change.nonce)
					.toArray().length
			) {
				return 'invalid-proof' as const
			}
			if (change.action === 'subscribe') {
				const { endpoint, p256dh, auth } = change.subscription
				const existing = this.list()
				if (
					existing.length >= subscriptionLimit &&
					!existing.some((entry) => entry.endpoint === endpoint)
				) {
					return 'full' as const
				}
				sql.exec(
					`INSERT INTO ops_push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)
					ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
					endpoint,
					p256dh,
					auth,
				)
			} else {
				this.remove(change.endpoint)
			}
			sql.exec(
				'INSERT INTO ops_push_proofs (nonce, expires_at) VALUES (?, ?)',
				change.nonce,
				change.expiresAt,
			)
			return 'ok' as const
		})
	}

	prune(now: number) {
		this.storage.sql.exec(
			'DELETE FROM ops_push_proofs WHERE expires_at <= ?',
			now,
		)
	}
}

export async function handleOpsSubscriptions(input: {
	request: Request
	env: { STATUS_INCIDENT_EVENT_SECRET?: string; VAPID_PRIVATE_KEY?: string }
	change: (
		change: OpsSubscriptionChange,
	) => Promise<'ok' | 'full' | 'invalid-proof'>
}) {
	const { request, env } = input
	const secret = env.STATUS_INCIDENT_EVENT_SECRET?.trim()
	const keys = await loadVapidKeys(env)
	if (!secret || !keys)
		return new Response(null, { status: 503, headers: noStore })
	if (request.method === 'GET')
		return Response.json({ publicKey: keys.publicKey }, { headers: noStore })
	if (request.method !== 'POST')
		return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } })
	const proof = (request.headers.get('Authorization') ?? '').replace(
		/^Bearer /,
		'',
	)
	const verified = await validateStatusPushProof(proof, secret)
	if (!verified) return new Response(null, { status: 401, headers: noStore })
	const bytes = await readBoundedBody(request, 4096)
	if (!bytes) return new Response(null, { status: 413, headers: noStore })
	let body: unknown
	try {
		body = JSON.parse(new TextDecoder().decode(bytes))
	} catch {
		return new Response(null, { status: 400, headers: noStore })
	}
	if (
		!isRecord(body) ||
		typeof body.endpoint !== 'string' ||
		body.endpoint.length > 1024 ||
		!isAllowedPushEndpoint(body.endpoint)
	)
		return new Response(null, { status: 400, headers: noStore })
	const { endpoint, p256dh, auth } = body
	let change: OpsSubscriptionChange
	if (body.action === 'unsubscribe') {
		change = { ...verified, action: 'unsubscribe', endpoint }
	} else if (
		body.action === 'subscribe' &&
		typeof p256dh === 'string' &&
		/^[\w-]{87}$/.test(p256dh) &&
		typeof auth === 'string' &&
		/^[\w-]{22}$/.test(auth)
	) {
		change = {
			...verified,
			action: 'subscribe',
			subscription: { endpoint, p256dh, auth },
		}
	} else {
		return new Response(null, { status: 400, headers: noStore })
	}
	const result = await input.change(change)
	return new Response(null, {
		status: result === 'ok' ? 204 : result === 'full' ? 409 : 401,
		headers: noStore,
	})
}
