/**
 * Pure crop/zoom helpers for the account avatar editor. Kept free of DOM
 * and framework imports so they can be unit tested directly.
 */

import { userAvatarMinDimension } from '#universal/user-avatar-limits.ts'

/** How far the user can zoom in relative to the cover (fit) scale. */
export const userAvatarCropMaxZoom = 4

export type AvatarCropRect = {
	sourceX: number
	sourceY: number
	sourceWidth: number
	sourceHeight: number
}

export type AvatarCropBounds = {
	imageWidth: number
	imageHeight: number
	viewportSize: number
}

export type AvatarCropTransform = {
	scale: number
	offsetX: number
	offsetY: number
}

type CropPoint = { x: number; y: number }

/** Compare the same pair on either side of a move, even after a finger lifts. */
export function avatarCropPointerDelta(
	pointers: ReadonlyMap<number, CropPoint>,
	id: number,
	next: CropPoint,
) {
	const previous = pointers.get(id)
	if (!previous) return null
	if (pointers.size === 1) {
		return {
			kind: 'pan' as const,
			dx: next.x - previous.x,
			dy: next.y - previous.y,
		}
	}
	const [first, second] = pointers
	if (!first || !second || (first[0] !== id && second[0] !== id)) return null
	const anchor = first[0] === id ? second[1] : first[1]
	const before = Math.hypot(previous.x - anchor.x, previous.y - anchor.y)
	if (!before) return null
	return {
		kind: 'pinch' as const,
		factor: Math.hypot(next.x - anchor.x, next.y - anchor.y) / before,
		x: (next.x + anchor.x) / 2,
		y: (next.y + anchor.y) / 2,
	}
}

export function coverScale(bounds: AvatarCropBounds): number {
	const shortest = Math.min(bounds.imageWidth, bounds.imageHeight)
	if (shortest <= 0 || bounds.viewportSize <= 0) return 1
	return bounds.viewportSize / shortest
}

export function maxScale(bounds: AvatarCropBounds): number {
	const cover = coverScale(bounds)
	if (bounds.viewportSize <= 0) return cover
	const minCropScale = bounds.viewportSize / userAvatarMinDimension
	return Math.max(cover, Math.min(cover * userAvatarCropMaxZoom, minCropScale))
}

export function initialCoverTransform(
	bounds: AvatarCropBounds,
): AvatarCropTransform {
	const scale = coverScale(bounds)
	return clampTransform(bounds, {
		scale,
		offsetX: (bounds.viewportSize - bounds.imageWidth * scale) / 2,
		offsetY: (bounds.viewportSize - bounds.imageHeight * scale) / 2,
	})
}

export function clampTransform(
	bounds: AvatarCropBounds,
	transform: AvatarCropTransform,
): AvatarCropTransform {
	const scale = clampNumber(
		transform.scale,
		coverScale(bounds),
		maxScale(bounds),
	)
	const minX = bounds.viewportSize - bounds.imageWidth * scale
	const minY = bounds.viewportSize - bounds.imageHeight * scale
	return {
		scale,
		offsetX: clampNumber(transform.offsetX, Math.min(0, minX), 0),
		offsetY: clampNumber(transform.offsetY, Math.min(0, minY), 0),
	}
}

export function panBy(
	bounds: AvatarCropBounds,
	transform: AvatarCropTransform,
	deltaX: number,
	deltaY: number,
): AvatarCropTransform {
	return clampTransform(bounds, {
		scale: transform.scale,
		offsetX: transform.offsetX + deltaX,
		offsetY: transform.offsetY + deltaY,
	})
}

export function zoomAtPoint(
	bounds: AvatarCropBounds,
	transform: AvatarCropTransform,
	nextScale: number,
	originX: number,
	originY: number,
): AvatarCropTransform {
	if (transform.scale <= 0) return initialCoverTransform(bounds)
	const imageX = (originX - transform.offsetX) / transform.scale
	const imageY = (originY - transform.offsetY) / transform.scale
	return clampTransform(bounds, {
		scale: nextScale,
		offsetX: originX - imageX * nextScale,
		offsetY: originY - imageY * nextScale,
	})
}

/**
 * Keep the same source crop when the on-screen viewport is measured or
 * rotates. Scale and offsets are multiplied by the viewport size ratio.
 */
export function resizeTransform(
	previous: AvatarCropBounds,
	next: AvatarCropBounds,
	transform: AvatarCropTransform,
): AvatarCropTransform {
	if (previous.viewportSize <= 0) return initialCoverTransform(next)
	const factor = next.viewportSize / previous.viewportSize
	return clampTransform(next, {
		scale: transform.scale * factor,
		offsetX: transform.offsetX * factor,
		offsetY: transform.offsetY * factor,
	})
}

export function cropRectFromTransform(
	bounds: AvatarCropBounds,
	transform: AvatarCropTransform,
): AvatarCropRect {
	const shortest = Math.min(bounds.imageWidth, bounds.imageHeight)
	const rawSize =
		transform.scale <= 0 ? shortest : bounds.viewportSize / transform.scale
	const size = clampNumber(
		Math.round(rawSize),
		Math.min(userAvatarMinDimension, shortest),
		shortest,
	)
	const sourceX = clampNumber(
		Math.round(-transform.offsetX / transform.scale),
		0,
		Math.max(0, bounds.imageWidth - size),
	)
	const sourceY = clampNumber(
		Math.round(-transform.offsetY / transform.scale),
		0,
		Math.max(0, bounds.imageHeight - size),
	)
	return {
		sourceX,
		sourceY,
		sourceWidth: size,
		sourceHeight: size,
	}
}

function clampNumber(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value))
}
