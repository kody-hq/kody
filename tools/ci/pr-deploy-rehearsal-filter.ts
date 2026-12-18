import { isExecutedDirectly } from '../node-runtime.ts'

/**
 * Classify whether a pull request touches deploy/CI workflow files, deploy
 * scripts, wrangler configuration, or database migrations and therefore must
 * run the end-to-end isolated rehearsal deploy before merge.
 */

const testFilePattern =
	/(?:^|\/)[^/]+\.(?:node\.test|workers\.test|test|spec)\.[cm]?[jt]sx?$/

const deployWorkflowPrefixes = [
	'.github/workflows/',
	'.github/actions/',
] as const

const deployScriptPrefixes = ['tools/ci/', 'patches/wrangler+'] as const

export const packageAppRehearsalPaths = [
	'tools/ci/package-app-release.ts',
	'tools/build-app-front.ts',
	'packages/worker/src/package-app-front.ts',
	'packages/worker/src/package-app-http.ts',
	'packages/worker/src/app-compute-worker.ts',
	'packages/worker/src/app-compute-binding.ts',
]

const deployScriptExactPaths = new Set([
	'wrangler-env.ts',
	'tools/deploy.ts',
	'tools/node-runtime.ts',
	'tools/origin-worker-config.ts',
	'tools/check-worker-startup-bundles.ts',
	...packageAppRehearsalPaths,
	'tools/check-deploy-guardrails.ts',
	'tools/check-workflow-refs.ts',
	'tools/retain-client-assets.ts',
	'tools/wrangler-env-config.ts',
	'tools/wrangler-d1-execute.ts',
	'tools/write-generated-config.ts',
])

const wranglerConfigPattern = /(?:^|\/)wrangler(?:\.[^/]+)?\.jsonc?$/
const ignoredWranglerPrefixes = [
	'packages/mock-servers/',
	'tools/files-spike/',
] as const

const migrationDirectoryPattern = /^packages\/[^/]+\/(?:audit-)?migrations\//
const migrationToolPrefixes = ['tools/migration-ledger/'] as const
const migrationToolExactPaths = new Set([
	'tools/check-migrations.ts',
	'tools/check-migration-prefix-against-main.ts',
	'tools/open-pull-request-migration-prefixes.ts',
	'tools/migration-repairs.json',
])

function normalizePath(file: string): string {
	return file.trim().replace(/^\.\//, '')
}

function startsWithAny(file: string, prefixes: ReadonlyArray<string>): boolean {
	return prefixes.some((prefix) => file.startsWith(prefix))
}

export function isPrDeployRehearsalPath(rawPath: string): boolean {
	const file = normalizePath(rawPath)
	if (!file) return false
	if (testFilePattern.test(file)) return false

	if (startsWithAny(file, deployWorkflowPrefixes)) return true
	if (
		startsWithAny(file, deployScriptPrefixes) ||
		deployScriptExactPaths.has(file)
	) {
		return true
	}
	if (
		wranglerConfigPattern.test(file) &&
		!startsWithAny(file, ignoredWranglerPrefixes)
	) {
		return true
	}
	if (
		migrationDirectoryPattern.test(file) ||
		startsWithAny(file, migrationToolPrefixes) ||
		migrationToolExactPaths.has(file)
	) {
		return true
	}
	return false
}

export type PrDeployRehearsalDecision = {
	required: boolean
	matchedPaths: Array<string>
	reason: string
}

export function classifyPrDeployRehearsalPaths(
	paths: ReadonlyArray<string>,
): PrDeployRehearsalDecision {
	const matchedPaths: Array<string> = []
	const seen = new Set<string>()
	for (const rawPath of paths) {
		const file = normalizePath(rawPath)
		if (!file || seen.has(file)) continue
		seen.add(file)
		if (isPrDeployRehearsalPath(file)) {
			matchedPaths.push(file)
		}
	}

	if (matchedPaths.length === 0) {
		return {
			required: false,
			matchedPaths: [],
			reason: 'No deploy, CI workflow, wrangler, or migration paths changed',
		}
	}

	const sample = matchedPaths.slice(0, 5).join(', ')
	const suffix =
		matchedPaths.length > 5 ? ` (+${String(matchedPaths.length - 5)} more)` : ''
	return {
		required: true,
		matchedPaths,
		reason: `Matched ${String(matchedPaths.length)} deploy-rehearsal path(s): ${sample}${suffix}`,
	}
}

export function formatGitHubRehearsalOutputs(
	decision: PrDeployRehearsalDecision,
): string {
	const safeReason = decision.reason.replace(/[\r\n]+/g, ' ')
	return `required=${String(decision.required)}\nreason=${safeReason}\n`
}

async function readStdinPaths(): Promise<Array<string>> {
	const chunks: Array<string> = []
	process.stdin.setEncoding('utf8')
	for await (const chunk of process.stdin) {
		chunks.push(String(chunk))
	}
	const raw = chunks.join('')
	if (raw.includes('\0')) {
		return raw.split('\0').filter((path) => path.length > 0)
	}
	return raw
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
}

export async function main() {
	const paths = await readStdinPaths()
	const decision = classifyPrDeployRehearsalPaths(paths)
	process.stdout.write(formatGitHubRehearsalOutputs(decision))
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
