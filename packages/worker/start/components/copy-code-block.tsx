import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from './button.tsx'
import { uiState, uiContext, sendUiEvent } from '#client/ui-actor.ts'
import { useCallback, useRef } from 'react'
import { useActor } from '@xstate/react'
import {
	clipboardFeedbackState,
	type ClipboardFeedbackState,
	type CopyState,
} from '#client/routes/clipboard-feedback-state.ts'

import { writeClipboardText } from '#client/clipboard.ts'
import { renderHighlightedCode } from './syntax-highlight.tsx'
import {
	plainHighlightedCode,
	type HighlightedCode,
} from '#universal/highlighted-code.ts'
import { renderIcon, type IconName } from './icon.tsx'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { colors } from '#universal/styles/tokens.ts'
export type CopyCodeBlockProps = {
	code: string
	lang?: string | null
	copy?: boolean
	highlighted?: HighlightedCode
}

/**
 * A highlighted `<pre>` code block with an optional copy button, for
 * first-party markdown surfaces (guides) whose snippets exist to be pasted
 * into an agent or terminal. Only the button is interactive. Pass
 * `copy={false}` on transcript-style pages that should not invite a paste.
 */
export function CopyCodeBlock(props: CopyCodeBlockProps) {
	const showCopy = props.copy !== false
	return (
		<div data-copy-code={showCopy ? '' : undefined} className={wrapperClass}>
			{renderHighlightedCode(
				props.highlighted ?? plainHighlightedCode(props.code, props.lang),
			)}
			{showCopy ? <CopyCodeAction key={props.code} code={props.code} /> : null}
		</div>
	)
}

function CopyCodeAction(props: { code: string }) {
	const [copyFlowSnapshot, , copyFlowActor] = useActor(clipboardFeedbackState)
	const copyFlow = uiState<ClipboardFeedbackState>(copyFlowSnapshot)
	const transitionCopy = useCallback(
		(event: Parameters<typeof copyFlowActor.send>[0]) =>
			sendUiEvent(copyFlowActor, event),
		[copyFlowActor],
	)

	const copyState = copyFlow.status === 'copying' ? 'idle' : copyFlow.status
	const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const mounted = useRef(true)
	const trackMounted = useCallback((node: HTMLButtonElement | null) => {
		if (!node) return
		mounted.current = true
		return () => {
			mounted.current = false
			if (resetTimer.current) clearTimeout(resetTimer.current)
		}
	}, [])
	async function copy() {
		if (
			!transitionCopy({
				type: 'COPY',
				data: uiContext({ status: 'copying' }).data,
			} as Parameters<typeof copyFlowActor.send>[0])
		)
			return
		if (resetTimer.current) clearTimeout(resetTimer.current)
		let next: CopyState
		try {
			await writeClipboardText(props.code)
			next = 'copied'
		} catch {
			next = 'error'
		}
		if (!mounted.current) return
		transitionCopy({
			type: next === 'copied' ? 'RESPONSE_OK' : 'RESPONSE_ERROR',
			data: {},
		} as Parameters<typeof copyFlowActor.send>[0])
		if (resetTimer.current) clearTimeout(resetTimer.current)
		resetTimer.current = setTimeout(
			() =>
				transitionCopy({
					type: 'RESET',
					data: uiContext({ status: 'idle' }).data,
				} as Parameters<typeof copyFlowActor.send>[0]),
			2000,
		)
	}
	return (
		<>
			<Button
				size="sm"
				variant="secondary"
				iconOnly
				ref={trackMounted}
				aria-busy={copyFlow.status === 'copying'}
				disabled={copyFlow.status === 'copying'}
				type="button"
				data-copy-state={copyState}
				aria-label="Copy code to clipboard"
				{...css(copyButtonCss)}
				onClick={() => void copy()}
			>
				{renderIcon(copyButtonIcon(copyState), { size: '1rem' })}
			</Button>
			<span role="status" {...css(visuallyHiddenCss)}>
				{copyStatusText(copyState)}
			</span>
		</>
	)
}

function copyButtonIcon(state: CopyState): IconName {
	switch (state) {
		case 'idle':
			return 'copy'
		case 'copied':
			return 'check'
		case 'error':
			return 'warning-triangle'
		default: {
			const _exhaustive: never = state
			return _exhaustive
		}
	}
}

function copyStatusText(state: CopyState) {
	switch (state) {
		case 'idle':
			return ''
		case 'copied':
			return 'Copied'
		case 'error':
			return 'Copy failed'
		default: {
			const _exhaustive: never = state
			return _exhaustive
		}
	}
}

const [wrapperClass] = css.compose({
	'--position': 'relative',
	'--min-width': '0',
	'--max-width': '100%',
	'--{&_pre}_margin': 0,
	'--{&_pre}_padding': 'var(--space_sm) var(--space_md)',
	'--{&_pre}_overflow-x': 'auto',
	'--{&_pre}_max-width': '100%',
	// The icon sits in the corner of the card. Scroll the snippet in a box
	// that stops before that column so a long line never runs underneath it.
	'--{&[data-copy-code]_pre}_padding-inline-end': 'var(--space_sm)',
	'--{&[data-copy-code]_pre}_overflow-x': 'hidden',
	'--{&[data-copy-code]_pre_code}_display': 'block',
	'--{&[data-copy-code]_pre_code}_min-width': '0',
	'--{&[data-copy-code]_pre_code}_overflow-x': 'auto',
	'--{&[data-copy-code]_pre_code}_margin-inline-end': 'var(--space_xl)',
})()

// Always visible (quiet at rest): hover-reveal would hide the affordance on
// touch devices, and guide snippets exist to be copied.
const copyButtonCss = {
	'--position': 'absolute',
	'--z-index': 1,
	'--top': '0.45rem',
	'--right': '0.45rem',
	'--{&[data-copy-state="copied"]}_color': colors.primaryText,
	'--{&[data-copy-state="error"]}_color': colors.danger,
} satisfies TokenamiProperties
