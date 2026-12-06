import { expect, test, vi } from 'vitest'
import {
	discoverLastGoodTuple,
	lastGoodDeploymentMessage,
	runWorkerRollback,
	type WorkerTuple,
} from './rollback-workers.ts'

function tuple(prefix: string): WorkerTuple {
	return {
		'kody-production': `${prefix}000000-0000-0000-0000-000000000001`,
		'kody-runtime': `${prefix}000000-0000-0000-0000-000000000002`,
		'kody-platform': `${prefix}000000-0000-0000-0000-000000000003`,
	}
}

const previous = tuple('aa')
const target = tuple('bb')

test('discovers the newest matching verified receipt and ignores unverified newer versions', () => {
	const deployment = (origin: string, date: string, message?: string) => ({
		created_on: date,
		annotations: { 'workers/message': message },
		versions: [{ percentage: 100, version_id: origin }],
	})
	const receipt = lastGoodDeploymentMessage(target)
	expect(
		discoverLastGoodTuple([
			deployment(target['kody-production'], '2026-12-01', receipt),
			deployment(previous['kody-production'], '2026-12-02', receipt),
			deployment(
				previous['kody-production'],
				'2026-12-03',
				'ordinary deployment',
			),
		]),
	).toEqual(target)
	expect(() => discoverLastGoodTuple([])).toThrow(
		'No verified production tuple',
	)
})

function operationMocks() {
	return {
		readLive: vi.fn(async () => previous),
		discover: vi.fn(async () => target),
		validateTarget: vi.fn(async () => {}),
		print: vi.fn(),
		confirm: vi.fn(async () => 'ROLL BACK'),
		saveUndo: vi.fn(async () => '/home/operator/undo.json'),
		deploy: vi.fn(async () => {}),
		verify: vi.fn(async () => {}),
	}
}

test('prints every version and refuses to change anything without explicit confirmation', async () => {
	const ops = operationMocks()
	ops.confirm.mockResolvedValueOnce('yes')
	await expect(runWorkerRollback(ops)).resolves.toBe(false)
	expect(ops.print.mock.calls.map(([line]) => line)).toEqual([
		'Roll back production workers in this order:',
		`kody-production: ${previous['kody-production']} -> ${target['kody-production']}`,
		`kody-runtime: ${previous['kody-runtime']} -> ${target['kody-runtime']}`,
		`kody-platform: ${previous['kody-platform']} -> ${target['kody-platform']}`,
		'Not confirmed; no changes made.',
	])
	expect(ops.saveUndo).not.toHaveBeenCalled()
	expect(ops.deploy).not.toHaveBeenCalled()
})

test('records the undo tuple before the first write and skips any worker already at target', async () => {
	const ops = operationMocks()
	const live = { ...previous, 'kody-production': target['kody-production'] }
	ops.readLive.mockResolvedValue(live)
	await expect(runWorkerRollback(ops)).resolves.toBe(true)
	expect(ops.saveUndo).toHaveBeenCalledExactlyOnceWith({
		previous: live,
		target,
	})
	expect(ops.saveUndo.mock.invocationCallOrder[0]).toBeLessThan(
		ops.deploy.mock.invocationCallOrder[0]!,
	)
	expect(ops.deploy.mock.calls).toEqual([
		['kody-runtime', target['kody-runtime']],
		['kody-platform', target['kody-platform']],
	])
	expect(ops.verify).toHaveBeenCalledExactlyOnceWith(target)
	expect(ops.print).toHaveBeenCalledWith(
		expect.stringContaining('--undo "/home/operator/undo.json"'),
	)
})

test('refuses to overwrite a concurrent deploy after the operator confirms', async () => {
	const ops = operationMocks()
	ops.readLive
		.mockResolvedValueOnce(previous)
		.mockResolvedValueOnce(tuple('cc'))
	await expect(runWorkerRollback(ops)).rejects.toThrow('Live versions changed')
	expect(ops.saveUndo).not.toHaveBeenCalled()
	expect(ops.deploy).not.toHaveBeenCalled()
})
