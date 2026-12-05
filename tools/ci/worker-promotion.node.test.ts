import { expect, test } from 'vitest'
import {
	runWorkerPromotion,
	type PromotionOperations,
} from './worker-promotion.ts'

function fixture(overrides: Partial<PromotionOperations> = {}) {
	const events: Array<string> = []
	let attempts = 0
	const starting = { platform: 'p1', runtime: 'r1', origin: 'o1' }
	const operations: PromotionOperations = {
		async readLive() {
			events.push('starting tuple')
			return starting
		},
		async upload(worker, version) {
			events.push(`upload ${worker}`)
			await Promise.resolve()
			expect(events).toContain('upload origin')
			return worker === 'runtime' ? version : version.replace('1', '2')
		},
		async probe(phase, tuple) {
			events.push(phase)
			expect(tuple).toEqual({ platform: 'p2', runtime: 'r1', origin: 'o2' })
			if (phase === 'after' && ++attempts === 1) throw new Error('transient')
		},
		async promote(worker, version) {
			events.push(`promote ${worker} ${version}`)
		},
		async pause() {
			events.push('pause')
		},
		async freeze() {
			events.push('freeze')
		},
		async record() {
			events.push('record')
		},
		...overrides,
	}
	return { operations, events }
}

test('runs inert uploads in parallel, promotes in order and tolerates one failed live probe', async () => {
	const { operations, events } = fixture()
	await runWorkerPromotion(operations)
	expect(events).toEqual([
		'starting tuple',
		'upload platform',
		'upload runtime',
		'upload origin',
		'before',
		'promote platform p2',
		'pause',
		'promote origin o2',
		'after',
		'pause',
		'after',
		'record',
	])
})

test('a broken candidate does not promote, freeze, or log a successful tuple', async () => {
	const { operations, events } = fixture({
		async probe() {
			throw new Error('broken package')
		},
	})
	await expect(runWorkerPromotion(operations)).rejects.toThrow('broken package')
	expect(events).toEqual([
		'starting tuple',
		'upload platform',
		'upload runtime',
		'upload origin',
	])
})

test('two failed live attempts freeze and only re-promote versions read at the start', async () => {
	const { operations, events } = fixture({
		async probe(phase) {
			events.push(phase)
			if (phase === 'after') throw new Error('broken package')
		},
	})
	await expect(runWorkerPromotion(operations)).rejects.toThrow(
		'freeze and rollback attempted',
	)
	expect(events.slice(-9)).toEqual([
		'pause',
		'promote origin o2',
		'after',
		'pause',
		'after',
		'freeze',
		'promote platform p1',
		'pause',
		'promote origin o1',
	])
})
