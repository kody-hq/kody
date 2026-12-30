import type { Suggestions } from './suggestions.js'
/**
 * The `kody app check` report: a short `app-check.md` for an agent's context
 * window and an uncapped `app-check.json` sidecar for programmatic use. The
 * result is pass or fail in the report; the command still exits 0 for it.
 */

import { readCliPackageVersion } from '../setup-git.js'
import { appCheckDependencies } from './browser-tools.js'

export type AppCheckViewport = 'desktop' | 'mobile'
export type AppCheckColorScheme = 'light' | 'dark'
export type AxeImpact = 'critical' | 'serious' | 'moderate' | 'minor'

export type AppCheckScreenshot = {
	viewport: AppCheckViewport
	colorScheme: AppCheckColorScheme
	path: string
	status: number | null
}

type AxeNode = {
	target: Array<string>
	html: string
	failureSummary: string
}

/** One axe rule result from one rendered variant. */
export type AxeViolation = {
	id: string
	impact: AxeImpact | null
	help: string
	helpUrl: string
	description: string
	nodes: Array<AxeNode>
}

export type AppCheckVariantAxe = {
	viewport: AppCheckViewport
	colorScheme: AppCheckColorScheme
	violations: Array<AxeViolation>
	error?: string
}

/** A rule merged across the four variants it was checked in. */
type AppCheckAccessibilityRule = {
	id: string
	impact: AxeImpact
	help: string
	helpUrl: string
	selectors: Array<string>
	variants: Array<`${AppCheckViewport}-${AppCheckColorScheme}`>
}

export type LighthouseCategory =
	| 'performance'
	| 'accessibility'
	| 'best-practices'
	| 'seo'

export const lighthouseCategories: ReadonlyArray<LighthouseCategory> = [
	'performance',
	'accessibility',
	'best-practices',
	'seo',
]

/** Lowest passing score (0 to 100). Performance is lower: the preview is a dev build. */
const lighthouseThresholds: Record<LighthouseCategory, number> = {
	performance: 50,
	accessibility: 90,
	'best-practices': 90,
	seo: 90,
}

export type AppCheckLighthouse = {
	scores: Record<LighthouseCategory, number | null>
	error?: string
}

type AppCheckConsoleSource = 'browser' | 'page' | 'server'

export type AppCheckConsoleEntry = {
	source: AppCheckConsoleSource
	message: string
	viewport?: AppCheckViewport
	colorScheme?: AppCheckColorScheme
	url?: string
}

type AppCheckConsoleError = {
	message: string
	sources: Array<AppCheckConsoleSource>
	count: number
}

type AppCheckIssue = {
	/** `audit_not_run`: a check tool failed, which says nothing about the app. */
	kind:
		| 'page_status'
		| 'console'
		| 'accessibility'
		| 'lighthouse'
		| 'audit_not_run'
	message: string
}

export type AppCheckReport = Partial<Suggestions> & {
	appGuide?: string
	version: 1
	cliVersion: string
	dependencies: Record<string, string>
	result: 'pass' | 'fail'
	summary: string
	package: { name: string; root: string }
	url: string
	target: string
	checkedAt: string
	outputDir: string
	issues: Array<AppCheckIssue>
	screenshots: Array<AppCheckScreenshot>
	accessibility: {
		rules: Array<AppCheckAccessibilityRule>
		variants: Array<AppCheckVariantAxe>
	}
	lighthouse: AppCheckLighthouse & {
		thresholds: Record<LighthouseCategory, number>
	}
	console: {
		errors: Array<AppCheckConsoleError>
		entries: Array<AppCheckConsoleEntry>
	}
}

const impactRank: Record<AxeImpact, number> = {
	critical: 0,
	serious: 1,
	moderate: 2,
	minor: 3,
}

const markdownListLimit = 10
const markdownSelectorLimit = 3

function mergeAccessibilityRules(
	variants: ReadonlyArray<AppCheckVariantAxe>,
): Array<AppCheckAccessibilityRule> {
	const byId = new Map<string, AppCheckAccessibilityRule>()
	for (const variant of variants) {
		const variantKey = `${variant.viewport}-${variant.colorScheme}` as const
		for (const violation of variant.violations) {
			const impact = violation.impact ?? 'minor'
			const existing = byId.get(violation.id)
			const rule = existing ?? {
				id: violation.id,
				impact,
				help: violation.help,
				helpUrl: violation.helpUrl,
				selectors: [],
				variants: [],
			}
			if (impactRank[impact] < impactRank[rule.impact]) rule.impact = impact
			if (!rule.variants.includes(variantKey)) rule.variants.push(variantKey)
			for (const node of violation.nodes) {
				const selector = node.target.join(' ')
				if (!rule.selectors.includes(selector)) rule.selectors.push(selector)
			}
			byId.set(violation.id, rule)
		}
	}
	return [...byId.values()].sort(
		(a, b) =>
			impactRank[a.impact] - impactRank[b.impact] ||
			b.selectors.length - a.selectors.length ||
			a.id.localeCompare(b.id),
	)
}

function dedupeConsoleErrors(
	entries: ReadonlyArray<AppCheckConsoleEntry>,
): Array<AppCheckConsoleError> {
	const byMessage = new Map<string, AppCheckConsoleError>()
	for (const entry of entries) {
		const message = entry.message.trim()
		if (!message) continue
		const existing = byMessage.get(message)
		if (existing) {
			existing.count += 1
			if (!existing.sources.includes(entry.source))
				existing.sources.push(entry.source)
			continue
		}
		byMessage.set(message, { message, sources: [entry.source], count: 1 })
	}
	return [...byMessage.values()].sort((a, b) => b.count - a.count)
}

function categoryLabel(category: LighthouseCategory): string {
	switch (category) {
		case 'performance':
			return 'Performance'
		case 'accessibility':
			return 'Accessibility'
		case 'best-practices':
			return 'Best practices'
		case 'seo':
			return 'SEO'
	}
}

function firstLine(text: string): string {
	return text.split('\n')[0]?.trim() ?? ''
}

function sentence(text: string): string {
	return /[.!?]$/.test(text) ? text : `${text}.`
}

function collectIssues(input: {
	screenshots: ReadonlyArray<AppCheckScreenshot>
	rules: ReadonlyArray<AppCheckAccessibilityRule>
	lighthouse: AppCheckLighthouse
	consoleErrors: ReadonlyArray<AppCheckConsoleError>
}): Array<AppCheckIssue> {
	const issues: Array<AppCheckIssue> = []
	const badStatus = input.screenshots.find(
		(shot) => shot.status !== null && shot.status >= 400,
	)
	if (badStatus) {
		issues.push({
			kind: 'page_status',
			message: `The page responded with HTTP ${badStatus.status}. Fix the app so its root route renders.`,
		})
	}
	for (const error of input.consoleErrors) {
		issues.push({
			kind: 'console',
			message: `Console error: ${sentence(firstLine(error.message))}`,
		})
	}
	for (const rule of input.rules) {
		if (rule.impact !== 'critical' && rule.impact !== 'serious') continue
		issues.push({
			kind: 'accessibility',
			message: `Accessibility (${rule.impact}) ${rule.id}: ${rule.help} (${rule.selectors[0] ?? 'page'}).`,
		})
	}
	if (input.lighthouse.error) {
		issues.push({
			kind: 'lighthouse',
			message: `Lighthouse could not score the page: ${sentence(firstLine(input.lighthouse.error))}`,
		})
	}
	const belowThreshold = lighthouseCategories
		.map((category) => ({
			category,
			score: input.lighthouse.scores[category],
		}))
		.filter(
			(entry): entry is { category: LighthouseCategory; score: number } =>
				entry.score !== null &&
				entry.score < lighthouseThresholds[entry.category],
		)
		.sort(
			(a, b) =>
				a.score -
				lighthouseThresholds[a.category] -
				(b.score - lighthouseThresholds[b.category]),
		)
	for (const { category, score } of belowThreshold) {
		issues.push({
			kind: 'lighthouse',
			message: `Lighthouse ${categoryLabel(category).toLowerCase()} is ${score} (target ${lighthouseThresholds[category]} or more).`,
		})
	}
	return issues
}

function summarize(input: {
	issues: ReadonlyArray<AppCheckIssue>
	rules: ReadonlyArray<AppCheckAccessibilityRule>
}): string {
	const [top, ...rest] = input.issues
	if (top?.kind === 'audit_not_run') {
		return `Result: FAIL. Not every audit ran, so this is not a clean result. ${input.issues.map((issue) => issue.message).join(' ')} That is a kody app check problem, not a finding about the app; run \`kody app check\` again, and report it if it repeats.`
	}
	if (top) {
		const more =
			rest.length > 0
				? ` ${rest.length === 1 ? '1 more issue follows' : `${rest.length} more issues follow`} below.`
				: ''
		return `Result: FAIL. Most important issue: ${top.message}${more} Fix the issues, then run \`kody app check\` again.`
	}
	const minor = input.rules[0]
	return minor
		? `Result: PASS. No console errors, no critical or serious accessibility violations, and Lighthouse scores meet their targets. Worth fixing next: ${minor.id} (${minor.impact}): ${minor.help}.`
		: 'Result: PASS. No console errors, no accessibility violations, and Lighthouse scores meet their targets.'
}

export function buildAppCheckReport(input: {
	package: { name: string; root: string }
	url: string
	target: string
	checkedAt: string
	outputDir: string
	cliVersion?: string
	dependencies?: Record<string, string>
	screenshots: Array<AppCheckScreenshot>
	axe: Array<AppCheckVariantAxe>
	lighthouse: AppCheckLighthouse
	consoleEntries: Array<AppCheckConsoleEntry>
}): AppCheckReport {
	const rules = mergeAccessibilityRules(input.axe)
	const consoleErrors = dedupeConsoleErrors(input.consoleEntries)
	const issues = collectIssues({
		screenshots: input.screenshots,
		rules,
		lighthouse: input.lighthouse,
		consoleErrors,
	})
	for (const [reason, variants] of axeNotRun(input.axe)) {
		issues.push({
			kind: 'audit_not_run',
			message: `axe did not run on ${variants.join(', ')}, so accessibility there was not checked: ${sentence(reason)}`,
		})
	}
	return {
		version: 1,
		cliVersion: input.cliVersion ?? readCliPackageVersion(),
		dependencies: { ...(input.dependencies ?? appCheckDependencies) },
		result: issues.length === 0 ? 'pass' : 'fail',
		summary: summarize({ issues, rules }),
		package: input.package,
		url: input.url,
		target: input.target,
		checkedAt: input.checkedAt,
		outputDir: input.outputDir,
		issues,
		screenshots: input.screenshots,
		accessibility: { rules, variants: input.axe },
		lighthouse: { ...input.lighthouse, thresholds: lighthouseThresholds },
		console: { errors: consoleErrors, entries: input.consoleEntries },
	}
}

/** Variants axe could not check, grouped by the first line of the error. */
function axeNotRun(
	variants: ReadonlyArray<AppCheckVariantAxe>,
): Map<string, Array<string>> {
	const byReason = new Map<string, Array<string>>()
	for (const variant of variants) {
		if (variant.error === undefined) continue
		const reason = firstLine(variant.error) || 'unknown error'
		const names = byReason.get(reason) ?? []
		names.push(`${variant.viewport} ${variant.colorScheme}`)
		byReason.set(reason, names)
	}
	return byReason
}

function inlineCode(text: string): string {
	const clean = text.replace(/\s+/g, ' ').trim()
	const fence = clean.includes('`') ? '``' : '`'
	return `${fence}${clean}${fence}`
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 3)}...` : text
}

function remainder(count: number, noun: string): Array<string> {
	return count > 0 ? ['', `And ${count} more ${noun} in app-check.json.`] : []
}

/** `app-check.md`: capped lists so it fits an agent's context window. */
export function formatAppCheckMarkdown(report: AppCheckReport): string {
	const lines: Array<string> = [
		`# kody app check: ${report.package.name}`,
		'',
		report.summary,
		'',
		`Checked ${report.url} (target ${report.target}) with kody CLI ${report.cliVersion} at ${report.checkedAt}.`,
		'',
		'## Screenshots',
		'',
	]
	for (const shot of report.screenshots) {
		lines.push(`- ${shot.viewport} ${shot.colorScheme}: ${shot.path}`)
	}

	lines.push('', '## Accessibility violations', '')
	const rules = report.accessibility.rules
	const notRun = axeNotRun(report.accessibility.variants)
	const checkedVariants = report.accessibility.variants.filter(
		(variant) => variant.error === undefined,
	).length
	if (rules.length === 0) {
		lines.push(
			notRun.size === 0
				? 'None found.'
				: checkedVariants === 0
					? 'Not checked: axe did not run.'
					: 'None found in the variants axe checked.',
		)
	} else {
		for (const rule of rules.slice(0, markdownListLimit)) {
			const selectors = rule.selectors
				.slice(0, markdownSelectorLimit)
				.map((selector) => inlineCode(truncate(selector, 120)))
				.join(', ')
			const extraSelectors = rule.selectors.length - markdownSelectorLimit
			lines.push(
				`- **${rule.impact}** ${rule.id}: ${rule.help}. Selectors: ${selectors}${extraSelectors > 0 ? ` and ${extraSelectors} more` : ''}. ${rule.helpUrl}`,
			)
		}
		lines.push(
			...remainder(
				rules.length - markdownListLimit,
				rules.length - markdownListLimit === 1 ? 'rule' : 'rules',
			),
		)
	}
	for (const [reason, variants] of notRun) {
		lines.push('', `axe did not run on ${variants.join(', ')}: ${reason}`)
	}

	lines.push('', '## Lighthouse scores', '')
	if (report.lighthouse.error) {
		lines.push(
			`Lighthouse could not score the page: ${firstLine(report.lighthouse.error)}`,
			'',
		)
	}
	for (const category of lighthouseCategories) {
		const score = report.lighthouse.scores[category]
		lines.push(
			`- ${categoryLabel(category)}: ${score ?? 'not scored'} (target ${lighthouseThresholds[category]})`,
		)
	}

	lines.push('', '## Console errors', '')
	const errors = report.console.errors
	if (errors.length === 0) {
		lines.push('None.')
	} else {
		for (const error of errors.slice(0, markdownListLimit)) {
			lines.push(
				`- ${inlineCode(truncate(firstLine(error.message), 300))}${error.count > 1 ? ` (${error.count} times)` : ''}`,
			)
		}
		lines.push(
			...remainder(
				errors.length - markdownListLimit,
				errors.length - markdownListLimit === 1 ? 'error' : 'errors',
			),
		)
	}
	lines.push('', '## Suggestions', '')
	const suggestions = report.suggestions ?? []
	if (!suggestions.length) lines.push('None observed.')
	for (const item of suggestions.slice(0, 5))
		lines.push(
			`- [${item.check}](${item.guidance}) ${inlineCode(item.selector)} (${item.variant}): ${item.message}`,
		)
	lines.push(...remainder(suggestions.length - 5, 'suggestions'))
	if (report.coverage) {
		lines.push('', '## Coverage', '')
		for (const [label, items] of [
			['Pages', report.coverage.pages],
			['Interactions', report.coverage.interactions],
			['Checks', report.coverage.checks],
			['Not run', report.coverage.notRun],
		] as const) {
			lines.push(
				'- ' + label + ': ' + (items.map(inlineCode).join(', ') || 'none'),
			)
		}
	}
	lines.push(
		'',
		'[Build a well-made Kody app](https://kody.codes/docs/agent-wiki-building-apps.md)',
		'',
		"Resolve report failures, investigate checks that couldn't run, and use judgment on advisory suggestions.",
	)
	if (report.appGuide) lines.push('', report.appGuide)
	lines.push('')
	return lines.join('\n')
}
