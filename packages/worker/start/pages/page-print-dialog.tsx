/** @jsxImportSource @emotion/react */
import { useRef, useState } from 'react'
import {
	getGhostButtonCss,
	getPrimaryButtonCss,
} from '#universal/styles/style-primitives.ts'
import { colors } from '#universal/styles/tokens.ts'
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
			<div css={{ display: 'grid', gap: 12 }}>
				<h2 css={{ margin: 0, fontSize: '1rem' }}>Print page</h2>
				<iframe
					ref={frame}
					title="Page print preview"
					srcDoc={source}
					sandbox="allow-same-origin allow-modals"
					onLoad={() => setReady(true)}
					css={{
						width: '100%',
						height: 'min(65dvh, 640px)',
						border: `1px solid ${colors.borderSubtle}`,
						borderRadius: 6,
						background: '#fff',
					}}
				/>
				{error && (
					<p role="alert" css={{ margin: 0 }}>
						{error}
					</p>
				)}
				<div css={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
					<button
						type="button"
						css={getGhostButtonCss({ size: 'sm' })}
						onClick={onClose}
					>
						Cancel
					</button>
					<button
						type="button"
						css={getPrimaryButtonCss()}
						onClick={print}
						disabled={!ready}
					>
						Print or save PDF
					</button>
				</div>
			</div>
		</ModalDialog>
	)
}
