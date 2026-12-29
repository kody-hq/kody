/** @jsxImportSource @emotion/react */

/** @jsxRuntime automatic */
import { Fragment } from 'react'

/**
 * Identifier-like names (`STRIPE_API_KEY`, `google-work`, `api.example.com`)
 * are one unbreakable word to the browser, so a long one in a narrow column
 * can be cut mid-word. This offers a line break between a run of separators
 * (`_`, `-`, `.`, `/`) and the next part of the name.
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
