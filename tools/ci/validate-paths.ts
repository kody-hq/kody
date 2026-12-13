import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { isExecutedDirectly } from '../node-runtime.ts'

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

if (isExecutedDirectly(import.meta.url)) {
	const output = process.env.GITHUB_OUTPUT
	if (!output) throw new Error('Missing GITHUB_OUTPUT.')
	const lanes = prPlatformLanes(changedPaths('HEAD^1', 'HEAD'))
	appendFileSync(
		output,
		`windows=${lanes.windows}\ndev_runtime=${lanes.dev_runtime}\n`,
	)
}
