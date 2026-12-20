import { css } from '@tokenami/css'
import { documentTextStyle } from '../components/field-control-styles.ts'
import { Textarea } from '../components/input.tsx'
import { Button, getButtonCss } from '../components/button.tsx'
import { htmlPreviewMaxBytes } from '#universal/html-preview.ts'
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuTrigger,
} from '../components/menu.tsx'
import { useId, useRef, useState } from 'react'
import {
	maxSlideTextBoxes,
	nativeSlideLayoutStyle as style,
	nativeSlideColors,
	type SlideLayoutContent,
	slideShapeColor,
	slideTextAlignments,
	slideTextSizes,
	type SlideTextBox,
	type SlideTextOffset,
	type SlideTextSlot,
} from '#universal/presentation-slide-layouts.ts'
import { spacing, colors, radius } from '#universal/styles/tokens.ts'
import { Combobox } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'

const restingOffset: SlideTextOffset = { x: 0, y: 0 }
const arrowOffsets = {
	ArrowLeft: { x: -1, y: 0 },
	ArrowRight: { x: 1, y: 0 },
	ArrowUp: { x: 0, y: -1 },
	ArrowDown: { x: 0, y: 1 },
}

function slideMoveBounds(box: HTMLElement | null) {
	const stage = box?.closest('[data-slide-canvas]')?.getBoundingClientRect()
	const field = box?.getBoundingClientRect()
	if (!stage?.width || !stage.height || !field) return
	return {
		left: ((stage.left - field.left) / stage.width) * 100,
		right: (Math.max(0, stage.right - field.right) / stage.width) * 100,
		top: ((stage.top - field.top) / stage.height) * 100,
		bottom:
			(Math.max(
				0,
				stage.bottom -
					(box?.hasAttribute('data-fixed-height')
						? field.bottom
						: Math.min(field.bottom, field.top + 24)),
			) /
				stage.height) *
			100,
		centerX: stage.left + stage.width / 2 - (field.left + field.width / 2),
		centerY: stage.top + stage.height / 2 - (field.top + field.height / 2),
		edgesX: [stage.left - field.left, stage.right - field.right],
		edgesY: [stage.top - field.top, stage.bottom - field.bottom],
		width: stage.width,
		height: stage.height,
	}
}

function snapSlideOffset(value: number, guides: Array<number>) {
	let guideIndex: number | undefined
	let distance = 6
	for (const [index, guide] of guides.entries()) {
		const gap = Math.abs(value - guide)
		if (gap > distance) continue
		distance = gap
		guideIndex = index
	}
	return guideIndex === undefined
		? { offset: value }
		: { offset: guides[guideIndex]!, position: guideIndex * 50 }
}

type SlideGuides = { x?: number; y?: number }

function SlideField({
	label,
	value,
	onChange,
	title = false,
	offset = restingOffset,
	onMove,
	onGuides,
	onRemove,
	onSelect,
	selected,
	objectIndex,
	shape,
	image,
}: {
	label: string
	value: string
	onChange: (value: string) => void
	title?: boolean
	offset?: SlideTextOffset
	onMove: (offset: SlideTextOffset, height?: number) => void
	onGuides: (guides?: SlideGuides) => void
	onRemove?: () => void
	onSelect?: (extend?: boolean) => void
	selected?: boolean
	objectIndex?: number
	shape?: SlideTextBox['shape']
	image?: SlideTextBox['image']
}) {
	const height = shape?.height ?? image?.height
	const fixedHeight = height !== undefined
	const field = useRef<HTMLDivElement>(null)
	const drag = useRef<
		| {
				id: number
				x: number
				y: number
				origin: SlideTextOffset
				bounds: NonNullable<ReturnType<typeof slideMoveBounds>>
		  }
		| undefined
	>(undefined)
	const resize = useRef<
		| ({ id: number; x: number; y: number } & NonNullable<
				ReturnType<typeof measureSize>
		  >)
		| undefined
	>(undefined)
	function finishMove() {
		if (!drag.current) return
		drag.current = undefined
		onGuides()
	}
	function measureSize() {
		const box = field.current?.getBoundingClientRect()
		const stage = field.current
			?.closest('[data-slide-canvas]')
			?.getBoundingClientRect()
		if (!box || !stage?.width || !stage.height) return
		const scaleX = 100 / stage.width
		const scaleY = 100 / stage.height
		return {
			width: box.width * scaleX,
			height: box.height * scaleY,
			maxWidth: (stage.right - box.left) * scaleX,
			maxHeight: (stage.bottom - box.top) * scaleY,
			scaleX,
			scaleY,
		}
	}
	function resizeBy(
		start: NonNullable<ReturnType<typeof measureSize>>,
		x: number,
		y: number,
	) {
		const clamp = (value: number, max: number) =>
			Math.round(Math.min(100, Math.max(5, Math.min(max, value))) * 10) / 10
		onMove(
			{ ...offset, width: clamp(start.width + x, start.maxWidth) },
			fixedHeight ? clamp(start.height + y, start.maxHeight) : undefined,
		)
	}
	function move(
		origin: SlideTextOffset,
		delta: SlideTextOffset,
		bounds: NonNullable<ReturnType<typeof slideMoveBounds>>,
	) {
		const round = (value: number) =>
			Math.round(Math.min(100, Math.max(-100, value)) * 10) / 10
		onMove({
			...origin,
			x: round(
				origin.x + Math.max(bounds.left, Math.min(bounds.right, delta.x)),
			),
			y: round(
				origin.y + Math.max(bounds.top, Math.min(bounds.bottom, delta.y)),
			),
		})
	}
	return (
		<div
			ref={field}
			tabIndex={fixedHeight ? 0 : undefined}
			role={fixedHeight ? 'group' : undefined}
			aria-label={fixedHeight ? label : undefined}
			onFocus={() => onSelect?.()}
			onPointerDown={(event) => {
				const extend = objectIndex !== undefined && event.shiftKey
				if (extend) event.preventDefault()
				onSelect?.(extend)
			}}
			data-slide-object={objectIndex}
			data-shape={shape?.kind}
			data-fixed-height={fixedHeight || undefined}
			{...css({
				'--position': onRemove ? 'absolute' : 'relative',
				'--isolation': onRemove ? 'isolate' : undefined,
				'--left': offset.x + 'cqw',
				'--top': offset.y + 'cqh',
				'--width':
					offset.width === undefined ? undefined : offset.width + 'cqw',
				'--height': fixedHeight ? height + 'cqh' : undefined,
				'--background': shape ? (shape.fill ?? slideShapeColor) : undefined,
				'--outline': selected ? '1px solid ' + colors.primary : undefined,
				'--border-radius': shape?.kind === 'ellipse' ? '50%' : undefined,
				'--{&:hover>button,&:focus-within>button}_opacity': 1,
				'--min-width': '0',
				'--color': title
					? 'var(---slide-title-color)'
					: 'var(---slide-body-color)',
				'--font-size':
					((title ? style.titleSize : style.bodySize) * (offset.size ?? 100)) /
						100 +
					'cqw',
				'--text-align': offset.align,
				'--line-height': title ? style.titleLineHeight : style.bodyLineHeight,
				'--font-weight': title ? 700 : 400,
				'--white-space': 'pre-wrap',
				'--overflow-wrap': 'anywhere',
			})}
		>
			<Button
				variant="ghost"
				type="button"
				aria-label={'Move ' + label}
				title={'Move ' + label + ' (hold Alt or Option to disable snapping)'}
				{...css({
					'--position': 'absolute',
					'--right': '0',
					'--bottom': '100%',
					'--z-index': 1,
					'--opacity': 0,
					'--cursor': 'grab',
					'--touch-action': 'none',
					'--background': style.background,
					'--color': style.titleColor,
					'--border': '1px solid #ffffff56',
					'--border-radius': radius.sm,
					'--font-size': '13px',
					'--line-height': 1,
					'--padding': `calc(${spacing.xs} * 3 / 4)`,
					'--no-hover_opacity': 1,
					'--active_cursor': 'grabbing',
				})}
				onPointerDown={(event) => {
					if (event.button !== 0) return
					const bounds = slideMoveBounds(field.current)
					if (!bounds) return
					event.currentTarget.setPointerCapture(event.pointerId)
					drag.current = {
						id: event.pointerId,
						x: event.clientX,
						y: event.clientY,
						origin: offset,
						bounds,
					}
				}}
				onPointerMove={(event) => {
					const start = drag.current
					if (!start || start.id !== event.pointerId) return
					const { bounds } = start
					const x = event.clientX - start.x
					const y = event.clientY - start.y
					const horizontal = snapSlideOffset(
						x,
						event.altKey
							? []
							: [bounds.edgesX[0]!, bounds.centerX, bounds.edgesX[1]!],
					)
					const vertical = snapSlideOffset(
						y,
						event.altKey
							? []
							: [bounds.edgesY[0]!, bounds.centerY, bounds.edgesY[1]!],
					)
					onGuides({ x: horizontal.position, y: vertical.position })
					move(
						start.origin,
						{
							x: (horizontal.offset / bounds.width) * 100,
							y: (vertical.offset / bounds.height) * 100,
						},
						bounds,
					)
				}}
				onPointerUp={finishMove}
				onPointerCancel={finishMove}
				onLostPointerCapture={finishMove}
				onKeyDown={(event) => {
					const delta = arrowOffsets[event.key as keyof typeof arrowOffsets]
					const bounds = slideMoveBounds(field.current)
					if (!delta || !bounds) return
					event.preventDefault()
					const step = event.shiftKey ? 5 : 1
					move(offset, { x: delta.x * step, y: delta.y * step }, bounds)
				}}
			>
				<span aria-hidden="true">✥</span>
			</Button>
			<Button
				variant="ghost"
				type="button"
				aria-label={'Resize ' + label}
				title={'Resize ' + label}
				{...css({
					'--position': 'absolute',
					'--left': '100%',
					'--top': fixedHeight ? undefined : '0',
					'--bottom': fixedHeight ? '0' : undefined,
					'--z-index': 1,
					'--opacity': 0,
					'--cursor': fixedHeight ? 'nwse-resize' : 'ew-resize',
					'--touch-action': 'none',
					'--background': style.background,
					'--color': style.titleColor,
					'--border': '1px solid #ffffff56',
					'--border-radius': radius.sm,
					'--font-size': '13px',
					'--line-height': 1,
					'--padding': `calc(${spacing.xs} * 3 / 4)`,
					'--no-hover_opacity': 1,
				})}
				onPointerDown={(event) => {
					if (event.button !== 0) return
					const dimensions = measureSize()
					if (!dimensions) return
					event.currentTarget.setPointerCapture(event.pointerId)
					resize.current = {
						...dimensions,
						id: event.pointerId,
						x: event.clientX,
						y: event.clientY,
					}
				}}
				onPointerMove={(event) => {
					const start = resize.current
					if (start?.id !== event.pointerId) return
					resizeBy(
						start,
						(event.clientX - start.x) * start.scaleX,
						(event.clientY - start.y) * start.scaleY,
					)
				}}
				onLostPointerCapture={() => {
					resize.current = undefined
				}}
				onKeyDown={(event) => {
					const delta = arrowOffsets[event.key as keyof typeof arrowOffsets]
					if (!delta || (!fixedHeight && !delta.x)) return
					const dimensions = measureSize()
					if (!dimensions) return
					event.preventDefault()
					const step = event.shiftKey ? 5 : 1
					resizeBy(dimensions, delta.x * step, delta.y * step)
				}}
			>
				<span aria-hidden="true">{fixedHeight ? '↘' : '↔'}</span>
			</Button>
			{onRemove && (
				<Button
					variant="ghost"
					type="button"
					aria-label={'Remove ' + label}
					title={'Remove ' + label}
					{...css({
						'--position': 'absolute',
						'--bottom': '100%',
						'--left': '0',
						'--z-index': 1,
						'--opacity': 0,
						'--background': style.background,
						'--color': style.titleColor,
						'--border': '1px solid #ffffff56',
						'--border-radius': radius.sm,
						'--font-size': '13px',
						'--line-height': 1,
						'--padding': `calc(${spacing.xs} * 3 / 4)`,
						'--no-hover_opacity': 1,
					})}
					onClick={onRemove}
				>
					<span aria-hidden="true">×</span>
				</Button>
			)}
			{image && (
				<img
					alt={value}
					src={image.data}
					draggable={false}
					{...css({
						'--display': 'block',
						'--width': '100%',
						'--height': '100%',
					})}
				/>
			)}
			{!fixedHeight && (
				<>
					<div aria-hidden="true" {...css({ '--visibility': 'hidden' })}>
						{value || label}
						{'\u200b'}
					</div>
					<Textarea
						aria-label={label}
						placeholder={label}
						value={value}
						rows={1}
						maxLength={title ? 200 : 3000}
						onChange={(event) =>
							onChange(
								title
									? event.target.value.replace(/[\r\n]+/g, ' ')
									: event.target.value,
							)
						}
						{...css(
							{
								'--position': 'absolute',
								'--inset': '0',
								'--width': '100%',
								'--height': '100%',
								'--box-sizing': 'border-box',
								'--resize': 'none',
								'--border': '0',
								'--padding': 0,
								'--margin': 0,
								'--box-shadow': 'none',
								'--border-radius': radius.sm,
								'--outline':
									'1px dashed color-mix(in srgb, currentColor 35%, transparent)',
								'--background': 'transparent',
								'--color': 'currentColor',
								'--white-space': 'pre-wrap',
								'--overflow-wrap': 'anywhere',
								'--placeholder_color': 'var(---slide-body-color)',
								'--placeholder_opacity': 0.7,
								'--focus-visible_outline': '2px solid ' + colors.primary,
							},
							documentTextStyle,
						)}
					/>
				</>
			)}
		</div>
	)
}

export function PresentationLayoutEditor({
	label,
	aspectRatio,
	initial,
	editing,
	onSave,
	onClose,
}: {
	label: string
	aspectRatio: number
	initial: SlideLayoutContent
	editing: boolean
	onSave: (content: SlideLayoutContent) => string | undefined
	onClose: () => void
}) {
	const menuContainer = useRef<HTMLDivElement>(null)
	const slideCanvas = useRef<HTMLDivElement>(null)
	const imageInput = useRef<HTMLInputElement>(null)
	const [loadingImage, setLoadingImage] = useState(false)
	const [draft, setDraft] = useState(initial)
	const [error, setError] = useState<string>()
	const [selection, setSelection] = useState<
		SlideTextSlot | number | Array<number>
	>()
	const [guides, setGuides] = useState<SlideGuides>()
	const textSizeId = useId()
	function moveField(slot: SlideTextSlot, offset: SlideTextOffset) {
		setDraft((current) => ({
			...current,
			offsets: { ...current.offsets, [slot]: offset },
		}))
	}

	function updateTextBox(index: number, changes: Partial<SlideTextBox>) {
		setDraft((current) => ({
			...current,
			textBoxes: current.textBoxes?.map((box, position) =>
				index === position ? { ...box, ...changes } : box,
			),
		}))
	}
	const textBoxes = draft.textBoxes ?? []
	const selectedIndex = typeof selection === 'number' ? selection : undefined
	const selectedObjects = Array.isArray(selection)
		? selection
		: selectedIndex === undefined
			? []
			: [selectedIndex]
	const selectedSlot = typeof selection === 'string' ? selection : undefined
	const selected =
		selectedIndex === undefined ? undefined : textBoxes[selectedIndex]
	const selectedText =
		selectedSlot !== undefined
			? (draft.offsets?.[selectedSlot] ?? restingOffset)
			: selected && !selected.shape && !selected.image
				? selected
				: undefined

	function selectObject(index: number, extend = false) {
		if (!extend) {
			setSelection(index)
			return
		}
		const next = selectedObjects.includes(index)
			? selectedObjects.filter((selected) => selected !== index)
			: [...selectedObjects, index]
		setSelection(next.length <= 1 ? next[0] : next)
	}

	function arrangeObjects(
		axis: 'x' | 'y',
		alignment: 0 | 0.5 | 1 | 'distribute',
	) {
		const canvas = slideCanvas.current
		const bounds = canvas?.getBoundingClientRect()
		if (!canvas || !bounds?.width || !bounds.height) return
		const horizontal = axis === 'x'
		const scale = 100 / (horizontal ? bounds.width : bounds.height)
		const objects = selectedObjects
			.flatMap((index) => {
				const element = canvas.querySelector(`[data-slide-object="${index}"]`)
				const box = textBoxes[index]
				if (!element || !box) return []
				const rect = element.getBoundingClientRect()
				return [
					{
						index,
						position: box[axis],
						size: (horizontal ? rect.width : rect.height) * scale,
					},
				]
			})
			.sort(
				(left, right) =>
					left.position - right.position || left.index - right.index,
			)
		if (!objects.length || (alignment === 'distribute' && objects.length < 3))
			return
		const start = objects.length === 1 ? 0 : objects[0]!.position
		const end =
			objects.length === 1
				? 100
				: Math.max(...objects.map(({ position, size }) => position + size))
		const gap =
			(end - start - objects.reduce((sum, object) => sum + object.size, 0)) /
			Math.max(1, objects.length - 1)
		let cursor = start
		const positions = new Map<number, number>()
		for (const object of objects) {
			const position =
				alignment === 'distribute'
					? cursor
					: start + (end - start - object.size) * alignment
			positions.set(
				object.index,
				Math.round(Math.max(0, Math.min(100 - object.size, position)) * 10) /
					10,
			)
			cursor += object.size + gap
		}
		setDraft((current) => ({
			...current,
			textBoxes: current.textBoxes?.map((box, index) =>
				positions.has(index) ? { ...box, [axis]: positions.get(index)! } : box,
			),
		}))
	}

	function formatText(changes: Pick<SlideTextOffset, 'size' | 'align'>) {
		if (selectedSlot !== undefined && selectedText)
			moveField(selectedSlot, { ...selectedText, ...changes })
		else if (selectedIndex !== undefined) updateTextBox(selectedIndex, changes)
	}

	function moveLayer(delta: number) {
		if (selectedIndex === undefined || !selected) return
		const next = selectedIndex + delta
		const neighbor = textBoxes[next]
		if (!neighbor) return
		const reordered = [...textBoxes]
		reordered[selectedIndex] = neighbor
		reordered[next] = selected
		setDraft((current) => ({ ...current, textBoxes: reordered }))
		setSelection(next)
	}

	function addObject(kind?: NonNullable<SlideTextBox['shape']>['kind']) {
		setDraft((current) => ({
			...current,
			textBoxes: [
				...(current.textBoxes ?? []),
				{
					text: '',
					x: kind ? 52 : 8,
					y: Math.min(80, 60 + (current.textBoxes?.length ?? 0) * 5),
					width: kind ? 20 : 35,
					...(kind && { shape: { kind, height: 14 } }),
				},
			],
		}))
	}

	async function addImage(file: File) {
		setLoadingImage(true)
		setError(undefined)
		try {
			if (file.type !== 'image/png' && file.type !== 'image/jpeg')
				throw new Error('Choose a PNG or JPEG image.')
			const bitmap = await createImageBitmap(file)
			try {
				const canvas = document.createElement('canvas')
				const context = canvas.getContext('2d')
				if (!context) throw new Error('Could not open this image.')
				const ratio = bitmap.width / bitmap.height
				let data = ''
				for (const size of [960, 720, 540, 400, 300, 225, 160]) {
					const scale = Math.min(
						1,
						size / Math.max(bitmap.width, bitmap.height),
					)
					canvas.width = Math.max(1, Math.round(bitmap.width * scale))
					canvas.height = Math.max(1, Math.round(bitmap.height * scale))
					context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
					data = canvas.toDataURL(file.type, 0.82)
					if (data.length <= htmlPreviewMaxBytes * 0.7) break
				}
				if (
					!data ||
					data === 'data:,' ||
					data.length > htmlPreviewMaxBytes * 0.7
				)
					throw new Error(
						'This image is too large for the slide. Choose a smaller image.',
					)
				const width = Math.min(45, (50 * ratio) / aspectRatio)
				const height = (width * aspectRatio) / ratio
				setDraft((current) => {
					const boxes = current.textBoxes ?? []
					if (boxes.length >= maxSlideTextBoxes) return current
					return {
						...current,
						textBoxes: [
							...boxes,
							{
								text: file.name.slice(0, 3000),
								x: 50 - Math.max(5, width) / 2,
								y: 75 - Math.max(5, height) / 2,
								width: Math.max(5, width),
								image: { data, height: Math.max(5, height) },
							},
						],
					}
				})
			} finally {
				bitmap.close()
			}
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not open this image.',
			)
		} finally {
			setLoadingImage(false)
		}
	}

	const palette = nativeSlideColors(draft.background)
	const centered = draft.layout === 'title'
	const columns = draft.layout === 'two-column'
	return (
		<ModalDialog label={label} width={960} onClose={onClose}>
			<form
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
				onSubmit={(event) => {
					event.preventDefault()
					if (!draft.title.trim() || loadingImage) return
					setError(
						onSave({
							...draft,
							title: draft.title.trim(),
							textBoxes: textBoxes.filter(
								(box) => box.shape || box.image || box.text.trim(),
							),
						}),
					)
				}}
			>
				<label
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--justify-self': 'start',
						'--gap': `calc(${spacing.xs} * 6 / 4)`,
					})}
				>
					Slide background
					<input
						type="color"
						value={palette.background}
						onChange={(event) => {
							const background = event.target.value.toLowerCase()
							setDraft((current) => ({
								...current,
								background:
									background === style.background ? undefined : background,
							}))
						}}
					/>
				</label>
				<div
					ref={slideCanvas}
					role="group"
					aria-label="Slide canvas"
					data-slide-canvas
					{...css({
						'--container-type': 'size',
						'--position': 'relative',
						'--aspect-ratio': aspectRatio,
						'--width': `min(100%, calc(65dvh * ${aspectRatio}))`,
						'--margin-inline': 'auto',
						'--overflow': 'auto',
						'--border-radius': radius.sm,
						'--background': palette.background,
						'---slide-title-color': palette.titleColor,
						'---slide-body-color': palette.bodyColor,
						'--font-family': style.fontFamily,
					})}
				>
					{(['x', 'y'] as const).map((axis) => {
						const position = guides?.[axis]
						if (position === undefined) return null
						return (
							<div
								key={axis}
								aria-hidden="true"
								data-slide-guide={axis}
								{...css(
									{
										'--position': 'absolute',
										'--pointer-events': 'none',
										'--z-index': 20,
										'--background': '#60a5fa',
										'--box-shadow': '0 0 0 1px #172554',
									},
									axis === 'x'
										? {
												'--left': `min(${position}%, calc(100% - 1px))`,
												'--top': '0',
												'--bottom': '0',
												'--width': '1px',
											}
										: {
												'--top': `min(${position}%, calc(100% - 1px))`,
												'--left': '0',
												'--right': '0',
												'--height': '1px',
											},
								)}
							/>
						)
					})}
					<div
						{...css({
							'--box-sizing': 'border-box',
							'--min-height': '100%',
							'--padding': style.padding + 'cqh ' + style.padding + 'cqw',
							'--display': 'grid',
							'--align-content': centered ? 'center' : 'start',
							'--text-align': centered ? 'center' : 'start',
							'--gap': style.titleGap + 'cqh',
						})}
					>
						<SlideField
							label="Slide title"
							onGuides={setGuides}
							value={draft.title}
							offset={draft.offsets?.title}
							onSelect={() => setSelection('title')}
							selected={selection === 'title'}
							onMove={(offset) => {
								setSelection('title')
								moveField('title', offset)
							}}
							title
							onChange={(title) => setDraft({ ...draft, title })}
						/>
						<div
							{...css({
								'--display': 'grid',
								'--align-items': 'start',
								'--grid-template-columns': columns
									? 'repeat(2, minmax(0, 1fr))'
									: 'minmax(0, 1fr)',
								'--gap': style.columnGap + 'cqw',
							})}
						>
							<SlideField
								label={centered ? 'Subtitle' : columns ? 'Left column' : 'Body'}
								onGuides={setGuides}
								value={draft.body ?? ''}
								offset={draft.offsets?.body}
								onSelect={() => setSelection('body')}
								selected={selection === 'body'}
								onMove={(offset) => {
									setSelection('body')
									moveField('body', offset)
								}}
								onChange={(body) => setDraft({ ...draft, body })}
							/>
							{columns && (
								<SlideField
									label="Right column"
									onGuides={setGuides}
									value={draft.secondColumn ?? ''}
									offset={draft.offsets?.secondColumn}
									onSelect={() => setSelection('secondColumn')}
									selected={selection === 'secondColumn'}
									onMove={(offset) => {
										setSelection('secondColumn')
										moveField('secondColumn', offset)
									}}
									onChange={(secondColumn) =>
										setDraft({ ...draft, secondColumn })
									}
								/>
							)}
						</div>
					</div>
					{textBoxes.map((box, index) => (
						<SlideField
							key={index}
							objectIndex={index}
							onGuides={setGuides}
							label={`${box.image ? 'Image' : box.shape ? (box.shape.kind === 'ellipse' ? 'Ellipse' : 'Rectangle') : 'Text box'} ${index + 1}`}
							shape={box.shape}
							selected={selectedObjects.includes(index)}
							onSelect={(extend) => selectObject(index, extend)}
							image={box.image}
							value={box.text}
							offset={box}
							onChange={(text) => updateTextBox(index, { text })}
							onMove={({ x, y, width }, height) => {
								setSelection(index)
								updateTextBox(index, {
									x: Math.max(0, Math.min(95, x)),
									y: Math.max(0, Math.min(99, y)),
									width: width ?? box.width,
									...(box.shape &&
										height !== undefined && {
											shape: { ...box.shape, height },
										}),
									...(box.image &&
										height !== undefined && {
											image: { ...box.image, height },
										}),
								})
							}}
							onRemove={() => {
								setSelection(undefined)
								setDraft((current) => ({
									...current,
									textBoxes: current.textBoxes?.filter(
										(_, position) => position !== index,
									),
								}))
							}}
						/>
					))}
				</div>
				<div
					role="group"
					aria-label="Selected object"
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--min-height': '34px',
						'--gap': spacing.sm,
					})}
				>
					{selectedText && (
						<>
							<Combobox
								id={textSizeId}
								label="Text size"
								selectOnly
								compact
								hideLabel
								value={String(selectedText.size ?? 100)}
								options={slideTextSizes.map((size) => ({
									id: String(size),
									label: size + '%',
								}))}
								onChange={(value) => {
									const size = slideTextSizes.find(
										(size) => String(size) === value,
									)
									if (size !== undefined)
										formatText({ size: size === 100 ? undefined : size })
								}}
							/>
							<div
								role="group"
								aria-label="Text alignment"
								{...css({ '--display': 'flex', '--gap': '2px' })}
							>
								{slideTextAlignments.map((align) => (
									<Button
										variant="ghost"
										key={align}
										type="button"
										aria-pressed={
											(selectedText.align ??
												(selectedSlot && centered ? 'center' : 'left')) ===
											align
										}
										onClick={() => formatText({ align })}
										{...css({
											'--pressed_background': colors.primarySoft,
										})}
									>
										{align === 'left'
											? 'Left'
											: align === 'center'
												? 'Center'
												: 'Right'}
									</Button>
								))}
							</div>
						</>
					)}
					{selected && selectedIndex !== undefined && (
						<>
							{selected.shape && (
								<label
									{...css({
										'--display': 'flex',
										'--align-items': 'center',
										'--gap': `calc(${spacing.xs} * 6 / 4)`,
									})}
								>
									Fill
									<input
										type="color"
										value={selected.shape.fill ?? slideShapeColor}
										onChange={(event) => {
											if (selected.shape)
												updateTextBox(selectedIndex, {
													shape: {
														...selected.shape,
														fill: event.target.value.toLowerCase(),
													},
												})
										}}
									/>
								</label>
							)}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={selectedIndex === 0}
								onClick={() => moveLayer(-1)}
							>
								Send backward
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={selectedIndex === textBoxes.length - 1}
								onClick={() => moveLayer(1)}
							>
								Bring forward
							</Button>
						</>
					)}
					{textBoxes.length > 0 && (
						<Menu>
							<MenuTrigger {...getButtonCss({ variant: 'ghost', size: 'sm' })}>
								Arrange
							</MenuTrigger>
							<MenuContent
								scopeHotkeys
								container={menuContainer}
								side="top"
								sideOffset={4}
								align="start"
								aria-label="Options"
							>
								<MenuItem
									disabled={selectedObjects.length === textBoxes.length}
									onClick={() =>
										setSelection(
											textBoxes.length === 1
												? 0
												: textBoxes.map((_, index) => index),
										)
									}
								>
									Select all objects
								</MenuItem>
								{(
									[
										['Align left', 'x', 0],
										['Center horizontally', 'x', 0.5],
										['Align right', 'x', 1],
										['Align top', 'y', 0],
										['Center vertically', 'y', 0.5],
										['Align bottom', 'y', 1],
										['Distribute horizontally', 'x', 'distribute'],
										['Distribute vertically', 'y', 'distribute'],
									] as const
								).map(([label, axis, alignment]) => (
									<MenuItem
										key={label}
										disabled={
											selectedObjects.length === 0 ||
											(alignment === 'distribute' && selectedObjects.length < 3)
										}
										onClick={() => arrangeObjects(axis, alignment)}
									>
										{label}
									</MenuItem>
								))}
							</MenuContent>
						</Menu>
					)}
				</div>
				{error && <p role="alert">{error}</p>}
				<div
					{...css({
						'--display': 'flex',
						'--justify-content': 'end',
						'--gap': spacing.sm,
					})}
				>
					<div
						ref={menuContainer}
						{...css({
							'--display': 'flex',
							'--gap': spacing.xs,
							'--margin-inline-end': 'auto',
						})}
					>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={textBoxes.length >= maxSlideTextBoxes}
							onClick={() => addObject()}
						>
							Add text box
						</Button>
						<input
							ref={imageInput}
							type="file"
							accept="image/png,image/jpeg"
							aria-label="Upload slide image"
							hidden
							onChange={(event) => {
								const file = event.currentTarget.files?.[0]
								event.currentTarget.value = ''
								if (file) void addImage(file)
							}}
						/>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={loadingImage || textBoxes.length >= maxSlideTextBoxes}
							onClick={() => imageInput.current?.click()}
						>
							{loadingImage ? 'Adding image…' : 'Add image'}
						</Button>
						<Menu>
							<MenuTrigger
								{...getButtonCss({ variant: 'ghost' })}
								disabled={textBoxes.length >= maxSlideTextBoxes}
							>
								Add shape
							</MenuTrigger>
							<MenuContent
								scopeHotkeys
								container={menuContainer}
								side="top"
								sideOffset={4}
								align="start"
								aria-label="Options"
							>
								<MenuItem onClick={() => addObject('rectangle')}>
									Rectangle
								</MenuItem>
								<MenuItem onClick={() => addObject('ellipse')}>
									Ellipse
								</MenuItem>
							</MenuContent>
						</Menu>
					</div>
					<Button type="button" variant="ghost" size="sm" onClick={onClose}>
						Cancel
					</Button>
					<Button
						type="submit"
						variant="primary"
						size="sm"
						disabled={!draft.title.trim() || loadingImage}
					>
						{editing ? 'Save' : 'Add slide'}
					</Button>
				</div>
			</form>
		</ModalDialog>
	)
}
