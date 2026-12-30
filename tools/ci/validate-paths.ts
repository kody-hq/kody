import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { isExecutedDirectly } from '../node-runtime.ts'

// The fallback never accepts a local result. Use the checked-out merge's
// first parent for a PR, or the event's complete push / merge queue range.
export function comparisonBase(base: string | undefined) {
	if (!base || /^0{40}$/.test(base)) return 'HEAD^1'
	if (!/^[0-9a-f]{40}$/.test(base)) throw new Error('Invalid validation base.')
	return base
}

export function changedPaths(base: string, head: string) {
	return execFileSync(
		'git',
		['diff', '--name-only', '--no-renames', '-z', base, head, '--'],
		{
			encoding: 'utf8',
			maxBuffer: 16 * 1024 * 1024,
		},
	)
		.split('\0')
		.filter(Boolean)
}

const sharedInputs =
	/^(?:\.github\/|\.husky\/|patches\/|tools\/|packages\/(?:cli|dev-runtime|shared)\/|[^/]+$)/
// A change to an unrelated tool or workflow doesn't exercise the native hosts.
const nativeInputs =
	/^(?:packages\/(?:cli|desktop|shared|dev-runtime)\/|\.github\/actions\/(?:cli-windows|host-commands)\/|tools\/(?:execution-context-e2e\/|.*(?:desktop|host-commands|cli-))|patches\/|(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.nvmrc)$)/
const runtimeInputs =
	/^(?:packages\/(?:worker|platform-worker|runtime-worker|jobs-worker|highlight-worker|mock-servers\/cloudflare)\/|docs\/guides\/|e2e\/.*(?:storage|kody-dev))/

export function prPlatformLanes(paths: Array<string>) {
	const shared = paths.some((path) => sharedInputs.test(path))
	return {
		native: paths.some((path) => nativeInputs.test(path)),
		dev_runtime: shared || paths.some((path) => runtimeInputs.test(path)),
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const output = process.env.GITHUB_OUTPUT
	if (!output) throw new Error('Missing GITHUB_OUTPUT.')
	const base = comparisonBase(process.env.EVENT_BASE)
	const lanes = prPlatformLanes(changedPaths(base, 'HEAD'))
	appendFileSync(
		output,
		`native=${lanes.native}\ndev_runtime=${lanes.dev_runtime}\n`,
	)
}
