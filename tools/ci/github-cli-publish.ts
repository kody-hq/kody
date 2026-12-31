// The release branch contains the finished public CLI, never a workspace
// install or a script from an application checkout.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isExecutedDirectly } from '../node-runtime.ts'
import { waitForNpmPackage } from '../npm-release-readiness.ts'
import { devRuntimeContractTag } from '../../packages/cli/src/dev/runtime-contract.ts'

export const cliName = '@kodycodes/cli'
export const cliBranch = 'kody-release-cli'
export function versionParts(version: string) {
	if (
		!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
		!version.split('.').every((n) => Number.isSafeInteger(Number(n)))
	)
		throw new Error('Supply a stable CLI version.')
	return version.split('.').map(Number)
}

type Registry = {
	'dist-tags': Record<string, string>
	versions: Record<string, { gitHead?: string }>
}
export function publishStep(registry: Registry, version: string, head: string) {
	const latest = registry['dist-tags'].latest
	if (!latest) throw new Error('Missing published CLI version.')
	const target = versionParts(version)
	const current = versionParts(latest)
	if ((target.map((n, i) => n - current[i]!).find(Boolean) ?? 0) < 0)
		throw new Error('A newer CLI is already published.')
	const existing = registry.versions[version]
	if (existing?.gitHead === head) return version === latest ? 'done' : 'promote'
	if (existing || version === latest)
		throw new Error('This version already belongs to another release.')
	return 'publish'
}

async function registry() {
	const response = await fetch('https://registry.npmjs.org/@kodycodes%2fcli', {
		cache: 'no-store',
		signal: AbortSignal.timeout(30_000),
	})
	if (!response.ok) throw new Error('Could not read the public CLI release.')
	return (await response.json()) as Registry
}
async function publish() {
	const head = process.env.GITHUB_SHA
	if (
		!head ||
		!/^[a-f0-9]{40}$/.test(head) ||
		process.env.GITHUB_REPOSITORY !== 'kody-hq/kody' ||
		process.env.GITHUB_REF !== 'refs/heads/' + cliBranch ||
		process.env.GITHUB_EVENT_NAME !== 'push' ||
		process.env.GITHUB_ACTIONS !== 'true' ||
		execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !==
			head
	)
		throw new Error('Only the approved GitHub release branch can publish.')
	const cwd = 'packages/cli'
	const manifest = JSON.parse(readFileSync(cwd + '/package.json', 'utf8'))
	const { name, version } = manifest
	if (
		name !== cliName ||
		typeof version !== 'string' ||
		manifest.scripts ||
		manifest.publishConfig?.access !== 'public'
	)
		throw new Error('Unexpected package.')
	const npm = (...args: Array<string>) =>
		execFileSync('npm', args, {
			cwd,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'inherit'],
		}).trim()
	if (npm('--version') !== '11.21.3')
		throw new Error('Use the pinned npm release client.')
	const runtime = '@kodycodes/dev-runtime'
	const available = JSON.parse(
		npm('view', runtime + '@' + devRuntimeContractTag, 'version', '--json'),
	)
	versionParts(available)
	const step = publishStep(await registry(), version, head)
	if (step === 'done') return
	await waitForNpmPackage(runtime, available)
	if (step === 'publish')
		npm(
			'publish',
			'--access',
			'public',
			'--provenance',
			'--ignore-scripts',
			'--tag',
			'next',
		)
	await waitForNpmPackage(name, version)
	const ready = publishStep(await registry(), version, head)
	if (ready === 'done') return
	if (ready !== 'promote')
		throw new Error(
			'The published version could not be confirmed for this release.',
		)
	npm('dist-tag', 'add', name + '@' + version, 'latest')
	if (
		JSON.parse(
			npm('view', name + '@latest', 'version', '--json', '--prefer-online'),
		) !== version
	)
		throw new Error('Check the latest CLI tag before retrying.')
}
if (isExecutedDirectly(import.meta.url)) await publish()
