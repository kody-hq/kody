import * as Duration from 'effect/Duration'
import {
	outboundCause,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import type {
	WorkerLoaderModule,
	WorkerLoaderModules,
} from '#worker/worker-loader-types.ts'

/**
 * Hashing shared by the offloaded builder (CLI, execution context) and the
 * server, so a bundle built anywhere compares byte for byte. Pure Web Crypto:
 * this file also runs inside the builder outside the Worker.
 */

const encoder = new TextEncoder()

export const sha256Hex = Effect.fn('publish-offload.module-hashes.sha256Hex')(
	function* (bytes: Uint8Array | ArrayBuffer | string) {
		const data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes
		const digest = yield* outbound(
			'crypto.subtle.digest',
			() => crypto.subtle.digest('SHA-256', data as BufferSource),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		return Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, '0'),
		).join('')
	},
)

function prefixedBytes(kind: string, bytes: ArrayBuffer) {
	const prefix = encoder.encode(`${kind}\0`)
	const out = new Uint8Array(prefix.byteLength + bytes.byteLength)
	out.set(prefix, 0)
	out.set(new Uint8Array(bytes), prefix.byteLength)
	return out
}

/** The one representation a module is hashed and size-capped as. */
export function workerLoaderModuleBytes(module: WorkerLoaderModule) {
	if (typeof module === 'string') return encoder.encode(`js\0${module}`)
	if (typeof module.js === 'string') return encoder.encode(`js\0${module.js}`)
	if (typeof module.cjs === 'string')
		return encoder.encode(`cjs\0${module.cjs}`)
	if (typeof module.text === 'string') {
		return encoder.encode(`text\0${module.text}`)
	}
	if (module.json !== undefined) {
		return encoder.encode(`json\0${JSON.stringify(module.json)}`)
	}
	if (module.data instanceof ArrayBuffer) {
		return prefixedBytes('data', module.data)
	}
	if (module.wasm instanceof ArrayBuffer) {
		return prefixedBytes('wasm', module.wasm)
	}
	throw new Error('Unsupported worker loader module shape.')
}

export const hashWorkerLoaderModules = Effect.fn(
	'publish-offload.module-hashes.hashWorkerLoaderModules',
)(function* (modules: WorkerLoaderModules) {
	const entries = yield* Effect.forEach(
		Object.keys(modules).sort(),
		(path) =>
			Effect.gen(function* () {
				const hash = yield* sha256Hex(workerLoaderModuleBytes(modules[path]!))
				return [path, hash] as const
			}),
		{ concurrency: 'unbounded' },
	)
	return Object.fromEntries(entries) as Record<string, string>
})

export function workerLoaderModulesByteSize(modules: WorkerLoaderModules) {
	let total = 0
	for (const module of Object.values(modules)) {
		total += workerLoaderModuleBytes(module).byteLength
	}
	return total
}
