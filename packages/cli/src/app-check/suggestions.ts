const topics = {
	'mobile-overflow': 'visual-design.md#typography-spacing-and-alignment',
	'unreserved-media': 'interface.md#stable-layout',
	'retry-key': 'reliability.md#idempotency',
	'layout-shift': 'interface.md#stable-layout',
	'loading-flash': 'interface.md#loading-states',
	'theme-support': 'interface.md#themes',
	'color-scheme': 'interface.md#themes',
	'theme-flash': 'interface.md#themes',
	'browser-polling': 'data.md#push-events',
}

export type Finding = {
	check: keyof typeof topics
	message: string
	selector: string
	variant: string
}
export type Suggestions = {
	suggestions: Array<Finding & { guidance: string }>
	coverage: {
		pages: Array<string>
		interactions: Array<string>
		checks: Array<string>
		notRun: Array<string>
		movement: Array<string>
	}
}
export function newSuggestions(): Suggestions {
	return {
		suggestions: [],
		coverage: {
			pages: [],
			interactions: [],
			checks: [],
			notRun: [],
			movement: [],
		},
	}
}
export function suggest(report: Suggestions, finding: Finding) {
	if (
		!Object.hasOwn(topics, finding.check) ||
		report.suggestions.some(
			(item) =>
				item.check === finding.check && item.selector === finding.selector,
		)
	)
		return
	report.suggestions.push({
		...finding,
		guidance:
			'https://kody.codes' +
			'/docs/' +
			'agent-wiki-building-apps-' +
			topics[finding.check],
	})
}
export function orderSuggestions(report: Suggestions) {
	const order = Object.keys(topics)
	report.suggestions.sort(
		(a, b) => order.indexOf(a.check) - order.indexOf(b.check),
	)
}
