import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { initWasm } from '@resvg/resvg-wasm'
import { ogResvgWasm } from '#worker/og/og-resvg-wasm.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'

/**
 * resvg wasm init, separate from `render.ts` on purpose: community icon
 * rendering only rasterizes SVG (no satori markup), and importing
 * `render.ts` for its init helper dragged satori + opentype into the static
 * module graph of every isolate. This module imports only `og-resvg-wasm`
 * (not `og-image-assets`) so yoga WASM and OG binary assets stay behind the
 * dynamic OG imports.
 */
const resvgWasmCache = isolateCollection(
	new PromiseLruCache<void>({ ttlMs: Infinity, limit: 1 }),
)
export function ensureResvgWasmReady() {
	return resvgWasmCache.getOrCreate({
		cacheKey: 'value',
		create: () =>
			outbound('og.resvg-wasm-init.initWasm', () => initWasm(ogResvgWasm), {
				timeout: '30 seconds',
			}),
	})
}
