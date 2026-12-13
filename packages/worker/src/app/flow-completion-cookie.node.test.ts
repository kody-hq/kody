import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { expect, test } from 'vitest'
import {
	createFlowCompletionCookie,
	destroyFlowCompletionCookie,
	readFlowCompletion,
} from '#app/flow-completion-cookie.ts'

const env = { COOKIE_SECRET: 'FLOW_COMPLETION_TEST_SECRET_32_CHARS_MIN' }

function requestWith(setCookie: string | null) {
	const headers = new Headers()
	if (setCookie) headers.set('Cookie', setCookie.split(';')[0]!)
	return new Request('https://kody.test/device?result=approved', { headers })
}

test('a crafted result link without the cookie reads no completion', async () => {
	resetIsolateState()
	expect(
		await readFlowCompletion({
			env,
			request: requestWith(null),
			flow: 'device',
		}),
	).toBeNull()
	expect(
		await readFlowCompletion({
			env,
			request: requestWith('kody_flow_done=forged'),
			flow: 'device',
		}),
	).toBeNull()
})

test('the decision cookie reads back for its own flow only', async () => {
	resetIsolateState()
	const cookie = await createFlowCompletionCookie({
		env,
		secure: true,
		completion: { flow: 'device', result: 'approved', target: 'account' },
	})
	expect(cookie).toMatch(/^kody_flow_done=/)
	expect(cookie).toContain('HttpOnly')
	expect(cookie).toContain('Secure')
	const request = requestWith(cookie)
	expect(await readFlowCompletion({ env, request, flow: 'device' })).toEqual({
		flow: 'device',
		result: 'approved',
		target: 'account',
	})
	expect(
		await readFlowCompletion({ env, request, flow: 'agent_claim' }),
	).toBeNull()
})

test('a cookie signed with another secret or past its expiry is ignored', async () => {
	resetIsolateState()
	const now = Date.now()
	const cookie = await createFlowCompletionCookie({
		env,
		secure: false,
		completion: { flow: 'agent_claim', result: 'denied' },
		now,
	})
	expect(
		await readFlowCompletion({
			env,
			request: requestWith(cookie),
			flow: 'agent_claim',
			now: now + 6 * 60 * 1000,
		}),
	).toBeNull()
	resetIsolateState()
	expect(
		await readFlowCompletion({
			env: { COOKIE_SECRET: 'ANOTHER_FLOW_COMPLETION_SECRET_32_CHARS' },
			request: requestWith(cookie),
			flow: 'agent_claim',
		}),
	).toBeNull()
})

test('the guest claim cookie carries its code, mode and counts', async () => {
	resetIsolateState()
	const cookie = await createFlowCompletionCookie({
		env,
		secure: true,
		completion: {
			flow: 'guest_claim',
			code: 'abc',
			mode: 'merge',
			comesWith: { packages: 2, memories: 0, jobs: 1 },
		},
	})
	expect(
		await readFlowCompletion({
			env,
			request: requestWith(cookie),
			flow: 'guest_claim',
		}),
	).toEqual({
		flow: 'guest_claim',
		code: 'abc',
		mode: 'merge',
		comesWith: { packages: 2, jobs: 1 },
	})
})

test('destroying the cookie expires it', async () => {
	resetIsolateState()
	const cookie = await destroyFlowCompletionCookie({ env, secure: true })
	expect(cookie).toMatch(/^kody_flow_done=;/)
	expect(cookie).toContain('Max-Age=0')
})
