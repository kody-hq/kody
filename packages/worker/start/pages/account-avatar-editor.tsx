import { css, type TokenamiProperties } from '@tokenami/css'
import { useHotkeys } from '@tanstack/react-hotkeys'
import { appHotkeys } from '../commands/hotkeys.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { fieldDescriptionCss } from '#universal/styles/style-primitives.ts'
import { Button } from '../components/button.tsx'
import { uiState, uiContext, sendUiEvent } from '#client/ui-actor.ts'
import { useActor } from '@xstate/react'
import {
	avatarCropState,
	type AvatarCropState,
} from '#client/routes/avatar-crop-state.ts'

import { useCallback, useRef, useState } from 'react'
import { useResourceLifetime } from '../lib/primitives.ts'
import {
	avatarCropPointerDelta,
	clampTransform,
	coverScale,
	cropRectFromTransform,
	initialCoverTransform,
	maxScale,
	panBy,
	resizeTransform,
	zoomAtPoint,
	type AvatarCropBounds,
	type AvatarCropTransform,
} from '#client/avatar-crop.ts'
import {
	decodeAvatarImage,
	prepareDecodedAvatarImage,
	scaleToMaxDimension,
	type AvatarImageBitmap,
} from '#client/prepare-avatar-image.ts'
import {
	userAvatarMaxDimension,
	userAvatarMinDimension,
} from '#universal/user-avatar-limits.ts'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
const previewMaxDimension = 1600
const zoomStep = 1.15
const panStep = 16

export function AccountAvatarEditor({
	file,
	onCancel,
	onApply,
	onBusyChange,
}: {
	file: File
	onCancel: () => void
	onApply: (file: File) => void
	onBusyChange: (busy: boolean) => void
}) {
	const dialog = useRef<HTMLDialogElement>(null)
	const stage = useRef<HTMLDivElement>(null)
	const bitmap = useRef<AvatarImageBitmap | null>(null)
	const generation = useRef(0)
	const geometry = useRef<{
		viewportSize: number
		transform: AvatarCropTransform
	}>({ viewportSize: 280, transform: { scale: 1, offsetX: 0, offsetY: 0 } })
	const [transform, setTransform] = useState<AvatarCropTransform>({
		scale: 1,
		offsetX: 0,
		offsetY: 0,
	})
	const [viewportSize, setViewportSize] = useState(280)
	const [cropSnapshot, , cropActor] = useActor(avatarCropState)
	const crop = uiState<AvatarCropState>(cropSnapshot)
	const transitionCrop = useCallback(
		(event: Parameters<typeof cropActor.send>[0]) =>
			sendUiEvent(cropActor, event),
		[cropActor],
	)
	const getCrop = useCallback(
		() => uiState<AvatarCropState>(cropActor.getSnapshot()),
		[cropActor],
	)
	const status =
		crop.status === 'decode_error'
			? 'idle'
			: crop.status === 'prepare_error'
				? 'ready'
				: crop.status
	const error = 'error' in crop ? crop.error : null
	const previewUrl = 'previewUrl' in crop ? crop.previewUrl : null
	const imageSize =
		'imageSize' in crop ? crop.imageSize : { width: 0, height: 0 }
	const bounds = useCallback(
		(): AvatarCropBounds | null =>
			bitmap.current
				? {
						imageWidth: bitmap.current.width,
						imageHeight: bitmap.current.height,
						viewportSize: geometry.current.viewportSize,
					}
				: null,
		[],
	)
	const updateTransform = useCallback(
		(next: AvatarCropTransform) => {
			const box = bounds()
			const value = box ? clampTransform(box, next) : next
			geometry.current.transform = value
			setTransform(value)
		},
		[bounds],
	)
	const zoom = useCallback(
		(scale: number) => {
			const box = bounds()
			if (box)
				updateTransform(
					zoomAtPoint(
						box,
						geometry.current.transform,
						scale,
						box.viewportSize / 2,
						box.viewportSize / 2,
					),
				)
		},
		[bounds, updateTransform],
	)
	useResourceLifetime(() => {
		const generationRef = generation
		const ownGeneration = ++generationRef.current
		transitionCrop({
			...({
				type: 'DECODE',
				data: uiContext({ status: 'decoding' }).data,
			} as Parameters<typeof cropActor.send>[0]),
			requestId: ownGeneration,
		})
		let ownedBitmap: AvatarImageBitmap | null = null
		let ownedUrl: string | null = null
		const oldOverflow = document.body.style.overflow
		document.body.style.overflow = 'hidden'
		dialog.current?.showModal()
		void (async () => {
			try {
				const decoded = await decodeAvatarImage(file)
				ownedBitmap = decoded
				if (ownGeneration !== generationRef.current) {
					decoded.close?.()
					return
				}
				if (
					decoded.width < userAvatarMinDimension ||
					decoded.height < userAvatarMinDimension
				)
					throw new Error(
						`Avatars must be between ${userAvatarMinDimension}px and ${userAvatarMaxDimension}px on each side.`,
					)
				const url = await createPreviewObjectUrl(decoded, file)
				ownedUrl = url
				if (ownGeneration !== generationRef.current) {
					URL.revokeObjectURL(url)
					return
				}
				bitmap.current = decoded
				const viewport = stage.current?.clientWidth || 280
				geometry.current.viewportSize = viewport
				setViewportSize(viewport)
				updateTransform(
					initialCoverTransform({
						imageWidth: decoded.width,
						imageHeight: decoded.height,
						viewportSize: viewport,
					}),
				)
				transitionCrop({
					...({
						type: 'DECODE_OK',
						data: uiContext({
							status: 'ready',
							previewUrl: url,
							imageSize: { width: decoded.width, height: decoded.height },
						}).data,
					} as Parameters<typeof cropActor.send>[0]),
					requestId: ownGeneration,
				})
			} catch (caught) {
				if (ownGeneration !== generationRef.current) return
				transitionCrop({
					...({
						type: 'DECODE_ERROR',
						data: uiContext({
							status: 'decode_error',
							error:
								caught instanceof Error
									? caught.message
									: 'Could not read that image in the browser.',
						}).data,
					} as Parameters<typeof cropActor.send>[0]),
					requestId: ownGeneration,
				})
			}
		})()
		return () => {
			generationRef.current++
			bitmap.current = null
			ownedBitmap?.close?.()
			if (ownedUrl) URL.revokeObjectURL(ownedUrl)
			document.body.style.overflow = oldOverflow
		}
	}, [file, updateTransform, transitionCrop])
	useResourceLifetime(() => {
		const node = stage.current
		if (!node || status !== 'ready') return () => {}
		const pointers = new Map<number, { x: number; y: number }>()
		const observer = new ResizeObserver(() => {
			const box = bounds()
			const next = node.clientWidth
			if (!box || next <= 0 || next === box.viewportSize) return
			const value = resizeTransform(
				box,
				{ ...box, viewportSize: next },
				geometry.current.transform,
			)
			geometry.current.viewportSize = next
			setViewportSize(next)
			updateTransform(value)
		})
		observer.observe(node)
		const down = (event: PointerEvent) => {
			if (event.button !== 0) return
			event.preventDefault()
			node.setPointerCapture(event.pointerId)
			pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
		}
		const move = (event: PointerEvent) => {
			if (!pointers.has(event.pointerId)) return
			event.preventDefault()
			const next = { x: event.clientX, y: event.clientY }
			const delta = avatarCropPointerDelta(pointers, event.pointerId, next)
			pointers.set(event.pointerId, next)
			const box = bounds()
			if (!box || !delta) return
			if (delta.kind === 'pinch') {
				const rect = node.getBoundingClientRect()
				updateTransform(
					zoomAtPoint(
						box,
						geometry.current.transform,
						geometry.current.transform.scale * delta.factor,
						delta.x - rect.left,
						delta.y - rect.top,
					),
				)
			} else {
				updateTransform(
					panBy(box, geometry.current.transform, delta.dx, delta.dy),
				)
			}
		}
		const up = (event: PointerEvent) => {
			pointers.delete(event.pointerId)
		}
		const wheel = (event: WheelEvent) => {
			event.preventDefault()
			const box = bounds()
			if (!box) return
			const rect = node.getBoundingClientRect()
			updateTransform(
				zoomAtPoint(
					box,
					geometry.current.transform,
					geometry.current.transform.scale * Math.exp(-event.deltaY * 0.002),
					event.clientX - rect.left,
					event.clientY - rect.top,
				),
			)
		}
		node.addEventListener('pointerdown', down)
		node.addEventListener('pointermove', move)
		node.addEventListener('pointerup', up)
		node.addEventListener('pointercancel', up)
		node.addEventListener('wheel', wheel, { passive: false })
		return () => {
			observer.disconnect()
			node.removeEventListener('pointerdown', down)
			node.removeEventListener('pointermove', move)
			node.removeEventListener('pointerup', up)
			node.removeEventListener('pointercancel', up)
			node.removeEventListener('wheel', wheel)
		}
	}, [status, bounds, updateTransform])
	function close() {
		if (getCrop().status === 'applying') return
		dialog.current?.close()
		onCancel()
	}
	async function apply() {
		const box = bounds()
		const image = bitmap.current
		const current = getCrop()
		if (
			!file ||
			!box ||
			!image ||
			(current.status !== 'ready' && current.status !== 'prepare_error')
		)
			return
		const ownGeneration = generation.current
		if (
			!transitionCrop({
				...({
					type: 'APPLY',
					data: uiContext({
						status: 'applying',
						previewUrl: current.previewUrl,
						imageSize: current.imageSize,
					}).data,
				} as Parameters<typeof cropActor.send>[0]),
				requestId: ownGeneration,
			})
		)
			return
		onBusyChange(true)
		try {
			const prepared = await prepareDecodedAvatarImage(
				file,
				image,
				undefined,
				cropRectFromTransform(box, geometry.current.transform),
			)
			if (ownGeneration !== generation.current) return
			dialog.current?.close()
			onApply(prepared)
		} catch (caught) {
			if (ownGeneration !== generation.current) return
			transitionCrop({
				...({
					type: 'PREPARE_ERROR',
					data: uiContext({
						status: 'prepare_error',
						previewUrl: current.previewUrl,
						imageSize: current.imageSize,
						error:
							caught instanceof Error
								? caught.message
								: 'Unable to prepare that avatar.',
					}).data,
				} as Parameters<typeof cropActor.send>[0]),
				requestId: ownGeneration,
			})
			onBusyChange(false)
		}
	}
	const box = imageSize.width
		? {
				imageWidth: imageSize.width,
				imageHeight: imageSize.height,
				viewportSize,
			}
		: null
	const cover = box ? coverScale(box) : 1
	const maximum = box ? maxScale(box) : 1
	const canZoom = maximum - cover > 0.001
	const busy = status === 'decoding' || status === 'applying'
	function pan(x: number, y: number) {
		const current = bounds()
		if (current)
			updateTransform(panBy(current, geometry.current.transform, x, y))
	}
	useHotkeys(
		[
			{ hotkey: appHotkeys['avatar.panLeft'], callback: () => pan(panStep, 0) },
			{
				hotkey: appHotkeys['avatar.panRight'],
				callback: () => pan(-panStep, 0),
			},
			{ hotkey: appHotkeys['avatar.panUp'], callback: () => pan(0, panStep) },
			{
				hotkey: appHotkeys['avatar.panDown'],
				callback: () => pan(0, -panStep),
			},
			{
				hotkey: appHotkeys['avatar.zoomIn'],
				callback: () => zoom(transform.scale * zoomStep),
			},
			{
				hotkey: appHotkeys['avatar.zoomInEquals'],
				callback: () => zoom(transform.scale * zoomStep),
			},
			{
				hotkey: appHotkeys['avatar.zoomOut'],
				callback: () => zoom(transform.scale / zoomStep),
			},
			{
				hotkey: appHotkeys['avatar.zoomOutUnderscore'],
				callback: () => zoom(transform.scale / zoomStep),
			},
		],
		// The zoom slider keeps its own arrow keys.
		{ target: dialog, enabled: status === 'ready' },
	)
	return (
		// oxlint-disable-next-line kody-custom/no-raw-dialog -- crop editor captures arrow and zoom keys on the dialog itself.
		<dialog
			aria-busy={busy}
			ref={dialog}
			aria-labelledby="avatar-editor-title"
			data-testid="account-avatar-editor"
			{...css(editorDialogCss)}
			onCancel={(event) => {
				event.preventDefault()
				close()
			}}
		>
			<ShortcutContext id="avatar" />
			<div {...css(editorShellCss)}>
				<div {...css(editorCopyCss)}>
					<h3 id="avatar-editor-title" {...css(editorTitleCss)}>
						Crop your avatar
					</h3>
					<p {...css(fieldDescriptionCss)}>
						Drag to reposition. Pinch, scroll, or use the slider to zoom. The
						circle is how your avatar will look.
					</p>
				</div>
				{status === 'decoding' ? (
					<p {...css(fieldDescriptionCss)}>Reading photo…</p>
				) : null}
				{status === 'ready' && previewUrl ? (
					<div
						ref={stage}
						data-testid="account-avatar-editor-stage"
						role="img"
						aria-label="Avatar crop preview"
						{...css(editorStageCss)}
					>
						<img
							src={previewUrl}
							alt=""
							draggable={false}
							{...css(editorImageCss, {
								'--width': `${imageSize.width * transform.scale}px`,
								'--height': `${imageSize.height * transform.scale}px`,
								'--transform': `translate(${transform.offsetX}px, ${transform.offsetY}px)`,
							})}
						/>
						<div {...css(editorCircleMaskCss)} />
					</div>
				) : null}
				{status === 'ready' ? (
					<div {...css(editorZoomRowCss)}>
						<Button
							type="button"
							aria-label="Zoom out"
							disabled={!canZoom || transform.scale <= cover}
							variant="secondary"
							{...css(editorZoomButtonCss)}
							onClick={() => zoom(transform.scale / zoomStep)}
						>
							−
						</Button>
						<input
							type="range"
							min={cover}
							max={maximum}
							step="any"
							value={transform.scale}
							disabled={!canZoom}
							aria-label="Zoom"
							data-testid="account-avatar-editor-zoom"
							{...css(editorZoomSliderCss)}
							onChange={(event) => zoom(Number(event.currentTarget.value))}
						/>
						<Button
							type="button"
							aria-label="Zoom in"
							disabled={!canZoom || transform.scale >= maximum}
							variant="secondary"
							{...css(editorZoomButtonCss)}
							onClick={() => zoom(transform.scale * zoomStep)}
						>
							+
						</Button>
					</div>
				) : null}
				{error ? (
					<p
						role="alert"
						{...css({
							'--margin': 0,
							'--color': colors.error,
							'--font-size': typography.fontSize.sm,
						})}
					>
						{error}
					</p>
				) : null}
				<div {...css(editorActionsCss)}>
					<Button
						type="button"
						disabled={status === 'applying'}
						variant="secondary"
						{...css(editorGhostButtonCss)}
						onClick={close}
					>
						Cancel
					</Button>
					<Button
						type="button"
						disabled={busy || status !== 'ready'}
						variant="primary"
						{...css(editorApplyButtonCss)}
						onClick={() => void apply()}
					>
						{status === 'applying' ? 'Preparing…' : 'Use photo'}
					</Button>
				</div>
			</div>
		</dialog>
	)
}

async function createPreviewObjectUrl(
	bitmap: AvatarImageBitmap,
	file: File,
): Promise<string> {
	try {
		const scaled = scaleToMaxDimension(
			bitmap.width,
			bitmap.height,
			previewMaxDimension,
		)
		const canvas = document.createElement('canvas')
		canvas.width = scaled.width
		canvas.height = scaled.height
		const context = canvas.getContext('2d')
		if (!context)
			throw new Error('Unable to convert that image in the browser.')
		context.drawImage(
			bitmap as CanvasImageSource,
			0,
			0,
			bitmap.width,
			bitmap.height,
			0,
			0,
			scaled.width,
			scaled.height,
		)
		const blob = await new Promise<Blob | null>((resolve, reject) => {
			try {
				canvas.toBlob(resolve, 'image/jpeg', 0.82)
			} catch (caught) {
				reject(caught)
			}
		})
		if (!blob) throw new Error('Unable to convert that image in the browser.')
		return URL.createObjectURL(blob)
	} catch {
		return URL.createObjectURL(file)
	}
}

const editorDialogCss: TokenamiProperties = {
	'--width': 'min(28rem, calc(100vw - 1.5rem))',
	'--max-width': '100vw',
	'--max-height': '100dvh',
	'--margin': 'auto',
	'--padding': 0,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.lg,
	'--box-shadow': shadows.md,
	'--background-color': colors.surface,
	'--color': colors.text,
	'--overflow': 'auto',
	'--overscroll-behavior': 'contain',
	'--backdrop_background-color': 'oklch(0 0 0 / 0.55)',
	'--mobile_width': '100vw',
	'--mobile_height': '100dvh',
	'--mobile_max-height': '100dvh',
	'--mobile_margin': 0,
	'--mobile_border': 'none',
	'--mobile_border-radius': '0',
}

const editorShellCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.md,
	'--min-height': '0',
	'--padding': spacing.lg,
	'--padding-bottom': `max(${spacing.lg}, env(safe-area-inset-bottom))`,
	'--padding-left': `max(${spacing.md}, env(safe-area-inset-left))`,
	'--padding-right': `max(${spacing.md}, env(safe-area-inset-right))`,
	'--mobile_min-height': '100dvh',
	'--mobile_grid-template-rows': 'auto auto 1fr auto auto',
	'--mobile_align-content': 'start',
}

const editorCopyCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.sm,
}

const editorTitleCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': '1.2rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.014em',
	'--line-height': 1.2,
}

const editorStageCss: TokenamiProperties = {
	'--position': 'relative',
	'--width': 'min(22rem, 100%)',
	'--aspect-ratio': '1',
	'--margin-inline': 'auto',
	'--overflow': 'hidden',
	'--border-radius': radius.md,
	'--background-color': colors.background,
	'--touch-action': 'none',
	'--cursor': 'grab',
	'--user-select': 'none',
	'--outline': 'none',
	'--focus-visible_box-shadow': `0 0 0 3px ${colors.primarySoft}`,
	'--mobile_width': 'min(22rem, calc(100vw - 2rem))',
	'--mobile_max-height': 'min(22rem, calc(100dvh - 16rem))',
}

const editorImageCss: TokenamiProperties = {
	'--position': 'absolute',
	'--top': '0',
	'--left': '0',
	'--max-width': 'none',
	'--max-height': 'none',
	'--pointer-events': 'none',
	'--user-select': 'none',
}

const editorCircleMaskCss: TokenamiProperties = {
	'--position': 'absolute',
	'--inset': '0',
	'--border-radius': '50%',
	'--border': `2px solid ${colors.onPrimary}`,
	'--box-shadow': `0 0 0 999px color-mix(in srgb, ${colors.background} 58%, transparent)`,
	'--pointer-events': 'none',
}

const editorZoomRowCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'auto 1fr auto',
	'--align-items': 'center',
	'--gap': spacing.sm,
}

const editorZoomButtonCss = {
	'--min-width': '2.75rem',
	'--min-height': '2.75rem',
	'--padding': 0,
	'--font-size': '1.25rem',
	'--line-height': 1,
	'--touch-action': 'manipulation',
}

const editorZoomSliderCss: TokenamiProperties = {
	'--width': '100%',
	'--height': '2.75rem',
	'--margin': 0,
	'--accent-color': colors.primary,
	'--touch-action': 'none',
	'--{&::-webkit-slider-thumb}_width': '1.5rem',
	'--{&::-webkit-slider-thumb}_height': '1.5rem',
	'--{&::-moz-range-thumb}_width': '1.5rem',
	'--{&::-moz-range-thumb}_height': '1.5rem',
}

const editorActionsCss: TokenamiProperties = {
	'--display': 'flex',
	'--justify-content': 'flex-end',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
	'--mobile_display': 'grid',
	'--mobile_grid-template-columns': '1fr 1fr',
	'--mobile_position': 'sticky',
	'--mobile_bottom': '0',
	'--mobile_padding-top': spacing.sm,
	'--mobile_background-color': colors.surface,
}

const editorGhostButtonCss = {
	'--touch-action': 'manipulation',
	'--mobile_min-height': '2.75rem',
	'--mobile_width': '100%',
}

const editorApplyButtonCss = {
	'--touch-action': 'manipulation',
	'--mobile_min-height': '2.75rem',
	'--mobile_width': '100%',
}
