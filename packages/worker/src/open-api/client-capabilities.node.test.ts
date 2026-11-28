import { expect, test } from 'vitest'
import {
	packageGraphClientCapabilities,
	packageGraphClientCapabilitiesHeader,
} from '../../../cli/src/local-package-graph.ts'
import {
	clientCapabilitiesHeader,
	readClientCapabilities,
	wasmModulesClientCapability,
} from './client-capabilities.ts'

test('readClientCapabilities parses the comma-separated header', () => {
	expect(
		readClientCapabilities(
			new Headers({
				[clientCapabilitiesHeader]: ' ESM-Modules, wasm-modules ,',
			}),
		),
	).toEqual(new Set(['esm-modules', wasmModulesClientCapability]))
	expect(readClientCapabilities(new Headers())).toEqual(new Set())
})

// The CLI must not claim Wasm until local execute can load it.
test('the CLI sends the capability header without wasm-modules', () => {
	expect(packageGraphClientCapabilitiesHeader).toBe(clientCapabilitiesHeader)
	expect(
		readClientCapabilities(
			new Headers({
				[packageGraphClientCapabilitiesHeader]: packageGraphClientCapabilities,
			}),
		).has(wasmModulesClientCapability),
	).toBe(false)
})
