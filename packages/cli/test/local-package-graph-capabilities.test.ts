import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	packageGraphClientCapabilities,
	packageGraphClientCapabilitiesHeader,
} from '../src/local-package-graph.ts'

// Origin only sends Wasm graph modules to clients that list `wasm-modules`.
test('package graph requests advertise ES modules and wasm-modules', () => {
	assert.equal(
		packageGraphClientCapabilitiesHeader,
		'x-kody-client-capabilities',
	)
	assert.deepEqual(
		packageGraphClientCapabilities.split(',').map((value) => value.trim()),
		['esm-modules', 'wasm-modules'],
	)
})
