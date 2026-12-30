import { expect, test } from 'vitest'
import { affectedFiles, localReplacements } from '../test-imports.ts'
import { browserFilters, browserTests } from './test-changes.ts'
import { comparisonBase } from './validate-paths.ts'
import { classifyValidateNeeds, type Needs } from './validate-gate-verdict.ts'

test('a pushed range uses its full SHA and manual runs use the first parent', () => {
	expect(comparisonBase('b'.repeat(40))).toBe('b'.repeat(40))
	expect(comparisonBase(undefined)).toBe('HEAD^1')
	expect(comparisonBase('0'.repeat(40))).toBe('HEAD^1')
	expect(() => comparisonBase('--cached')).toThrow(/base/)
})

test('the import graph follows aliases, re-exports, cycles, lazy imports and removed files', () => {
	const graph: Array<[string, string]> = [
		[
			'packages/worker/src/wrapper.ts',
			'export * from "#client/deleted.ts"; export * from "./cycle.js"',
		],
		['packages/worker/src/cycle.ts', 'import "./wrapper.ts"'],
		[
			'packages/worker/src/app/route.tsx',
			'const load = () => import("#worker/wrapper.ts")',
		],
		['packages/worker/src/test.workers.test.ts', 'import "#app/route.tsx"'],
		['packages/shared/src/store.ts', 'export * from "./value.ts"'],
		['tools/reader.node.test.ts', 'import "@kody-internal/shared/store.js"'],
		['tools/other.node.test.ts', 'import "external-package"'],
	]
	const result = affectedFiles(
		['packages/worker/client/deleted.ts', 'packages/shared/src/value.ts'],
		graph,
	)
	expect(result.get('packages/worker/src/test.workers.test.ts')).toBe(3)
	expect(result.get('tools/reader.node.test.ts')).toBe(2)
	expect(result.has('tools/other.node.test.ts')).toBe(false)
})

test('Vitest aliases add replacement edges without hiding the original module', () => {
	const dir = 'packages/worker/src/og/'
	const graph: Array<[string, string]> = [
		[dir + 'page-image.ts', 'import "#worker/og/og-image-assets.ts"'],
		[dir + 'page-image.node.test.ts', 'import "./page-image.ts"'],
		[dir + 'renderer.node.test.ts', 'import "../og/og-image-assets.ts"'],
		['tools/sentry.node.test.ts', 'import "@sentry/cloudflare"'],
	]
	const aliases = [
		{
			find: '#worker/og/og-image-assets.ts',
			replacement: '/repo/' + dir + 'og-image-assets.node.ts',
		},
		{
			find: /\/og\/og-image-assets\.ts$/,
			replacement: '/repo/' + dir + 'og-image-assets.node.ts',
		},
		{ find: '@sentry/cloudflare', replacement: '/repo/tools/sentry-stub.ts' },
		{ find: 'external', replacement: '/repo-other/src/index.ts' },
	]
	const replacements = localReplacements('/repo', [...aliases, ...aliases])
	expect(replacements).toHaveLength(3)
	for (const asset of ['og-image-assets.node.ts', 'og-image-assets.ts']) {
		const affected = affectedFiles([dir + asset], graph, replacements)
		expect(affected.get(dir + 'page-image.node.test.ts')).toBe(2)
		expect(affected.get(dir + 'renderer.node.test.ts')).toBe(1)
		expect(affected.has('tools/sentry.node.test.ts')).toBe(false)
	}
	expect(
		affectedFiles(['tools/sentry-stub.ts'], graph, replacements).get(
			'tools/sentry.node.test.ts',
		),
	).toBe(1)
})

test('browser selection is literal, includes changed specs, and never runs an empty filter', () => {
	const tracked = new Set(['e2e/chat.spec.ts', 'e2e/a+b.spec.ts'])
	const selected = browserTests(
		[
			'packages/worker/start/chat.tsx',
			'e2e/a+b.spec.ts',
			'e2e/removed.spec.ts',
		],
		tracked,
	)
	expect(selected).toEqual([
		'e2e/a+b.spec.ts',
		'e2e/chat.spec.ts',
		'e2e/smoke.spec.ts',
	])
	const filter = new RegExp(browserFilters(selected)[0]!)
	expect(filter.test('/repo/e2e/a+b.spec.ts')).toBe(true)
	expect(filter.test('/repo/e2e/aaab.spec.ts')).toBe(false)
	expect(
		browserTests(
			['tools/ci/test-changes.ts', 'e2e/ui-verify/chat.spec.ts'],
			tracked,
		),
	).toEqual([])
	expect(() => browserFilters([])).toThrow(/browser/)
})

const tree = 'a'.repeat(40)
const skipped = { result: 'skipped' }
const success = { result: 'success' }
const needs: Needs = {
	tested_tree: { ...success, outputs: { skip: 'false', native: 'false' } },
	static: {
		...success,
		outputs: { release_tree: tree, deploy_rehearsal_required: 'false' },
	},
	checks: { ...success, outputs: { targeted_tree: tree } },
	node: skipped,
	workers: skipped,
	workers_retry: skipped,
	e2e: skipped,
	ui_verify: skipped,
	cli: skipped,
	cli_windows: skipped,
	host_commands_macos: skipped,
	host_commands_macos_fallback: skipped,
	deploy_rehearsal: skipped,
}

test('only a successful targeted run for the release tree can replace the nightly matrix', () => {
	const pr = { event: 'pull_request', isForkPr: false }
	const verdict = (overrides: Needs) =>
		classifyValidateNeeds({ ...needs, ...overrides }, pr).verdict
	expect(verdict({})).toBe('pass')
	expect(classifyValidateNeeds(needs, { ...pr, isForkPr: true }).verdict).toBe(
		'pass',
	)
	expect(
		classifyValidateNeeds(needs, { event: 'schedule', nightly: true }).verdict,
	).toBe('fail')
	expect(
		classifyValidateNeeds(needs, { event: 'workflow_dispatch', nightly: true })
			.verdict,
	).toBe('fail')
	expect(verdict({ checks: success })).toBe('fail')
	expect(
		verdict({
			checks: { ...success, outputs: { targeted_tree: 'b'.repeat(40) } },
		}),
	).toBe('fail')
	expect(verdict({ tested_tree: success })).toBe('fail')
	expect(
		verdict({
			static: {
				...success,
				outputs: { release_tree: tree, deploy_rehearsal_required: 'true' },
			},
		}),
	).toBe('fail')
	for (const job of Object.keys(needs)) {
		expect(verdict({ [job]: undefined })).toBe('fail')
		expect(verdict({ [job]: { ...needs[job], result: 'failure' } })).toBe(
			'fail',
		)
	}
	expect(verdict({ new_job: skipped })).toBe('fail')
	expect(verdict({ workers: success })).toBe('fail')
})
