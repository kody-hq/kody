import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	packageGraphClientCapabilities,
	packageGraphClientCapabilitiesHeader,
} from '../src/local-package-graph.ts'

// Origin only sends Wasm graph modules to clients that list `wasm-modules`;
// claim it only once local execute can load Wasm.
test('package graph requests advertise ES modules without wasm-modules', () => {
	assert.equal(
		packageGraphClientCapabilitiesHeader,
		'x-kody-client-capabilities',
	)
	assert.deepEqual(packageGraphClientCapabilities.split(','), ['esm-modules'])
})
