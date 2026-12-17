import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appCheckDependencies } from '../src/app-check/browser-tools.ts'
import {
	buildAppCheckReport,
	formatAppCheckMarkdown,
	type AppCheckScreenshot,
	type AppCheckVariantAxe,
	type AxeImpact,
} from '../src/app-check/report.ts'
import { readCliPackageVersion } from '../src/setup-git.ts'

const screenshots: Array<AppCheckScreenshot> = (
	[
		['desktop', 'light'],
		['desktop', 'dark'],
		['mobile', 'light'],
		['mobile', 'dark'],
	] as const
).map(([viewport, colorScheme]) => ({
	viewport,
	colorScheme,
	path: `/out/${viewport}-${colorScheme}.png`,
	status: 200,
}))

const goodScores = {
	performance: 80,
	accessibility: 100,
	'best-practices': 96,
	seo: 92,
}

function violation(id: string, impact: AxeImpact, selectors: Array<string>) {
	return {
		id,
		impact,
		help: `${id} help`,
		helpUrl: `https://dequeuniversity.com/rules/axe/4.14/${id}`,
		description: `${id} description`,
		nodes: selectors.map((selector) => ({
			target: [selector],
			html: `<div class="${selector}"></div>`,
			failureSummary: 'Fix it',
		})),
	}
}

function build(input: {
	axe?: Array<AppCheckVariantAxe>
	scores?: typeof goodScores
	consoleMessages?: Array<string>
	lighthouseError?: string
	status?: number
}) {
	return buildAppCheckReport({
		package: { name: '@me/app', root: '/pkg' },
		url: 'http://app--me.localhost:4100/',
		target: 'mock',
		checkedAt: '2026-11-22T00:00:00.000Z',
		outputDir: '/out',
		screenshots: screenshots.map((shot) => ({
			...shot,
			status: input.status ?? shot.status,
		})),
		axe: input.axe ?? [],
		lighthouse: {
			scores: input.scores ?? goodScores,
			...(input.lighthouseError ? { error: input.lighthouseError } : {}),
		},
		consoleEntries: (input.consoleMessages ?? []).map((message) => ({
			source: 'browser' as const,
			message,
		})),
	})
}

test('a clean app passes and links every screenshot', () => {
	const report = build({})
	assert.equal(report.version, 1)
	assert.equal(report.result, 'pass')
	assert.deepEqual(report.issues, [])
	const markdown = formatAppCheckMarkdown(report)
	for (const shot of screenshots) assert.ok(markdown.includes(shot.path))
})

test('report records CLI and dependency versions in json and CLI version in markdown', () => {
	const report = build({})
	const cliVersion = readCliPackageVersion()
	assert.equal(report.version, 1)
	assert.equal(report.cliVersion, cliVersion)
	assert.deepEqual(report.dependencies, { ...appCheckDependencies })
	assert.notEqual(report.dependencies, appCheckDependencies)

	const parsed = JSON.parse(JSON.stringify(report)) as {
		version: number
		cliVersion: string
		dependencies: Record<string, string>
	}
	assert.equal(parsed.version, 1)
	assert.equal(parsed.cliVersion, cliVersion)
	assert.equal(
		parsed.dependencies['axe-core'],
		appCheckDependencies['axe-core'],
	)
	assert.equal(parsed.dependencies.lighthouse, appCheckDependencies.lighthouse)
	assert.deepEqual(parsed.dependencies, { ...appCheckDependencies })

	const markdown = formatAppCheckMarkdown(report)
	assert.ok(
		markdown.includes(
			`Checked http://app--me.localhost:4100/ (target mock) with kody CLI ${cliVersion} at 2026-11-22T00:00:00.000Z.`,
		),
	)
})

test('accessibility rules merge across variants and sort by severity', () => {
	const report = build({
		axe: [
			{
				viewport: 'desktop',
				colorScheme: 'light',
				violations: [
					violation('region', 'moderate', ['main']),
					violation('image-alt', 'critical', ['img.hero']),
				],
			},
			{
				viewport: 'mobile',
				colorScheme: 'dark',
				violations: [
					violation('color-contrast', 'serious', ['p.muted', 'a.link']),
					violation('image-alt', 'critical', ['img.hero', 'img.logo']),
				],
			},
		],
	})
	assert.deepEqual(
		report.accessibility.rules.map((rule) => [rule.id, rule.impact]),
		[
			['image-alt', 'critical'],
			['color-contrast', 'serious'],
			['region', 'moderate'],
		],
	)
	const imageAlt = report.accessibility.rules[0]!
	assert.deepEqual(imageAlt.selectors, ['img.hero', 'img.logo'])
	assert.deepEqual(imageAlt.variants, ['desktop-light', 'mobile-dark'])
	assert.equal(report.result, 'fail')
	assert.match(report.summary, /image-alt/)
})

test('moderate accessibility rules alone still pass and are named as next', () => {
	const report = build({
		axe: [
			{
				viewport: 'desktop',
				colorScheme: 'light',
				violations: [violation('region', 'moderate', ['main'])],
			},
		],
	})
	assert.equal(report.result, 'pass')
	assert.match(report.summary, /region/)
})

test('markdown caps rules and console errors at 10; json keeps them all', () => {
	const rules = Array.from({ length: 13 }, (_, index) =>
		violation(`rule-${String(index).padStart(2, '0')}`, 'minor', [
			`#n${index}`,
		]),
	)
	const consoleMessages = Array.from(
		{ length: 12 },
		(_, index) => `boom ${index}`,
	)
	const report = build({
		axe: [{ viewport: 'desktop', colorScheme: 'light', violations: rules }],
		consoleMessages: [...consoleMessages, 'boom 0', 'boom 0'],
	})
	assert.equal(report.accessibility.rules.length, 13)
	assert.equal(report.console.errors.length, 12)
	assert.equal(report.console.errors[0]!.message, 'boom 0')
	assert.equal(report.console.errors[0]!.count, 3)
	assert.equal(report.console.entries.length, 14)
	const markdown = formatAppCheckMarkdown(report)
	assert.match(markdown, /rule-09/)
	assert.doesNotMatch(markdown, /rule-10/)
	assert.match(markdown, /boom 9/)
	assert.doesNotMatch(markdown, /boom 10/)
	assert.match(markdown, /app-check\.json/)
})

test('console errors outrank accessibility; a failing page status outranks both', () => {
	const axe: Array<AppCheckVariantAxe> = [
		{
			viewport: 'desktop',
			colorScheme: 'light',
			violations: [violation('image-alt', 'critical', ['img'])],
		},
	]
	assert.equal(
		build({ axe, consoleMessages: ['TypeError: x is undefined'] }).issues[0]
			?.kind,
		'console',
	)
	assert.equal(build({ axe, status: 500 }).issues[0]?.kind, 'page_status')
})

test('lighthouse scores below target fail, worst gap first', () => {
	const report = build({
		scores: {
			performance: 40,
			accessibility: 70,
			'best-practices': 95,
			seo: 95,
		},
	})
	assert.equal(report.result, 'fail')
	assert.equal(report.issues.length, 2)
	assert.match(report.issues[0]!.message, /accessibility.*70.*90/)
	assert.match(report.issues[1]!.message, /performance.*40.*50/)
})

test('a Lighthouse error is reported, not thrown', () => {
	const report = build({
		scores: {
			performance: null,
			accessibility: null,
			'best-practices': null,
			seo: null,
		} as never,
		lighthouseError: 'Chrome crashed\nstack',
	})
	assert.equal(report.result, 'fail')
	const markdown = formatAppCheckMarkdown(report)
	assert.match(markdown, /Chrome crashed/)
})

test('axe that did not run is reported as not run, never as "None found."', () => {
	const notRun = screenshots.map(({ viewport, colorScheme }) => ({
		viewport,
		colorScheme,
		violations: [],
		error: 'page.evaluate: Execution context was destroyed',
	}))
	const report = build({ axe: notRun })
	assert.equal(report.result, 'fail')
	assert.deepEqual(
		report.issues.map((issue) => issue.kind),
		['audit_not_run'],
	)
	assert.match(report.summary, /axe.*Execution context was destroyed/)
	const markdown = formatAppCheckMarkdown(report)
	assert.doesNotMatch(markdown, /None found/)
	assert.match(markdown, /axe.*Execution context was destroyed/)
	for (const shot of screenshots)
		assert.ok(markdown.includes(shot.viewport + ' ' + shot.colorScheme))

	const partial = build({
		axe: [
			{ ...notRun[0]! },
			...notRun.slice(1).map(({ error: _, ...variant }) => variant),
		],
	})
	assert.equal(partial.result, 'fail')
	assert.match(
		formatAppCheckMarkdown(partial),
		/axe.*desktop light.*Execution context was destroyed/,
	)
})

test('app findings lead the summary over an audit that did not run', () => {
	const report = build({
		consoleMessages: ['Uncaught TypeError: x is undefined'],
		axe: [
			{
				viewport: 'desktop',
				colorScheme: 'light',
				violations: [],
				error: 'boom',
			},
		],
	})
	assert.deepEqual(
		report.issues.map((issue) => issue.kind),
		['console', 'audit_not_run'],
	)
	assert.match(report.summary, /TypeError: x is undefined/)
})
