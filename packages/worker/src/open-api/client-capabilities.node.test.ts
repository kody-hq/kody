import { expect, test } from 'vitest'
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
