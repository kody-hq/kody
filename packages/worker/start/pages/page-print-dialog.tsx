import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { useRef, useState } from 'react'
import { spacing, colors } from '#universal/styles/tokens.ts'
import { ModalDialog } from '../components/modal-dialog.tsx'

export function PagePrintDialog({
	source,
	onClose,
}: {
	source: string
	onClose: () => void
}) {
	const frame = useRef<HTMLIFrameElement>(null)
	const [ready, setReady] = useState(false)
	const [error, setError] = useState('')
	function print() {
		try {
			const preview = frame.current?.contentWindow
			if (!ready || !preview) return
			preview.focus()
			preview.print()
		} catch {
			setError('Could not open the browser print dialog.')
		}
	}
	return (
		<ModalDialog label="Print page" width={880} onClose={onClose}>
			<div
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
			>
				<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>Print page</h2>
				<iframe
					ref={frame}
					title="Page print preview"
					srcDoc={source}
					sandbox="allow-same-origin allow-modals"
					onLoad={() => setReady(true)}
					{...css({
						'--width': '100%',
						'--height': 'min(65dvh, 640px)',
						'--border': `1px solid ${colors.borderSubtle}`,
						'--border-radius': '6px',
						'--background': '#fff',
					})}
				/>
				{error && (
					<p role="alert" {...css({ '--margin': 0 })}>
						{error}
					</p>
				)}
				<div
					{...css({
						'--display': 'flex',
						'--justify-content': 'flex-end',
						'--gap': spacing.sm,
					})}
				>
					<Button type="button" variant="ghost" size="sm" onClick={onClose}>
						Cancel
					</Button>
					<Button
						type="button"
						variant="primary"
						size="sm"
						onClick={print}
						disabled={!ready}
					>
						Print or save PDF
					</Button>
				</div>
			</div>
		</ModalDialog>
	)
}
