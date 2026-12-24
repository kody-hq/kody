/** @jsxImportSource @emotion/react */

/** @jsxRuntime automatic */
import { Fragment } from 'react'

/**
 * Identifier-like names (`STRIPE_API_KEY`, `google-work`, `api.example.com`)
 * are one unbreakable word to the browser, so a long one in a narrow column
 * is cut mid-word. This offers a line break after each `_`, `-`, `.` and `/`
 * instead, so the name wraps between its parts.
 */
export function renderBreakableName(name: string) {
	const parts = name.split(/(?<=[_\-./])(?=[^_\-./])/)
	if (parts.length < 2) return name
	return parts.map((part, index) => (
		<Fragment key={index}>
			{index > 0 ? <wbr /> : null}
			{part}
		</Fragment>
	))
}
