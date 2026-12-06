import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { TestSpecification } from 'vitest/node'
import { isExecutedDirectly } from '../node-runtime.ts'
import { unitTestProjects } from '../unit-test-projects.ts'

function changedPaths(base: string, head: string) {
	return execFileSync(
		'git',
		['diff', '--name-only', '--no-renames', '-z', base, head, '--'],
		{
			encoding: 'utf8',
		},
	)
		.split('\0')
		.filter(Boolean)
}

const sharedInputs =
	/^(?:\.github\/|\.husky\/|patches\/|tools\/|packages\/(?:cli|dev-runtime|shared)\/|[^/]+$)/
const windowsInputs = /^packages\/desktop\//
const runtimeInputs =
	/^(?:packages\/(?:worker|platform-worker|runtime-worker|jobs-worker|highlight-worker|mock-servers\/cloudflare)\/|docs\/guides\/|e2e\/.*(?:storage|kody-dev))/

export function prPlatformLanes(paths: Array<string>) {
	const shared = paths.some((path) => sharedInputs.test(path))
	return {
		windows: shared || paths.some((path) => windowsInputs.test(path)),
		dev_runtime: shared || paths.some((path) => runtimeInputs.test(path)),
	}
}

const shadowSafeSource =
	/^packages\/(?:worker|runtime-worker|platform-worker|cli)\/src\/.+\.[cm]?[jt]sx?$/
const shadowSharedPath =
	/(?:^|\/)(?:test-support|migrations|config|fixtures)(?:\/|\.)/

export function shadowSelection(
	prPaths: Array<string>,
	basePaths: Array<string>,
) {
	return [...prPaths, ...basePaths].some(
		(path) => !shadowSafeSource.test(path) || shadowSharedPath.test(path),
	)
		? 'full'
		: 'related'
}

export function testsAffectedByBoth<T>(
	pr: ReadonlyArray<T>,
	base: ReadonlyArray<T>,
	key: (test: T) => string,
) {
	const prKeys = new Set(pr.map(key))
	return base.filter((test) => prKeys.has(key(test)))
}

async function runRelatedShadow(pr: Array<string>, base: Array<string>) {
	if (!pr.length || !base.length) return
	const { createVitest } = await import('vitest/node')
	const options = {
		watch: false,
		project: ['node-unit', 'workers-unit'].flatMap(unitTestProjects),
		passWithNoTests: true,
	}
	const key = (spec: TestSpecification) =>
		JSON.stringify([spec.project.name, spec.moduleId])
	const prVitest = await createVitest('test', {
		...options,
		related: pr.map((p) => resolve(p)),
	})
	let prSpecs
	try {
		prSpecs = await prVitest.getRelevantTestSpecifications()
	} finally {
		await prVitest.close()
	}
	const baseVitest = await createVitest('test', {
		...options,
		related: base.map((p) => resolve(p)),
	})
	try {
		const baseSpecs = await baseVitest.getRelevantTestSpecifications()
		const tests = testsAffectedByBoth(prSpecs, baseSpecs, key)
		console.log(
			`Shadow selection: ${tests.length} unit test file(s) affected on both sides.`,
		)
		if (tests.length) await baseVitest.runTestSpecifications(tests)
	} finally {
		await baseVitest.close()
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const output = process.env.GITHUB_OUTPUT
	if (!output) throw new Error('Missing GITHUB_OUTPUT.')
	if (process.argv[2] === 'shadow') {
		const base = process.env.QUEUE_BASE
		const ref = process.env.GITHUB_REF
		const pr = /^refs\/heads\/gh-readonly-queue\/main\/pr-(\d+)-/.exec(
			ref ?? '',
		)?.[1]
		if (!/^[0-9a-f]{40}$/.test(base ?? '') || !pr)
			throw new Error('Cannot resolve the queue base or PR.')
		execFileSync(
			'git',
			['fetch', '--no-tags', 'origin', `refs/pull/${pr}/head`],
			{ stdio: 'inherit' },
		)
		const prHead = execFileSync('git', ['rev-parse', 'FETCH_HEAD'], {
			encoding: 'utf8',
		}).trim()
		const queueTree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
			encoding: 'utf8',
		}).trim()
		const singlePr = spawnSync(
			'git',
			['merge-tree', '--write-tree', base!, prHead],
			{
				encoding: 'utf8',
			},
		)
		if (singlePr.status !== 0 || singlePr.stdout.trim() !== queueTree) {
			console.log(
				'Queue tree includes changes outside the PR and event base. Using the full verdict.',
			)
			appendFileSync(output, 'mode=full\n')
		} else {
			const ancestor = execFileSync('git', ['merge-base', base!, prHead], {
				encoding: 'utf8',
			}).trim()
			const prPaths = changedPaths(ancestor, prHead)
			const basePaths = changedPaths(ancestor, base!)
			const mode = [...prPaths, ...basePaths].some((path) => !existsSync(path))
				? 'full'
				: shadowSelection(prPaths, basePaths)
			appendFileSync(output, `mode=${mode}\n`)
			if (mode === 'related') await runRelatedShadow(prPaths, basePaths)
		}
	} else {
		const lanes = prPlatformLanes(changedPaths('HEAD^1', 'HEAD'))
		appendFileSync(
			output,
			`windows=${lanes.windows}\ndev_runtime=${lanes.dev_runtime}\n`,
		)
	}
}
