import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
	beginSubmission,
	forgetSubmission,
	pendingSubmissions,
	readSubmissions,
	subscribeToSubmissions,
} from './platform-submissions.ts'

const scope = { actorKey: 'alex', orgSlug: 'team' }
const items = () => pendingSubmissions(readSubmissions(scope))

beforeEach(() => {
	const store = new Map<string, string>()
	vi.stubGlobal('window', new EventTarget())
	vi.stubGlobal('sessionStorage', {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
	})
})

afterEach(() => vi.unstubAllGlobals())

test('each tab tracks overlapping attempts by actor and workspace until they settle', () => {
	const changed = vi.fn()
	const unsubscribe = subscribeToSubmissions(changed)
	const first = beginSubmission(scope, 'calendar', 'planner')
	const second = beginSubmission(scope, 'calendar', 'planner')
	if (!first || !second) throw new Error('Missing attempts')
	expect(first).not.toBe(second)
	expect(items().map((item) => item.attemptId)).toEqual([first, second])
	expect(readSubmissions({ ...scope, actorKey: 'lee' })).toBeNull()
	expect(readSubmissions({ ...scope, orgSlug: 'personal' })).toBeNull()
	forgetSubmission(scope, first)
	expect(items()).toEqual([
		{
			attemptId: second,
			name: 'calendar',
			platformAppSlug: 'planner',
			expiresAt: expect.any(Number),
		},
	])
	expect(changed).toHaveBeenCalledTimes(3)
	unsubscribe()
	forgetSubmission(scope, second)
	expect(readSubmissions(scope)).toBeNull()
	expect(changed).toHaveBeenCalledTimes(3)
})

test('confirmation markers expire after an hour and only the latest ten are shown', () => {
	const before = Date.now()
	for (let i = 0; i < 11; i++) beginSubmission(scope, 'account-' + i, 'planner')
	const pending = items()
	expect(pending).toHaveLength(10)
	expect(pending[0]?.name).toBe('account-1')
	const until = pending.at(-1)!.expiresAt
	expect(until).toBeGreaterThanOrEqual(before + 3600000)
	expect(until).toBeLessThanOrEqual(Date.now() + 3600000)
	expect(pendingSubmissions(readSubmissions(scope), until)).toEqual([])
})

test('an unknown scope, missing storage or damaged data cannot stop sign-in', () => {
	expect(
		beginSubmission({ ...scope, actorKey: null }, 'one', 'app'),
	).toBeUndefined()
	expect(
		beginSubmission({ ...scope, orgSlug: null }, 'one', 'app'),
	).toBeUndefined()
	expect(pendingSubmissions('{')).toEqual([])
	expect(pendingSubmissions('[{"name":"one"}]')).toEqual([])
	vi.stubGlobal('sessionStorage', undefined)
	const id = beginSubmission(scope, 'one', 'app')
	expect(items()).toEqual([])
	if (id) forgetSubmission(scope, id)
})
