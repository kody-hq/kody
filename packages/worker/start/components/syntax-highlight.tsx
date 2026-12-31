/** @jsxImportSource @emotion/react */

import type { ReactNode } from 'react'
import {
	highlightPreClass,
	type HighlightedCode,
} from '#universal/highlighted-code.ts'

/**
 * Paints a pre-tokenized code block. Origin (or the highlight worker) owns
 * TanStack Highlight; this module only turns serializable spans into JSX text and
 * inline styles — never `innerHTML`.
 */
function rootStyleFromTokens(fg: string | undefined, bg: string | undefined) {
	const style: Record<string, string> = {}
	for (const value of [bg, fg]) {
		if (!value) continue
		const [first, ...rest] = value.split(';')
		if (first && value === bg) style.backgroundColor = first
		if (first && value === fg) style.color = first
		for (const part of rest) {
			const separator = part.indexOf(':')
			if (separator <= 0) continue
			style[part.slice(0, separator)] = part.slice(separator + 1)
		}
	}
	return style
}

// A large source file can fall back to a single plain text node. Split
// just the requested line so a deep link does not allocate a node per line.
function plainSourceLine(code: string, line?: number) {
	if (!line) return code
	let start = 0
	for (let i = 1; i < line; i++) {
		const end = code.indexOf('\n', start)
		if (end === -1) return code
		start = end + 1
	}
	const end = code.indexOf('\n', start)
	const until = end === -1 ? code.length : end
	return (
		<>
			{code.slice(0, start)}
			<span id={'L' + line} data-source-line={line}>
				{code.slice(start, until)}
			</span>
			{code.slice(until)}
		</>
	)
}

export function renderHighlightedCode(
	highlighted: HighlightedCode,
	key?: number,
	sourceLine?: number,
): ReactNode {
	if (highlighted.plain || highlighted.lines.length === 0) {
		return (
			<pre key={key} className={highlightPreClass}>
				<code>{plainSourceLine(highlighted.code, sourceLine)}</code>
			</pre>
		)
	}
	return (
		<pre
			key={key}
			className={highlightPreClass}
			style={rootStyleFromTokens(highlighted.fg, highlighted.bg)}
		>
			<code>
				{highlighted.lines.map((line, lineIndex) => (
					<span
						className="line"
						key={lineIndex}
						id={sourceLine === lineIndex + 1 ? 'L' + sourceLine : undefined}
						data-source-line={
							sourceLine === lineIndex + 1 ? sourceLine : undefined
						}
					>
						{line.map((token, tokenIndex) => (
							<span key={tokenIndex} style={token.style}>
								{token.content}
							</span>
						))}
						{lineIndex < highlighted.lines.length - 1 ? '\n' : null}
					</span>
				))}
			</code>
		</pre>
	)
}
