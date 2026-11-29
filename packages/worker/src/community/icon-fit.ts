import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
export const iconFitVersion = 2 as const
export const iconFitMaxDimension = 256
export const iconFitWebpQuality = 90
export const iconFitMetadataKey = 'iconFitVersion'
export const publicFittedIconCacheControl =
	'public, max-age=31536000, immutable'
export const iconFitOutputContentType = 'image/webp' as const

const maxFittedIconBytes = 2 * 1024 * 1024

export type FittedIconRaster = {
	bytes: Uint8Array
	contentType: typeof iconFitOutputContentType
}

export function iconFitCustomMetadata(
	extra?: Record<string, string>,
): Record<string, string> {
	return {
		...extra,
		[iconFitMetadataKey]: String(iconFitVersion),
	}
}

export function logoNeedsIconFit(
	metadata: Record<string, string> | undefined,
): boolean {
	return metadata?.[iconFitMetadataKey] !== String(iconFitVersion)
}

export function uint8ArrayToStream(
	bytes: Uint8Array,
): ReadableStream<Uint8Array> {
	const copy = new Uint8Array(bytes.byteLength)
	copy.set(bytes)
	return new Blob([copy]).stream()
}

export const fitIconRaster = Effect.fn('community.icon-fit.fitIconRaster')(
	function* (input: { images: ImagesBinding; bytes: Uint8Array }) {
		const result = yield* outbound(
			'community.icon-fit.fitIconRaster.output',
			() =>
				input.images
					.input(uint8ArrayToStream(input.bytes))
					.transform({
						width: iconFitMaxDimension,
						height: iconFitMaxDimension,
						fit: 'scale-down',
					})
					.output({
						format: iconFitOutputContentType,
						quality: iconFitWebpQuality,
						anim: false,
					}),
			{ timeout: '30 seconds' },
		)
		const contentType = result.contentType()
		if (contentType !== iconFitOutputContentType) {
			return yield* Effect.fail(
				new Error(
					`Icon fit produced ${contentType} instead of ${iconFitOutputContentType}.`,
				),
			)
		}
		const bytes = new Uint8Array(
			yield* outbound(
				'community.icon-fit.fitIconRaster.arrayBuffer',
				() => result.response().arrayBuffer(),
				{ timeout: '30 seconds' },
			),
		)
		if (bytes.byteLength === 0 || bytes.byteLength > maxFittedIconBytes) {
			return yield* Effect.fail(
				new Error(
					`Fitted icons must be between 1 byte and ${maxFittedIconBytes} bytes.`,
				),
			)
		}
		return {
			bytes,
			contentType: iconFitOutputContentType,
		} satisfies FittedIconRaster
	},
)

export const convertIconRasterToPng = Effect.fn(
	'community.icon-fit.convertIconRasterToPng',
)(function* (input: { images: ImagesBinding; bytes: Uint8Array }) {
	const result = yield* outbound(
		'community.icon-fit.convertIconRasterToPng.output',
		() =>
			input.images
				.input(uint8ArrayToStream(input.bytes))
				.output({ format: 'image/png', anim: false }),
		{ timeout: '30 seconds' },
	)
	if (result.contentType() !== 'image/png') {
		return yield* Effect.fail(
			new Error(
				`Icon PNG conversion produced ${result.contentType()} instead of image/png.`,
			),
		)
	}
	const bytes = new Uint8Array(
		yield* outbound(
			'community.icon-fit.convertIconRasterToPng.arrayBuffer',
			() => result.response().arrayBuffer(),
			{ timeout: '30 seconds' },
		),
	)
	if (bytes.byteLength === 0) {
		return yield* Effect.fail(
			new Error('Icon PNG conversion produced an empty image.'),
		)
	}
	return bytes
})
