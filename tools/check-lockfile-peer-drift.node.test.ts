import { expect, test } from 'vitest'
import {
	findIncompatiblePeers,
	findLockfilePeerDrift,
} from './check-lockfile-peer-drift.ts'

test('transitive checks resolve peers at the consumer, including a nested major', () => {
	const helper = { peerDependencies: { '@babel/core': '^7.0.0' } }
	const packages = {
		'': { devDependencies: { '@babel/core': '>=7' } },
		'node_modules/@babel/core': { version: '8.0.9' },
		'node_modules/plugin/node_modules/@babel/core': { version: '7.29.7' },
		'node_modules/plugin/node_modules/@babel/helper-module-transforms': helper,
	}
	expect(findIncompatiblePeers({ packages })).toEqual([])
	expect(findLockfilePeerDrift({ packages })).toEqual([])
	const hoisted = {
		packages: {
			...packages,
			'node_modules/@babel/helper-module-transforms': helper,
		},
	}
	expect(findIncompatiblePeers(hoisted)).toEqual([
		expect.stringContaining('node_modules/@babel/core@8.0.9'),
	])
	const direct = findLockfilePeerDrift(hoisted)
	expect(direct).toHaveLength(1)
	expect(findIncompatiblePeers(hoisted, direct)).toHaveLength(0)
})

test('absent optional peers are allowed and installed exceptions are limited to the known consumer', () => {
	const mocker = {
		version: '4.1.12',
		peerDependencies: { msw: '^2.4.9' },
		peerDependenciesMeta: { msw: { optional: true } },
	}
	const known = 'node_modules/vitest/node_modules/@vitest/mocker'
	const msw = { version: '3.0.2' }
	const packages = { [known]: mocker, 'node_modules/msw': msw }
	expect(findIncompatiblePeers({ packages })).toEqual([])
	expect(
		findIncompatiblePeers({
			packages: { ...packages, 'node_modules/other': mocker },
		}),
	).toHaveLength(1)
	expect(
		findIncompatiblePeers({
			packages: { ...packages, 'node_modules/msw': { version: '4.0.0' } },
		}),
	).toHaveLength(1)
	expect(
		findIncompatiblePeers({ packages: { 'node_modules/foo': mocker } }),
	).toEqual([])
	expect(
		findIncompatiblePeers({
			packages: {
				'node_modules/foo': { peerDependencies: mocker.peerDependencies },
			},
		}),
	).toHaveLength(1)
})
