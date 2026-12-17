import { relative } from 'node:path'
import type {
	FullConfig,
	Reporter,
	Suite,
	TestCase,
	TestRun,
} from '@playwright/test/reporter'
import { allocateTestShards } from './ci-shard.ts'

// Estimated seconds from Validate reports and local Linux runs, adjusted for
// fixture savings. Only list outliers at least 20s from the default weight.
// New tests and renamed tests still run, even when the matrix changes.
const seconds: Record<string, number> = {
	'browser-account-switch.spec.ts': 45,
	'connect-webhook-apply-team-org.spec.ts': 30,
	'credentials.spec.ts': 59,
	'file-browser-preferences.spec.ts': 1,
	'file-viewers.spec.ts': 6,
	'round-trip-budget.spec.ts': 84,
	'start/search-navigation.spec.ts': 46,
	'workspace-document.spec.ts': 11,
	'workspace-file-browser.spec.ts': 8,
	'workspace-office.spec.ts#creates a workbook from Files and reopens it': 163,
	'workspace-office.spec.ts#pastes workbook values and paints cell formatting': 132,
	'workspace-office.spec.ts#a custom conditional formula styles matching rows and responds to source edits': 33,
}

/** @public Playwright loads the reporter by config path. */
// oxlint-disable-next-line import/no-default-export -- Playwright loads reporters through their default export.
export default class E2eShardReporter implements Reporter {
	async preprocess({
		config,
		suite,
		testRun,
	}: {
		config: FullConfig
		suite: Suite
		testRun: TestRun
	}) {
		const shard = config.shard
		if (!shard) return
		testRun.skipSharding()
		const groups = new Map<string, Array<TestCase>>()
		for (const test of suite.allTests()) {
			const file = relative(config.rootDir, test.location.file).replaceAll(
				'\\',
				'/',
			)
			// Keep file-scoped fixtures together. Office has independent users
			// per test and takes longer than an entire shard on its own.
			const key =
				file === 'workspace-office.spec.ts' ? `${file}#${test.title}` : file
			const group = groups.get(key) ?? []
			group.push(test)
			groups.set(key, group)
		}
		const shards = allocateTestShards(
			Array.from(groups, ([key, tests]) => ({
				key,
				value: tests,
				weight: seconds[key] ?? (key.includes('#') ? 12 : 4 * tests.length),
			})),
			Array.from({ length: shard.total }, () => 1),
		)
		for (const [index, groups] of shards.entries()) {
			if (index + 1 === shard.current) continue
			for (const group of groups)
				for (const test of group) testRun.exclude(test)
		}
	}

	printsToStdio() {
		return false
	}
}
