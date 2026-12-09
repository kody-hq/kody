import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { createCookie } from 'remix/cookie'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'

/**
 * One-time, browser-bound proof that a device, agent-claim or guest-claim
 * decision just completed. The decision handler sets it on its redirect and
 * the completion page consumes it, so a crafted `?result=` link alone never
 * renders a success or denial screen.
 */
const flowCompletionCookieName = 'kody_flow_done'
const flowCompletionSecretPurpose = 'kody-flow-completion:v1'
const flowCompletionMaxAgeSeconds = 60 * 5

export type GuestClaimCompletionCounts = {
	packages?: number
	memories?: number
	jobs?: number
	runs?: number
}

export type FlowCompletion =
	| {
			flow: 'device'
			result: 'approved' | 'denied'
			target: 'cli' | 'package_app' | 'account'
	  }
	| { flow: 'agent_claim'; result: 'approved' | 'denied' }
	| {
			flow: 'guest_claim'
			code: string
			mode: 'new' | 'merge'
			comesWith: GuestClaimCompletionCounts
	  }

type StoredFlowCompletion = FlowCompletion & { v: 1; exp: number }

const cookies = isolateState(
	(): {
		sourceSecret: string
		cookie: ReturnType<typeof createCookie>
	} | null => null,
)

async function getCookie(env: Pick<Env, 'COOKIE_SECRET'>) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for flow completion signing.')
	}
	if (cookies.current?.sourceSecret === secret) return cookies.current.cookie
	const derived = await sha256Base64Url(
		`${flowCompletionSecretPurpose}:${secret}`,
	)
	const cookie = createCookie(flowCompletionCookieName, {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: flowCompletionMaxAgeSeconds,
		secrets: [derived],
	})
	cookies.current = { sourceSecret: secret, cookie }
	return cookie
}

export async function createFlowCompletionCookie(input: {
	env: Pick<Env, 'COOKIE_SECRET'>
	secure: boolean
	completion: FlowCompletion
	now?: number
}) {
	const cookie = await getCookie(input.env)
	const stored: StoredFlowCompletion = {
		...input.completion,
		v: 1,
		exp: (input.now ?? Date.now()) + flowCompletionMaxAgeSeconds * 1000,
	}
	return await cookie.serialize(JSON.stringify(stored), {
		secure: input.secure,
	})
}

export async function destroyFlowCompletionCookie(input: {
	env: Pick<Env, 'COOKIE_SECRET'>
	secure: boolean
}) {
	const cookie = await getCookie(input.env)
	return await cookie.serialize('', {
		secure: input.secure,
		maxAge: 0,
		expires: new Date(0),
	})
}

const decisionResults = new Set(['approved', 'denied'])
const deviceTargets = new Set(['cli', 'package_app', 'account'])
const countKeys = ['packages', 'memories', 'jobs', 'runs'] as const

function readCounts(value: unknown): GuestClaimCompletionCounts | null {
	if (!value || typeof value !== 'object') return null
	const record = value as Record<string, unknown>
	const out: GuestClaimCompletionCounts = {}
	for (const key of countKeys) {
		const count = record[key]
		if (count === undefined) continue
		if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)
			return null
		if (count > 0) out[key] = count
	}
	return out
}

function parseStored(raw: string, now: number): FlowCompletion | null {
	let parsed: unknown
	try {
		parsed = JSON.parse(raw)
	} catch {
		return null
	}
	if (!parsed || typeof parsed !== 'object') return null
	const record = parsed as Record<string, unknown>
	if (record.v !== 1 || typeof record.exp !== 'number' || record.exp <= now)
		return null
	if (record.flow === 'device') {
		if (
			typeof record.result !== 'string' ||
			!decisionResults.has(record.result) ||
			typeof record.target !== 'string' ||
			!deviceTargets.has(record.target)
		)
			return null
		return {
			flow: 'device',
			result: record.result as 'approved' | 'denied',
			target: record.target as 'cli' | 'package_app' | 'account',
		}
	}
	if (record.flow === 'agent_claim') {
		if (
			typeof record.result !== 'string' ||
			!decisionResults.has(record.result)
		)
			return null
		return {
			flow: 'agent_claim',
			result: record.result as 'approved' | 'denied',
		}
	}
	if (record.flow === 'guest_claim') {
		const comesWith = readCounts(record.comesWith)
		if (
			typeof record.code !== 'string' ||
			!record.code ||
			(record.mode !== 'new' && record.mode !== 'merge') ||
			!comesWith
		)
			return null
		return {
			flow: 'guest_claim',
			code: record.code,
			mode: record.mode,
			comesWith,
		}
	}
	return null
}

/** The signed completion this browser holds for `flow`, if still fresh. */
export async function readFlowCompletion<
	F extends FlowCompletion['flow'],
>(input: {
	env: Pick<Env, 'COOKIE_SECRET'>
	request: Request
	flow: F
	now?: number
}): Promise<Extract<FlowCompletion, { flow: F }> | null> {
	const header = input.request.headers.get('Cookie')
	if (!header) return null
	const cookie = await getCookie(input.env)
	const raw = await cookie.parse(header)
	if (!raw || typeof raw !== 'string') return null
	const completion = parseStored(raw, input.now ?? Date.now())
	if (!completion || completion.flow !== input.flow) return null
	return completion as Extract<FlowCompletion, { flow: F }>
}
