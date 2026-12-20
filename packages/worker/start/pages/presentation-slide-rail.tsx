import { css } from '@tokenami/css'
import { useResourceLifetime } from '../lib/primitives.ts'
import { Input } from '../components/input.tsx'
import { Button, getButtonCss } from '../components/button.tsx'
import {
	presentationNoteCues,
	presentationRevealIds,
	type PresentationSlideOperation,
	type readWorkspacePresentation,
} from '#universal/workspace-presentation.ts'
import {
	spacing,
	colors,
	radius,
	typography,
} from '#universal/styles/tokens.ts'

import { useRef, useState } from 'react'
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
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuTrigger,
} from '../components/menu.tsx'
import { renderIcon } from '../components/icon.tsx'

type Slide = ReturnType<typeof readWorkspacePresentation>['slides'][number]

const buttonCss = getButtonCss({ variant: 'ghost', size: 'sm' })

function SlideThumbnail({
	aspectRatio,
	render,
}: {
	aspectRatio: number
	render: () => React.ReactNode
}) {
	const root = useRef<HTMLDivElement>(null)
	const [visible, setVisible] = useState(false)
	useResourceLifetime(() => {
		const element = root.current
		if (!element) return () => {}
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
			{...css({
				'--aspect-ratio': aspectRatio,
				'--overflow': 'hidden',
				'--background': colors.background,
				'--border': `1px solid ${colors.borderSubtle}`,
				'--border-radius': radius.sm,
				'--pointer-events': 'none',
			})}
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
	slides: Array<Slide>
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
			{...css({
				'--display': 'flex',
				'--flex-direction': 'column',
				'--flex': '0 0 clamp(108px, 21%, 196px)',
				'--min-width': '0',
				'--border-inline-end': `1px solid ${colors.borderSubtle}`,
				'--background': colors.surface,
			})}
		>
			{onEdit && (
				<div
					{...css({
						'--display': 'flex',
						'--gap': spacing.xs,
						'--padding': `calc(${spacing.xs} * 6 / 4)`,
					})}
				>
					{!imported && (
						<Button
							variant="ghost"
							type="button"
							aria-label="Add slide"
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
						</Button>
					)}
					<Menu>
						<MenuTrigger aria-label="Slide options" {...buttonCss}>
							⋯
						</MenuTrigger>
						<MenuContent
							scopeHotkeys
							sideOffset={4}
							align="start"
							aria-label="Slide options"
						>
							<MenuItem
								onClick={() =>
									setRename({ id: current.id, title: current.title })
								}
							>
								Rename slide
							</MenuItem>
							<MenuItem onClick={openReveals}>Edit reveals</MenuItem>
							{currentLayout && (
								<MenuItem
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
								</MenuItem>
							)}
							{!imported &&
								slides.some((slide) =>
									readPresentationSlideLayout(slide.html),
								) && (
									<MenuItem
										onClick={() =>
											setDeckBackground(
												currentLayout?.background ??
													nativeSlideLayoutStyle.background,
											)
										}
									>
										Change deck background
									</MenuItem>
								)}
							{!imported &&
								presentationSlideLayouts.map((item) => (
									<MenuItem
										key={item.id}
										disabled={slides.length >= 250}
										onClick={() => setLayout(item)}
									>
										Add {item.label.toLowerCase()}
									</MenuItem>
								))}
							<MenuItem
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
							</MenuItem>
							<MenuItem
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
							</MenuItem>
							<MenuItem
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
							</MenuItem>
							<MenuItem
								disabled={slides.length === 1}
								onClick={() => {
									const adjacent = slides[index + 1] ?? slides[index - 1]
									if (adjacent && onEdit({ kind: 'remove', id: current.id }))
										onSelect(adjacent.id)
								}}
							>
								Remove slide
							</MenuItem>
						</MenuContent>
					</Menu>
				</div>
			)}
			<ol
				{...css({
					'--margin': 0,
					'--padding': `calc(${spacing.xs} * 6 / 4)`,
					'--list-style': 'none',
					'--overflow-y': 'auto',
					'--min-height': '0',
				})}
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
						{...css(
							{
								'--position': 'relative',
								'--margin-block-end': `calc(${spacing.xs} * 6 / 4)`,
								'--opacity': draggedSlide === slide.id ? 0.6 : 1,
							},
							dropTarget?.id === slide.id
								? {
										'--after_content': '""',
										'--after_position': 'absolute',
										'--after_inset-inline': '0',
										'--inset-block-end': dropTarget.after ? '-3px' : undefined,
										'--inset-block-start': dropTarget.after
											? undefined
											: '-3px',
										'--after_height': '2px',
										'--after_background': colors.primary,
										'--after_pointer-events': 'none',
									}
								: {},
						)}
					>
						{renderThumbnail && (
							<SlideThumbnail
								aspectRatio={aspectRatio}
								render={() => renderThumbnail(slide)}
							/>
						)}
						<Button
							variant="ghost"
							type="button"
							aria-current={position === index ? 'true' : undefined}
							onClick={() => onSelect(slide.id)}
							{...css({
								'--display': 'grid',
								'--grid-template-columns': '2ch minmax(0, 1fr)',
								'--align-items': 'baseline',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
								'--text-align': 'start',
								'--width': '100%',
								'--padding': `calc(${spacing.xs} * 6 / 4) calc(${spacing.xs} * 5 / 4)`,
								'--border': '0',
								'--border-radius': radius.sm,
								'--font-size': typography.fontSize.xs,
								'--color': colors.text,
								'--background':
									position === index ? colors.primarySoft : 'transparent',
								'--cursor': 'pointer',
								'--hover_background': colors.primarySoft,
								'--after_content': '""',
								'--after_position': 'absolute',
								'--after_inset': '0',
								'--{&:focus-visible::after}_outline': `2px solid ${colors.primary}`,
								'--{&:focus-visible::after}_border-radius': radius.sm,
							})}
						>
							<span {...css({ '--color': colors.textMuted })}>
								{position + 1}
							</span>
							<span {...css({ '--overflow-wrap': 'anywhere' })}>
								{slide.title}
							</span>
						</Button>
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
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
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
							<Input
								value={rename.title}
								required
								maxLength={200}
								onChange={(event) =>
									setRename({ ...rename, title: event.target.value })
								}
							/>
						</label>
						<Button
							type="submit"
							variant="primary"
							size="sm"
							disabled={!rename.title.trim()}
						>
							Rename
						</Button>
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
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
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
							{...css({
								'--display': 'grid',
								'--gap': spacing.sm,
								'--padding-inline-start': `calc(${spacing.xs} * 20 / 4)`,
								'--margin': 0,
								'--max-height': '45vh',
								'--overflow-y': 'auto',
							})}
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
											{...css({
												'--display': 'flex',
												'--align-items': 'center',
												'--gap': `calc(${spacing.xs} * 6 / 4)`,
											})}
										>
											{imported && (
												<Input
													aria-label={
														'Timeline position for reveal ' +
														(index + 1) +
														' in seconds'
													}
													type="number"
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
												{...css({
													'--flex': 1,
													'--overflow-wrap': 'anywhere',
													'--color': colors.textMuted,
												})}
											>
												{cue?.split('\n')[0] || 'No speaker cue'}
											</span>
											{[-1, 1].map((delta) => (
												<Button
													variant="ghost"
													key={delta}
													type="button"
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
												</Button>
											))}
											<Button
												variant="ghost"
												type="button"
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
											</Button>
										</div>
									</li>
								)
							})}
						</ol>
						{revealError && <p role="alert">{revealError}</p>}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'space-between',
							})}
						>
							<Button
								variant="ghost"
								type="button"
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
							</Button>
							<Button type="submit" variant="primary" size="sm">
								Save reveals
							</Button>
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
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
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
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							Background color
							<input
								type="color"
								value={deckBackground}
								onChange={(event) => setDeckBackground(event.target.value)}
							/>
						</label>
						<Button type="submit" variant="primary" size="sm">
							Apply to layout slides
						</Button>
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
