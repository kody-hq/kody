/**
 * `x-kody-client-capabilities`: comma-separated module kinds an HTTP client
 * (the Kody CLI) can load from a package graph. Absent means a client from
 * before the header, which loads ES modules only.
 *
 * Remove when: the oldest supported @kodycodes/cli sends this header, so a
 * missing header can be rejected instead of read as ES modules only.
 */
export const clientCapabilitiesHeader = 'x-kody-client-capabilities'

export const wasmModulesClientCapability = 'wasm-modules'

export function readClientCapabilities(headers: Headers): ReadonlySet<string> {
	const raw = headers.get(clientCapabilitiesHeader) ?? ''
	return new Set(
		raw
			.split(',')
			.map((value) => value.trim().toLowerCase())
			.filter(Boolean),
	)
}
