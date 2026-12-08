/** @jsxImportSource @emotion/react */
import {
	presentationNoteCues,
	presentationRevealIds,
	type PresentationSlideOperation,
	type readWorkspacePresentation,
} from '#universal/workspace-presentation.ts'
import { colors, radius, typography } from '#universal/styles/tokens.ts'
import {
	getGhostButtonCss,
	getPrimaryButtonCss,
	inputCss,
} from '#universal/styles/style-primitives.ts'
import { useEffect, useRef, useState } from 'react'
import { PresentationLayoutEditor } from './presentation-layout-editor.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import {
	presentationSlideFromLayout,
	nativeSlideLayoutStyle,
	presentationSlideLayouts,
	readPresentationSlideLayout,
	type SlideLayoutContent,
} from '#universal/presentation-slide-layouts.ts'
import { htmlPreviewMaxBytes } from '#universal/html-preview.ts'
import { Menu } from '@base-ui/react/menu'
import { ScopedMenuPopup } from '../components/scoped-menu-popup.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	overlayItemCss,
	overlayPopupCss,
} from '../components/overlay-styles.ts'

type Slide = ReturnType<typeof readWorkspacePresentation>['slides'][number]

const buttonCss = getGhostButtonCss({ size: 'sm' })

function SlideThumbnail({
	aspectRatio,
	render,
}: {
	aspectRatio: number
	render: () => React.ReactNode
}) {
	const root = useRef<HTMLDivElement>(null)
	const [visible, setVisible] = useState(false)
	useEffect(() => {
		const element = root.current
		if (!element) return
		const observer = new IntersectionObserver(([entry]) =>
			setVisible(Boolean(entry?.isIntersecting)),
		)
		observer.observe(element)
		return () => observer.disconnect()
	}, [])
	return (
		<div
			ref={root}
			aria-hidden="true"
			inert
			css={{
				aspectRatio,
				overflow: 'hidden',
				background: colors.background,
				border: `1px solid ${colors.borderSubtle}`,
				borderRadius: radius.sm,
				pointerEvents: 'none',
			}}
		>
			{visible && render()}
		</div>
	)
}

export function PresentationSlideRail({
	slides,
	index,
	imported,
	onSelect,
	aspectRatio,
	renderThumbnail,
	onEdit,
}: {
	slides: Slide[]
	index: number
	imported: boolean
	aspectRatio: number
	renderThumbnail?: (slide: Slide) => React.ReactNode
	onSelect: (id: string) => void
	onEdit?: (operation: PresentationSlideOperation) => boolean
}) {
	const current = slides[index]!
	const [deckBackground, setDeckBackground] = useState<string>()
	const [draggedSlide, setDraggedSlide] = useState<string>()
	const [dropTarget, setDropTarget] = useState<{
		id: string
		after: boolean
	}>()

	const [reveals, setReveals] = useState<{
		slide: Slide
		entries: Array<{ id: string; time: string }>
	}>()
	const [revealError, setRevealError] = useState('')
	function openReveals() {
		setRevealError('')
		setReveals({
			slide: current,
			entries: presentationRevealIds(current).map((id, index) => ({
				id,
				time: String(current.fragments?.[index] ?? current.time ?? 0),
			})),
		})
	}

	const [rename, setRename] = useState<{ id: string; title: string }>()
	const [layout, setLayout] = useState<{
		id: (typeof presentationSlideLayouts)[number]['id']
		label: string
		edit?: SlideLayoutContent & { slideId: string; html: string }
	}>()
	const currentLayout = imported
		? undefined
		: readPresentationSlideLayout(current.html)
	function insert(slide: Slide) {
		if (!onEdit?.({ kind: 'insert', after_id: current.id, slide })) return false
		onSelect(slide.id)
		return true
	}
	function endSlideDrag() {
		setDraggedSlide(undefined)
		setDropTarget(undefined)
	}

	return (
		<nav
			aria-label="Slides"
			css={{
				display: 'flex',
				flexDirection: 'column',
				flex: '0 0 clamp(108px, 21%, 196px)',
				minWidth: 0,
				borderInlineEnd: `1px solid ${colors.borderSubtle}`,
				background: colors.surface,
			}}
		>
			{onEdit && (
				<div css={{ display: 'flex', gap: 4, padding: 6 }}>
					{!imported && (
						<button
							type="button"
							aria-label="Add slide"
							css={buttonCss}
							disabled={slides.length >= 250}
							onClick={() =>
								insert(
									presentationSlideFromLayout({
										layout: 'title',
										title: 'Untitled slide',
									}),
								)
							}
						>
							{renderIcon('plus')}
						</button>
					)}
					<Menu.Root>
						<Menu.Trigger aria-label="Slide options" css={buttonCss}>
							⋯
						</Menu.Trigger>
						<Menu.Portal>
							<Menu.Positioner sideOffset={4} align="start">
								<ScopedMenuPopup
									aria-label="Slide options"
									css={overlayPopupCss}
								>
									<Menu.Item
										css={overlayItemCss}
										onClick={() =>
											setRename({ id: current.id, title: current.title })
										}
									>
										Rename slide
									</Menu.Item>
									<Menu.Item css={overlayItemCss} onClick={openReveals}>
										Edit reveals
									</Menu.Item>
									{currentLayout && (
										<Menu.Item
											css={overlayItemCss}
											onClick={() =>
												setLayout({
													id: currentLayout.layout,
													label: 'Edit slide content',
													edit: {
														...currentLayout,
														slideId: current.id,
														html: current.html,
													},
												})
											}
										>
											Edit slide content
										</Menu.Item>
									)}
									{!imported &&
										slides.some((slide) =>
											readPresentationSlideLayout(slide.html),
										) && (
											<Menu.Item
												css={overlayItemCss}
												onClick={() =>
													setDeckBackground(
														currentLayout?.background ??
															nativeSlideLayoutStyle.background,
													)
												}
											>
												Change deck background
											</Menu.Item>
										)}
									{!imported &&
										presentationSlideLayouts.map((item) => (
											<Menu.Item
												key={item.id}
												css={overlayItemCss}
												disabled={slides.length >= 250}
												onClick={() => setLayout(item)}
											>
												Add {item.label.toLowerCase()}
											</Menu.Item>
										))}
									<Menu.Item
										css={overlayItemCss}
										disabled={slides.length >= 250}
										onClick={() =>
											insert({
												...current,
												id: crypto.randomUUID(),
												title: (current.title.slice(0, 195) + ' copy').trim(),
												...(imported && {
													sceneId: current.sceneId ?? current.title,
												}),
											})
										}
									>
										Duplicate slide
									</Menu.Item>
									<Menu.Item
										css={overlayItemCss}
										disabled={index === 0}
										onClick={() =>
											onEdit({
												kind: 'move',
												id: current.id,
												after_id: slides[index - 2]?.id ?? null,
											})
										}
									>
										Move earlier
									</Menu.Item>
									<Menu.Item
										css={overlayItemCss}
										disabled={index === slides.length - 1}
										onClick={() => {
											const next = slides[index + 1]
											if (next)
												onEdit({
													kind: 'move',
													id: current.id,
													after_id: next.id,
												})
										}}
									>
										Move later
									</Menu.Item>
									<Menu.Item
										css={overlayItemCss}
										disabled={slides.length === 1}
										onClick={() => {
											const adjacent = slides[index + 1] ?? slides[index - 1]
											if (
												adjacent &&
												onEdit({ kind: 'remove', id: current.id })
											)
												onSelect(adjacent.id)
										}}
									>
										Remove slide
									</Menu.Item>
								</ScopedMenuPopup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>
				</div>
			)}
			<ol
				css={{
					margin: 0,
					padding: 6,
					listStyle: 'none',
					overflowY: 'auto',
					minHeight: 0,
				}}
			>
				{slides.map((slide, position) => (
					<li
						key={slide.id}
						draggable={Boolean(onEdit)}
						onDragStart={(event) => {
							if (!onEdit) return
							event.dataTransfer.effectAllowed = 'move'
							event.dataTransfer.setData('application/x-kody-slide', slide.id)
							setDraggedSlide(slide.id)
						}}
						onDragEnd={endSlideDrag}
						onDragOver={(event) => {
							if (!draggedSlide || draggedSlide === slide.id) {
								if (dropTarget) setDropTarget(undefined)
								return
							}
							event.preventDefault()
							event.dataTransfer.dropEffect = 'move'
							const bounds = event.currentTarget.getBoundingClientRect()
							const after = event.clientY >= bounds.top + bounds.height / 2
							if (dropTarget?.id !== slide.id || dropTarget.after !== after)
								setDropTarget({ id: slide.id, after })
						}}
						onDragLeave={(event) => {
							if (
								!(event.relatedTarget instanceof Node) ||
								!event.currentTarget.contains(event.relatedTarget)
							)
								setDropTarget(undefined)
						}}
						onDrop={(event) => {
							if (!draggedSlide || dropTarget?.id !== slide.id) return
							event.preventDefault()
							endSlideDrag()
							if (
								event.dataTransfer.getData('application/x-kody-slide') !==
								draggedSlide
							)
								return
							const remaining = slides.filter(({ id }) => id !== draggedSlide)
							const target = remaining.findIndex(({ id }) => id === slide.id)
							const afterId =
								remaining[target - Number(!dropTarget.after)]?.id ?? null
							const source = slides.findIndex(({ id }) => id === draggedSlide)
							if (source >= 0 && afterId !== (slides[source - 1]?.id ?? null))
								onEdit?.({ kind: 'move', id: draggedSlide, after_id: afterId })
						}}
						css={{
							position: 'relative',
							marginBlockEnd: 6,
							opacity: draggedSlide === slide.id ? 0.6 : 1,
							...(dropTarget?.id === slide.id && {
								'&::after': {
									content: '""',
									position: 'absolute',
									insetInline: 0,
									[dropTarget.after ? 'insetBlockEnd' : 'insetBlockStart']: -3,
									height: 2,
									background: colors.primary,
									pointerEvents: 'none',
								},
							}),
						}}
					>
						{renderThumbnail && (
							<SlideThumbnail
								aspectRatio={aspectRatio}
								render={() => renderThumbnail(slide)}
							/>
						)}
						<button
							type="button"
							aria-current={position === index ? 'true' : undefined}
							onClick={() => onSelect(slide.id)}
							css={{
								display: 'grid',
								gridTemplateColumns: '2ch minmax(0, 1fr)',
								alignItems: 'baseline',
								gap: 6,
								textAlign: 'start',
								width: '100%',
								padding: '6px 5px',
								border: 0,
								borderRadius: radius.sm,
								font: 'inherit',
								fontSize: typography.fontSize.xs,
								color: colors.text,
								background:
									position === index ? colors.primarySoft : 'transparent',
								cursor: 'pointer',
								'&:hover': { background: colors.primarySoft },
								'&::after': { content: '""', position: 'absolute', inset: 0 },
								'&:focus-visible::after': {
									outline: `2px solid ${colors.primary}`,
									borderRadius: radius.sm,
								},
							}}
						>
							<span css={{ color: colors.textMuted }}>{position + 1}</span>
							<span css={{ overflowWrap: 'anywhere' }}>{slide.title}</span>
						</button>
					</li>
				))}
			</ol>
			{rename && onEdit && (
				<ModalDialog
					label="Rename slide"
					width={360}
					onClose={() => setRename(undefined)}
				>
					<form
						css={{ display: 'grid', gap: 12 }}
						onSubmit={(event) => {
							event.preventDefault()
							const title = rename.title.trim()
							const slide = slides.find(({ id }) => id === rename.id)
							if (!slide || !title) return
							if (
								onEdit({
									kind: 'update',
									id: slide.id,
									changes: {
										title,
										...(imported && { sceneId: slide.sceneId ?? slide.title }),
									},
								})
							)
								setRename(undefined)
						}}
					>
						<label>
							Slide title
							<input
								css={inputCss}
								value={rename.title}
								required
								maxLength={200}
								onChange={(event) =>
									setRename({ ...rename, title: event.target.value })
								}
							/>
						</label>
						<button
							type="submit"
							css={getPrimaryButtonCss()}
							disabled={!rename.title.trim()}
						>
							Rename
						</button>
					</form>
				</ModalDialog>
			)}
			{reveals && onEdit && (
				<ModalDialog
					label="Edit reveals"
					width={560}
					onClose={() => setReveals(undefined)}
				>
					<form
						css={{ display: 'grid', gap: 12 }}
						onSubmit={(event) => {
							event.preventDefault()
							const latest = slides.find(({ id }) => id === reveals.slide.id)
							if (
								!latest ||
								JSON.stringify(latest.fragments) !==
									JSON.stringify(reveals.slide.fragments) ||
								JSON.stringify(latest.revealIds) !==
									JSON.stringify(reveals.slide.revealIds) ||
								latest.time !== reveals.slide.time
							) {
								setRevealError(
									'The reveals changed while you were editing. Reopen them to try again.',
								)
								return
							}
							if (
								onEdit({
									kind: 'update',
									id: latest.id,
									changes: {
										fragments: reveals.entries.map(({ time }) => Number(time)),
										revealIds: reveals.entries.map(({ id }) => id),
									},
								})
							)
								setReveals(undefined)
						}}
					>
						<ol
							css={{
								display: 'grid',
								gap: 8,
								paddingInlineStart: 20,
								margin: 0,
								maxHeight: '45vh',
								overflowY: 'auto',
							}}
						>
							{reveals.entries.map((entry, index) => {
								const original = presentationRevealIds(reveals.slide).indexOf(
									entry.id,
								)
								const cue = presentationNoteCues(
									slides.find(({ id }) => id === reveals.slide.id)?.notes,
								)[original]
								return (
									<li key={entry.id}>
										<div
											css={{ display: 'flex', alignItems: 'center', gap: 6 }}
										>
											{imported && (
												<input
													aria-label={
														'Timeline position for reveal ' +
														(index + 1) +
														' in seconds'
													}
													type="number"
													css={inputCss}
													min={0}
													step="any"
													required
													value={entry.time}
													onChange={(event) => {
														const time = event.currentTarget.value
														setReveals({
															...reveals,
															entries: reveals.entries.map((item) =>
																item.id === entry.id ? { ...item, time } : item,
															),
														})
													}}
												/>
											)}
											<span
												css={{
													flex: 1,
													overflowWrap: 'anywhere',
													color: colors.textMuted,
												}}
											>
												{cue?.split('\n')[0] || 'No speaker cue'}
											</span>
											{[-1, 1].map((delta) => (
												<button
													key={delta}
													type="button"
													css={buttonCss}
													aria-label={
														'Move reveal ' +
														(index + 1) +
														(delta < 0 ? ' earlier' : ' later')
													}
													disabled={!reveals.entries[index + delta]}
													onClick={() => {
														const entries = [...reveals.entries]
														entries[index] = entries[index + delta]!
														entries[index + delta] = entry
														setReveals({ ...reveals, entries })
													}}
												>
													<span aria-hidden="true">
														{delta < 0 ? '↑' : '↓'}
													</span>
												</button>
											))}
											<button
												type="button"
												css={buttonCss}
												aria-label={'Remove reveal ' + (index + 1)}
												disabled={reveals.entries.length === 1}
												onClick={() =>
													setReveals({
														...reveals,
														entries: reveals.entries.filter(
															({ id }) => id !== entry.id,
														),
													})
												}
											>
												<span aria-hidden="true">×</span>
											</button>
										</div>
									</li>
								)
							})}
						</ol>
						{revealError && <p role="alert">{revealError}</p>}
						<div css={{ display: 'flex', justifyContent: 'space-between' }}>
							<button
								type="button"
								css={buttonCss}
								disabled={reveals.entries.length >= 100}
								onClick={() =>
									setReveals({
										...reveals,
										entries: [
											...reveals.entries,
											{
												id: crypto.randomUUID(),
												time: reveals.entries.at(-1)?.time ?? '0',
											},
										],
									})
								}
							>
								Add reveal
							</button>
							<button type="submit" css={getPrimaryButtonCss()}>
								Save reveals
							</button>
						</div>
					</form>
				</ModalDialog>
			)}
			{deckBackground && onEdit && (
				<ModalDialog
					label="Change deck background"
					width={360}
					onClose={() => setDeckBackground(undefined)}
				>
					<form
						css={{ display: 'grid', gap: 12 }}
						onSubmit={(event) => {
							event.preventDefault()
							if (
								onEdit({
									kind: 'set-native-background',
									background: deckBackground,
								})
							)
								setDeckBackground(undefined)
						}}
					>
						<label css={{ display: 'flex', alignItems: 'center', gap: 8 }}>
							Background color
							<input
								type="color"
								value={deckBackground}
								onChange={(event) => setDeckBackground(event.target.value)}
							/>
						</label>
						<button type="submit" css={getPrimaryButtonCss()}>
							Apply to layout slides
						</button>
					</form>
				</ModalDialog>
			)}
			{layout && onEdit && (
				<PresentationLayoutEditor
					label={
						layout.edit ? layout.label : 'Add ' + layout.label.toLowerCase()
					}
					aspectRatio={aspectRatio}
					initial={{
						layout: layout.id,
						title: layout.edit?.title ?? '',
						body: layout.edit?.body,
						secondColumn: layout.edit?.secondColumn,
						background: layout.edit?.background,
						offsets: layout.edit?.offsets,
						textBoxes: layout.edit?.textBoxes,
					}}
					editing={!!layout.edit}
					onClose={() => setLayout(undefined)}
					onSave={(content) => {
						const slide = presentationSlideFromLayout(content)
						if (
							new TextEncoder().encode(slide.html).byteLength >
							htmlPreviewMaxBytes
						)
							return 'This slide has too much text. Split it across slides and try again.'
						const original =
							layout.edit &&
							slides.find((item) => item.id === layout.edit?.slideId)
						if (layout.edit && original?.html !== layout.edit.html)
							return 'The slide content changed. Copy your edits and reopen the slide.'
						const saved =
							layout.edit && original
								? onEdit({
										kind: 'update',
										id: original.id,
										changes: {
											html: slide.html,
											...(original.title === layout.edit.title && {
												title: content.title,
											}),
										},
									})
								: insert(slide)
						if (!saved) return 'Could not save the slide.'
						setLayout(undefined)
					}}
				/>
			)}
		</nav>
	)
}
