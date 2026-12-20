import { css } from '@tokenami/css'
import { useResourceLifetime } from '../lib/primitives.ts'
import { Button } from '../components/button.tsx'
import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { spacing, colors } from '#universal/styles/tokens.ts'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { Combobox } from '../components/combobox.tsx'
import { nativePresentationComposition } from '#universal/native-presentation-composition.ts'
import {
	presentationRevealIds,
	type PresentationAudienceData,
	type readWorkspacePresentation,
} from '#universal/workspace-presentation.ts'
import { HyperframesPlayback } from './hyperframes-playback.tsx'

type Deck = ReturnType<typeof readWorkspacePresentation>
const revealOptions = [
	{ id: 'first', label: 'First reveal' },
	{ id: 'last', label: 'Last reveal' },
]

function printFrameSource(aspectRatio: number) {
	const width = Math.min(12, 12 * aspectRatio)
	const height = width / aspectRatio
	return `<!doctype html><meta charset="utf-8"><style>
		@page{size:${width}in ${height}in;margin:0}
		html,body{margin:0;background:#21252b}
		.print-slide{aspect-ratio:${aspectRatio};width:100%;margin:0 0 8px;background:#fff;overflow:hidden}
		.print-slide>iframe{display:block;width:100%;height:100%;border:0;pointer-events:none}
		@media print {
			html,body{background:#fff;print-color-adjust:exact;-webkit-print-color-adjust:exact}
			.print-slide{width:${width}in;height:${height}in;margin:0;break-inside:avoid;break-after:page}
			.print-slide:last-child{break-after:auto}
		}
	</style><main id="print-slides"></main>`
}

export function PresentationPrintDialog({
	name,
	deck,
	orgSlug,
	timeline,
	data,
	onClose,
}: {
	name: string
	deck: Deck
	orgSlug: string
	timeline?: string
	data?: PresentationAudienceData
	onClose: () => void
}) {
	const id = useId()
	const frame = useRef<HTMLIFrameElement>(null)
	const [container, setContainer] = useState<HTMLElement>()
	const [reveal, setReveal] = useState<'first' | 'last'>('last')
	const [ready, setReady] = useState<Set<string>>(() => new Set())
	const [error, setError] = useState('')
	const aspectRatio = deck.viewport
		? deck.viewport.width / deck.viewport.height
		: 16 / 9
	const complete = ready.size === deck.slides.length
	useResourceLifetime(() => {
		if (ready.size === deck.slides.length || error) return () => {}
		const timeout = window.setTimeout(
			() => setError('Some slides could not finish rendering.'),
			30_000,
		)
		return () => window.clearTimeout(timeout)
	}, [deck.slides.length, error, ready])
	function print() {
		if (!complete) return
		try {
			const preview = frame.current?.contentWindow
			if (!preview) return
			preview.focus()
			preview.print()
		} catch {
			setError('Could not open the browser print dialog.')
		}
	}
	return (
		<ModalDialog label="Print presentation" width={880} onClose={onClose}>
			<div
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
			>
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--align-items': 'center',
						'--justify-content': 'space-between',
						'--gap': spacing.sm,
					})}
				>
					<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>
						Print presentation
					</h2>
					<Combobox
						id={id}
						label="Reveal to print"
						selectOnly
						options={revealOptions}
						value={reveal}
						onChange={(value) => {
							if ((value !== 'first' && value !== 'last') || value === reveal)
								return
							setReady(new Set())
							setError('')
							setReveal(value)
						}}
					/>
				</div>
				<iframe
					ref={frame}
					title="Presentation print preview"
					srcDoc={printFrameSource(aspectRatio)}
					sandbox="allow-same-origin allow-scripts allow-modals"
					onLoad={() => {
						const doc = frame.current?.contentDocument
						const root = doc?.getElementById('print-slides')
						if (doc) doc.title = name
						if (root) setContainer(root)
					}}
					{...css({
						'--width': '100%',
						'--height': 'min(65dvh, 620px)',
						'--border': `1px solid ${colors.borderSubtle}`,
						'--border-radius': '6px',
					})}
				/>
				{container &&
					createPortal(
						deck.slides.map((slide, index) => {
							const reveals = presentationRevealIds(slide)
							const fragment = reveal === 'last' ? reveals.length - 1 : 0
							return (
								<section
									key={slide.id}
									className="print-slide"
									aria-label={slide.title}
								>
									{index < ready.size + 3 && (
										<HyperframesPlayback
											key={reveal}
											orgSlug={orgSlug}
											content={
												timeline ??
												nativePresentationComposition({
													...deck,
													slides: [slide],
												})
											}
											slides={timeline ? [slide] : undefined}
											initial={{
												index: 0,
												fragment,
												slideId: slide.id,
												revealId: reveals[fragment]!,
												locked: true,
											}}
											data={data}
											onPosition={() => {}}
											onFrameReady={() =>
												setReady((previous) =>
													previous.has(slide.id)
														? previous
														: new Set([...previous, slide.id]),
												)
											}
											onFrameError={() =>
												setError('Could not render ' + slide.title + '.')
											}
											printPreview
											thumbnail
											muted
										/>
									)}
								</section>
							)
						}),
						container,
					)}
				{error && (
					<p role="alert" {...css({ '--margin': 0 })}>
						{error}
					</p>
				)}
				<div
					{...css({
						'--display': 'flex',
						'--gap': spacing.sm,
						'--justify-content': 'flex-end',
						'--align-items': 'center',
					})}
				>
					{!complete && !error && (
						<span role="status" {...css({ '--color': colors.textMuted })}>
							{ready.size} of {deck.slides.length} slides ready
						</span>
					)}
					<Button type="button" variant="ghost" size="sm" onClick={onClose}>
						Cancel
					</Button>
					<Button
						type="button"
						variant="primary"
						size="sm"
						disabled={!complete}
						onClick={print}
					>
						Print or save PDF
					</Button>
				</div>
			</div>
		</ModalDialog>
	)
}
