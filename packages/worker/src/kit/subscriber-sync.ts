// effect-edge: scheduled subscriber synchronization is handed to Cloudflare waitUntil
/**
 * Exist-only Kit subscriber sync. Never creates Kit subscribers from account
 * events. Account
 * lifecycle only adds/removes tags when the email already exists in Kit.
 */

import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { waitUntil } from 'cloudflare:workers'
import { parseStripePlanName } from '#universal/plans.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

const KIT_API_BASE_URL = 'https://api.kit.com/v4'
const DEFAULT_KIT_SIGNED_UP_TAG_ID = 21252175

class KitSyncError extends Error {
	readonly status: number | null
	readonly kind: 'client' | 'server' | 'network'

	constructor(
		message: string,
		options: { status?: number | null; kind: KitSyncError['kind'] },
	) {
		super(message)
		this.name = 'KitSyncError'
		this.status = options.status ?? null
		this.kind = options.kind
	}
}

function resolvePositiveIntId(
	raw: string | undefined,
	fallback: number,
): number | null {
	if (raw === undefined) return fallback
	const trimmed = raw.trim()
	if (!trimmed) return fallback
	if (!/^\d+$/.test(trimmed)) return null
	const parsed = Number.parseInt(trimmed, 10)
	if (!Number.isSafeInteger(parsed) || parsed <= 0) return null
	return parsed
}

function resolveKitSignedUpTagId(raw: string | undefined): number | null {
	return resolvePositiveIntId(raw, DEFAULT_KIT_SIGNED_UP_TAG_ID)
}

export const KIT_SYNC_REQUEST_TIMEOUT_MS = 8_000

export const kitLifecycleTagNames = {
	signedUp: 'signed_up::kody',
	verified: 'verified::kody',
	agentConnected: 'agent_connected::kody',
	activated: 'activated::kody',
	standard: 'standard::kody',
	pro: 'pro::kody',
} as const

export type KitLifecycleTagKey = keyof typeof kitLifecycleTagNames

export type KitSubscriberFacts = {
	signedUp: boolean
	verified: boolean
	agentConnected: boolean
	activated: boolean
	paidPlan: 'standard' | 'pro' | null
}

type KitTag = {
	id?: number
	name?: string
}

type KitJson = {
	subscriber?: { id?: number }
	subscribers?: Array<{ id?: number }>
	tags?: Array<KitTag>
	errors?: Array<string>
}

const kitSyncConcurrency = 4
export const kitSubscriberSyncSweepLimit = 80

function kitHeaders(apiKey: string): HeadersInit {
	return {
		Accept: 'application/json',
		'Content-Type': 'application/json',
		'X-Kit-Api-Key': apiKey,
	}
}

function isAbortError(error: unknown) {
	return (
		(error instanceof DOMException && error.name === 'TimeoutError') ||
		(error instanceof Error && error.name === 'AbortError')
	)
}

const kitFetch = (url: string, init: RequestInit, timeoutMs: number) =>
	outbound(
		'kit.fetch',
		(signal) =>
			fetch(url, {
				...init,
				signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
			}),
		{ timeout: timeoutMs },
	).pipe(
		Effect.mapError(
			(error) =>
				new KitSyncError(
					error.reason === 'timeout' || isAbortError(error.cause)
						? 'Kit request timed out.'
						: 'Kit request failed.',
					{ status: null, kind: 'network' },
				),
		),
	)

const readKitJson = (response: Response) =>
	outbound('kit.readJson', () => response.json() as Promise<KitJson>, {
		timeout: KIT_SYNC_REQUEST_TIMEOUT_MS,
	}).pipe(Effect.orElseSucceed(() => null))

function kitErrorMessage(payload: KitJson | null, fallback: string) {
	const first = payload?.errors?.[0]
	return typeof first === 'string' && first.trim() ? first : fallback
}

function classifyHttpKind(status: number): 'client' | 'server' {
	return status >= 500 ? 'server' : 'client'
}

function checkKitResponse(
	response: Response,
	payload: KitJson | null,
	fallback: string,
) {
	if (response.ok) return Effect.void
	return Effect.fail(
		new KitSyncError(
			kitErrorMessage(payload, `${fallback} (${response.status}).`),
			{
				status: response.status,
				kind: classifyHttpKind(response.status),
			},
		),
	)
}

export function kitFactsFromUserRow(row: {
	email_verified_at?: string | null
	first_mcp_connected_at?: string | null
	first_saved_package_at?: string | null
	stripe_plan?: string | null
}): KitSubscriberFacts {
	const stripePlan = parseStripePlanName(row.stripe_plan)
	const paidPlan =
		stripePlan === 'standard' || stripePlan === 'pro' ? stripePlan : null
	return {
		signedUp: true,
		verified: Boolean(row.email_verified_at),
		agentConnected: Boolean(row.first_mcp_connected_at),
		activated: Boolean(row.first_saved_package_at),
		paidPlan,
	}
}

export function desiredKitTagKeys(
	facts: KitSubscriberFacts,
): Array<KitLifecycleTagKey> {
	const keys: Array<KitLifecycleTagKey> = []
	if (facts.signedUp) keys.push('signedUp')
	if (facts.verified) keys.push('verified')
	if (facts.agentConnected) keys.push('agentConnected')
	if (facts.activated) keys.push('activated')
	if (facts.paidPlan === 'standard') keys.push('standard')
	if (facts.paidPlan === 'pro') keys.push('pro')
	return keys
}

const lookupKitSubscriberId = Effect.fn('kit.lookupKitSubscriberId')(
	function* (input: { apiKey: string; email: string; timeoutMs: number }) {
		const response = yield* kitFetch(
			`${KIT_API_BASE_URL}/subscribers?email_address=${encodeURIComponent(input.email)}`,
			{ method: 'GET', headers: kitHeaders(input.apiKey) },
			input.timeoutMs,
		)
		const payload = yield* readKitJson(response)
		yield* checkKitResponse(response, payload, 'Kit subscriber lookup failed')
		const existing = payload?.subscribers?.find(
			(subscriber) => typeof subscriber.id === 'number',
		)
		return typeof existing?.id === 'number' ? existing.id : null
	},
)

const listKitTagsByName = Effect.fn('kit.listKitTagsByName')(function* (input: {
	apiKey: string
	timeoutMs: number
}) {
	const byName = new Map<string, number>()
	let after: string | null = null
	for (let page = 0; page < 10; page += 1) {
		const url = new URL(`${KIT_API_BASE_URL}/tags`)
		url.searchParams.set('per_page', '50')
		if (after) url.searchParams.set('after', after)
		const response = yield* kitFetch(
			url.toString(),
			{ method: 'GET', headers: kitHeaders(input.apiKey) },
			input.timeoutMs,
		)
		const payload = yield* readKitJson(response)
		yield* checkKitResponse(response, payload, 'Kit tag list failed')
		const tags = payload?.tags ?? []
		for (const tag of tags) {
			if (typeof tag.id === 'number' && typeof tag.name === 'string') {
				byName.set(tag.name, tag.id)
			}
		}
		if (tags.length < 50) break
		const lastId = tags.at(-1)?.id
		after = typeof lastId === 'number' ? String(lastId) : null
		if (!after) break
	}
	return byName
})

const addKitTag = Effect.fn('kit.addKitTag')(function* (input: {
	apiKey: string
	email: string
	tagId: number
	timeoutMs: number
}) {
	const response = yield* kitFetch(
		`${KIT_API_BASE_URL}/tags/${input.tagId}/subscribers`,
		{
			method: 'POST',
			headers: kitHeaders(input.apiKey),
			body: JSON.stringify({ email_address: input.email }),
		},
		input.timeoutMs,
	)
	const payload = yield* readKitJson(response)
	yield* checkKitResponse(response, payload, 'Kit tag add failed')
})

const removeKitTag = Effect.fn('kit.removeKitTag')(function* (input: {
	apiKey: string
	subscriberId: number
	tagId: number
	timeoutMs: number
}) {
	const response = yield* kitFetch(
		`${KIT_API_BASE_URL}/subscribers/${input.subscriberId}/tags/${input.tagId}`,
		{ method: 'DELETE', headers: kitHeaders(input.apiKey) },
		input.timeoutMs,
	)
	if (response.status === 404) return
	const payload = yield* readKitJson(response)
	yield* checkKitResponse(response, payload, 'Kit tag remove failed')
})

export const syncExistingKitSubscriber = Effect.fn(
	'kit.syncExistingKitSubscriber',
)(function* (input: {
	apiKey: string
	email: string
	facts: KitSubscriberFacts
	signedUpTagId?: number
	timeoutMs?: number
	tagNames?: Map<string, number>
}): Effect.fn.Return<
	| { synced: true; subscriberId: number }
	| { synced: false; reason: 'not_found' },
	KitSyncError
> {
	const timeoutMs = input.timeoutMs ?? KIT_SYNC_REQUEST_TIMEOUT_MS
	const subscriberId = yield* lookupKitSubscriberId({
		apiKey: input.apiKey,
		email: input.email,
		timeoutMs,
	})
	if (subscriberId == null) {
		return { synced: false, reason: 'not_found' }
	}

	const tagNames =
		input.tagNames ??
		(yield* listKitTagsByName({
			apiKey: input.apiKey,
			timeoutMs,
		}))
	const desired = new Set(desiredKitTagKeys(input.facts))
	const paidKeys: Array<KitLifecycleTagKey> = ['standard', 'pro']

	for (const key of Object.keys(
		kitLifecycleTagNames,
	) as Array<KitLifecycleTagKey>) {
		const name = kitLifecycleTagNames[key]
		const tagId =
			key === 'signedUp'
				? (input.signedUpTagId ??
					tagNames.get(name) ??
					DEFAULT_KIT_SIGNED_UP_TAG_ID)
				: tagNames.get(name)
		if (tagId == null) {
			if (desired.has(key) || paidKeys.includes(key)) {
				console.warn(`Skipping Kit tag ${name}: tag is missing in Kit.`)
			}
			continue
		}
		if (desired.has(key)) {
			yield* addKitTag({
				apiKey: input.apiKey,
				email: input.email,
				tagId,
				timeoutMs,
			})
			continue
		}
		if (paidKeys.includes(key)) {
			yield* removeKitTag({
				apiKey: input.apiKey,
				subscriberId,
				tagId,
				timeoutMs,
			})
		}
	}

	return { synced: true, subscriberId }
})

export function resolveKitApiKey(env: Pick<Env, 'KIT_API_KEY'>): string | null {
	const apiKey = env.KIT_API_KEY?.trim()
	return apiKey || null
}

export const maybeSyncKitSubscriber = Effect.fn('kit.maybeSyncKitSubscriber')(
	function* (input: {
		env: Pick<Env, 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'>
		email: string
		facts: KitSubscriberFacts
		tagNames?: Map<string, number>
	}) {
		const apiKey = resolveKitApiKey(input.env)
		if (!apiKey) return
		const tagId = resolveKitSignedUpTagId(input.env.KIT_SIGNED_UP_TAG_ID)
		if (tagId === null) {
			console.warn(
				'Skipping Kit subscriber sync: KIT_SIGNED_UP_TAG_ID is invalid.',
			)
			return
		}
		yield* syncExistingKitSubscriber({
			apiKey,
			email: input.email,
			facts: input.facts,
			signedUpTagId: tagId,
			tagNames: input.tagNames,
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('Failed to sync Kit subscriber:', error)
				}),
			),
		)
	},
)

type KitUserRow = {
	email: string
	email_verified_at: string | null
	first_mcp_connected_at: string | null
	first_saved_package_at: string | null
	stripe_plan: string | null
}

export const maybeSyncKitSubscriberForUser = Effect.fn(
	'kit.maybeSyncKitSubscriberForUser',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'>
	email?: string | null
	stableUserId?: string | null
	tagNames?: Map<string, number>
}) {
	const email = input.email?.trim()
	const stableUserId = input.stableUserId?.trim()
	if (!email && !stableUserId) return
	const row = email
		? yield* d1('kit.loadUserByEmail', () =>
				input.env.APP_DB.prepare(
					`SELECT u.email, u.email_verified_at, u.first_mcp_connected_at,
				        u.first_saved_package_at, o.stripe_plan
				 FROM users u
				 LEFT JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)${andLiveDeletedAtSql('o')}
				 WHERE u.email = ? AND u.deleting_at IS NULL
				 ${andLiveDeletedAtSql('u')} LIMIT 1`,
				)
					.bind(email)
					.first<KitUserRow>(),
			).pipe(Effect.mapError(outboundCause))
		: yield* d1('kit.loadUserByStableId', () =>
				input.env.APP_DB.prepare(
					`SELECT u.email, u.email_verified_at, u.first_mcp_connected_at,
				        u.first_saved_package_at, o.stripe_plan
				 FROM users u
				 LEFT JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)${andLiveDeletedAtSql('o')}
				 WHERE u.stable_user_id = ? AND u.deleting_at IS NULL
				 ${andLiveDeletedAtSql('u')} LIMIT 1`,
				)
					.bind(stableUserId)
					.first<KitUserRow>(),
			).pipe(Effect.mapError(outboundCause))
	if (!row?.email) return
	yield* maybeSyncKitSubscriber({
		env: input.env,
		email: row.email,
		facts: kitFactsFromUserRow(row),
		tagNames: input.tagNames,
	})
})

export function scheduleKitSubscriberSync(input: {
	env: Pick<Env, 'APP_DB' | 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'>
	email?: string | null
	stableUserId?: string | null
}) {
	if (!resolveKitApiKey(input.env)) return
	waitUntil(
		runEdge(
			maybeSyncKitSubscriberForUser(input).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn('Failed to sync Kit subscriber:', error)
					}),
				),
			),
		),
	)
}

export type KitSubscriberReconcileResult =
	| { status: 'skipped'; reason: 'no_api_key' }
	| { status: 'synced'; considered: number; tagged: number }

export const reconcileKitSubscribers = Effect.fn('kit.reconcileKitSubscribers')(
	function* (input: {
		env: Env
		now?: Date
	}): Effect.fn.Return<KitSubscriberReconcileResult, unknown> {
		const apiKey = resolveKitApiKey(input.env)
		if (!apiKey) return { status: 'skipped', reason: 'no_api_key' }
		const tagId = resolveKitSignedUpTagId(input.env.KIT_SIGNED_UP_TAG_ID)
		if (tagId === null) {
			console.warn(
				'Skipping Kit subscriber reconcile: KIT_SIGNED_UP_TAG_ID is invalid.',
			)
			return { status: 'skipped', reason: 'no_api_key' }
		}

		const users = yield* d1('kit.listReconcileUsers', () =>
			input.env.APP_DB.prepare(
				`SELECT u.email, u.email_verified_at, u.first_mcp_connected_at,
		        u.first_saved_package_at, o.stripe_plan
		 FROM users u
		 LEFT JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)${andLiveDeletedAtSql('o')}
		 WHERE u.deleting_at IS NULL
		   AND u.email IS NOT NULL${andLiveDeletedAtSql('u')}
		 ORDER BY u.updated_at DESC
		 LIMIT ?`,
			)
				.bind(kitSubscriberSyncSweepLimit)
				.all<KitUserRow>(),
		).pipe(Effect.mapError(outboundCause))

		const rows = users.results ?? []
		if (rows.length === 0) {
			return { status: 'synced', considered: 0, tagged: 0 }
		}

		const tags = yield* Effect.result(
			listKitTagsByName({
				apiKey,
				timeoutMs: KIT_SYNC_REQUEST_TIMEOUT_MS,
			}),
		)
		if (Result.isFailure(tags)) {
			console.warn('Failed to list Kit tags for reconcile:', tags.failure)
			return { status: 'synced', considered: 0, tagged: 0 }
		}

		let tagged = 0
		const reconcile = (row: KitUserRow) =>
			syncExistingKitSubscriber({
				apiKey,
				email: row.email,
				facts: kitFactsFromUserRow(row),
				signedUpTagId: tagId,
				tagNames: tags.success,
			}).pipe(
				Effect.match({
					onSuccess: (result) => {
						if (result.synced) tagged += 1
					},
					onFailure: (error) =>
						console.warn('Failed to reconcile Kit subscriber:', error),
				}),
			)
		yield* Effect.forEach(rows, reconcile, {
			concurrency: kitSyncConcurrency,
			discard: true,
		})
		return { status: 'synced', considered: rows.length, tagged }
	},
)
