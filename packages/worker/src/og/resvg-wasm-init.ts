// effect-edge: Promise memo initializer
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { initWasm } from '@resvg/resvg-wasm'
import { ogResvgWasm } from '#worker/og/og-resvg-wasm.ts'
import { isolateMemo } from '#worker/isolate-memo.ts'

/**
 * resvg wasm init, separate from `render.ts` on purpose: community icon
 * rendering only rasterizes SVG (no satori markup), and importing
 * `render.ts` for its init helper dragged satori + opentype into the static
 * module graph of every isolate. This module imports only `og-resvg-wasm`
 * (not `og-image-assets`) so yoga WASM and OG binary assets stay behind the
 * dynamic OG imports.
 */
const memoizedResvgWasm = isolateMemo(() =>
	runEdge(
		outbound('og.resvg-wasm-init.initWasm', () => initWasm(ogResvgWasm), {
			timeout: '30 seconds',
		}),
	),
)
export function ensureResvgWasmReady() {
	return legacy('isolateMemo.resvgWasm', memoizedResvgWasm)
}
