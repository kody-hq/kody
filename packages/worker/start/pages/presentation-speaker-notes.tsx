/** @jsxImportSource @emotion/react */
import { useLayoutMeasure } from '../lib/primitives.ts'
import { Textarea } from '../components/input.tsx'
import { Button } from '../components/button.tsx'
import { useMemo, useRef, useState } from 'react'
import {
	type readWorkspacePresentation,
	presentationNoteCues,
	replacePresentationNoteCue,
	maxPresentationNotesLength,
} from '#universal/workspace-presentation.ts'
import {
	getTextareaControlCss,
	getButtonCss,
} from '#universal/styles/style-primitives.ts'
import { spacing, colors } from '#universal/styles/tokens.ts'

const modeButton = getButtonCss({ variant: 'ghost', size: 'sm' })

export function PresentationSpeakerNotes({
	slides,
	index,
	fragment,
	onNoteChange,
}: {
	slides: ReturnType<typeof readWorkspacePresentation>['slides']
	index: number
	fragment: number
	onNoteChange?: (slideId: string, fragment: number, text: string) => void
}) {
	const [mode, setMode] = useState<'slide' | 'teleprompter'>('slide')
	const scrollport = useRef<HTMLDivElement>(null)
	const activeCue = useRef<HTMLParagraphElement>(null)
	const cues = useMemo(
		() =>
			mode === 'teleprompter'
				? slides.flatMap((slide, slideIndex) =>
						presentationNoteCues(slide.notes).map((text, cueIndex) => ({
							id: slide.id + ':' + cueIndex,
							index: slideIndex,
							fragment: cueIndex,
							text: text.trim(),
						})),
					)
				: [],
		[slides, mode],
	)
	const activeIndex = cues.findLastIndex(
		(cue) => cue.index === index && cue.fragment <= fragment,
	)

	const currentSlide = slides[index]
	const currentNote = presentationNoteCues(currentSlide?.notes)[fragment] ?? ''
	const noteLimit =
		maxPresentationNotesLength -
		replacePresentationNoteCue(currentSlide?.notes, fragment, ' ').length +
		1

	useLayoutMeasure(() => {
		const container = scrollport.current
		if (!container) return
		const cue = activeCue.current
		container.scrollTo({
			top: mode === 'teleprompter' && cue ? cue.offsetTop - 12 : 0,
			behavior:
				mode === 'teleprompter' &&
				!matchMedia('(prefers-reduced-motion: reduce)').matches
					? 'smooth'
					: 'instant',
		})
	}, [mode, index, activeIndex])

	return (
		<section
			aria-label="Speaker notes"
			css={{
				width: '100%',
				height: '100%',
				boxSizing: 'border-box',
				minHeight: 0,
				display: 'flex',
				flexDirection: 'column',
				borderTop: `1px solid ${colors.borderSubtle}`,
				background: colors.background,
			}}
		>
			<div
				css={{
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'space-between',
					gap: spacing.sm,
					padding: `calc(${spacing.xs} * 6 / 4) calc(${spacing.xs} * 12 / 4)`,
				}}
			>
				<strong css={{ fontSize: 13 }}>Speaker notes</strong>
				<div
					role="group"
					aria-label="Notes view"
					css={{ display: 'flex', gap: 2 }}
				>
					{(['slide', 'teleprompter'] as const).map((value) => (
						<Button
							variant="ghost"
							key={value}
							type="button"
							aria-pressed={mode === value}
							onClick={() => setMode(value)}
							css={[
								modeButton,
								{
									boxShadow: 'none',
									background:
										mode === value ? colors.primarySoft : 'transparent',
									color: mode === value ? colors.primaryText : colors.textMuted,
									'@media (hover: hover)': {
										'&:not(:disabled):hover': {
											background: colors.borderSubtle,
										},
									},
								},
							]}
						>
							{value === 'slide' ? 'One slide' : 'Teleprompter'}
						</Button>
					))}
				</div>
			</div>
			<div
				ref={scrollport}
				tabIndex={mode === 'slide' && onNoteChange ? undefined : 0}
				aria-label={
					mode === 'slide' ? 'Current reveal note' : 'Teleprompter script'
				}
				css={{
					position: 'relative',
					flex: '1 1 0',
					minHeight: 0,
					overflow: 'auto',
					overscrollBehavior: 'contain',
					padding: `calc(${spacing.xs} * 12 / 4) ${spacing.md}`,
					whiteSpace: 'pre-wrap',
					overflowWrap: 'anywhere',
				}}
			>
				{mode === 'slide' ? (
					onNoteChange && currentSlide ? (
						<Textarea
							key={currentSlide.id + ':' + fragment}
							aria-label="Note for this reveal"
							placeholder="Add a note…"
							value={currentNote}
							maxLength={Math.max(currentNote.length, noteLimit)}
							onChange={(event) =>
								onNoteChange(currentSlide.id, fragment, event.target.value)
							}
							css={{
								...getTextareaControlCss(),
								display: 'block',
								width: '100%',
								height: '100%',
								minHeight: 0,
								resize: 'none',
								boxSizing: 'border-box',
							}}
						/>
					) : (
						<p css={{ margin: 0 }}>
							{currentNote.trim() || 'No notes for this reveal.'}
						</p>
					)
				) : (
					<>
						{cues.map((cue, cueIndex) => (
							<p
								key={cue.id}
								ref={cueIndex === activeIndex ? activeCue : undefined}
								aria-current={cueIndex === activeIndex ? 'step' : undefined}
								hidden={!cue.text && cueIndex !== activeIndex}
								css={{
									margin: `0 0 calc(${spacing.xs} * 12 / 4)`,
									fontSize: 18,
									lineHeight: 1.5,
									fontWeight: cueIndex === activeIndex ? 600 : 400,
									color:
										cueIndex === activeIndex ? colors.text : colors.textMuted,
								}}
							>
								{cue.text || 'No notes for this slide.'}
							</p>
						))}
						<div aria-hidden="true" css={{ height: '100%' }} />
					</>
				)}
			</div>
		</section>
	)
}
