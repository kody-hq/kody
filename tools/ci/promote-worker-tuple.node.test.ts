import { expect, test } from 'vitest'
import type { WorkerTuple } from '../rollback-workers.ts'
import { promoteWorkerTuple } from './promote-worker-tuple.ts'

const previous: WorkerTuple = {
	'kody-platform': 'platform-before',
	'kody-runtime': 'runtime-before',
	'kody-production': 'origin-before',
}
const staged: WorkerTuple = {
	'kody-platform': 'platform-after',
	'kody-runtime': 'runtime-after',
	'kody-production': 'origin-after',
}

function harness() {
	const calls: Array<string> = []
	const live = { ...previous }
	return {
		live,
		calls,
		ops: {
			readLive: async () => ({ ...live }),
			verifyStaged: async () => {
				calls.push('staged')
			},
			verifySchema: async () => {
				calls.push('schema')
			},
			rehearseCanaries: async () => {
				calls.push('rehearse')
			},
			promote: async (worker: keyof WorkerTuple, version: string) => {
				calls.push(`promote ${worker}`)
				live[worker] = version
			},
			verifyLiveCanaries: async (tuple: WorkerTuple) => {
				calls.push(`canary ${tuple['kody-production']}`)
			},
			restore: async (worker: keyof WorkerTuple, version: string) => {
				calls.push(`restore ${worker}`)
				live[worker] = version
			},
			recordVerified: async () => {
				calls.push('receipt')
			},
		},
	}
}

test('gates all promotions and records the receipt only after live canaries', async () => {
	const { calls, live, ops } = harness()
	await promoteWorkerTuple(staged, ops)
	expect(calls).toEqual([
		'staged',
		'schema',
		'rehearse',
		'promote kody-platform',
		'promote kody-runtime',
		'promote kody-production',
		'canary origin-after',
		'receipt',
	])
	expect(live).toEqual(staged)
})

test('does not mutate traffic if rehearsal fails', async () => {
	const { calls, live, ops } = harness()
	ops.rehearseCanaries = async () => {
		throw new Error('import failed')
	}
	await expect(promoteWorkerTuple(staged, ops)).rejects.toThrow('import failed')
	expect(calls).toEqual(['staged', 'schema'])
	expect(live).toEqual(previous)
})

test('restores a partially promoted tuple, including a lost promotion response', async () => {
	const { calls, live, ops } = harness()
	const promote = ops.promote
	ops.promote = async (worker, version) => {
		await promote(worker, version)
		if (worker === 'kody-runtime') throw new Error('timeout')
	}
	await expect(promoteWorkerTuple(staged, ops)).rejects.toThrow(
		'previous tuple was restored',
	)
	expect(calls.slice(-3)).toEqual([
		'restore kody-runtime',
		'restore kody-platform',
		'canary origin-before',
	])
	expect(calls).not.toContain('receipt')
	expect(live).toEqual(previous)
})

test('restores traffic in reverse order when the promoted canary fails', async () => {
	const { calls, live, ops } = harness()
	const verify = ops.verifyLiveCanaries
	ops.verifyLiveCanaries = async (tuple) => {
		await verify(tuple)
		if (tuple === staged) throw new Error('token failed')
	}
	await expect(promoteWorkerTuple(staged, ops)).rejects.toThrow(
		'previous tuple was restored',
	)
	expect(calls.slice(-5)).toEqual([
		'canary origin-after',
		'restore kody-production',
		'restore kody-runtime',
		'restore kody-platform',
		'canary origin-before',
	])
	expect(calls).not.toContain('receipt')
	expect(live).toEqual(previous)
})

test('does not overwrite an unrelated deployment during rollback', async () => {
	const { calls, live, ops } = harness()
	ops.promote = async (worker) => {
		live[worker] = 'operator-version'
		throw new Error('Deployment drift')
	}
	await expect(promoteWorkerTuple(staged, ops)).rejects.toThrow(
		'automatic rollback failed',
	)
	expect(calls).toEqual(['staged', 'schema', 'rehearse'])
	expect(live['kody-platform']).toBe('operator-version')
})
