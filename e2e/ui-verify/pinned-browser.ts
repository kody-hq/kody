/**
 * Visual baselines are only comparable when every machine rasterizes text the
 * same way. `pnpm run ui:verify` therefore screenshots through Chromium inside
 * the official Playwright image (same browser, fonts, and FreeType everywhere)
 * and connects to it from the host test runner.
 */
import { createRequire } from 'node:module'

const playwrightVersion: string = createRequire(import.meta.url)(
	'@playwright/test/package.json',
).version

export const pinnedBrowserImage = `mcr.microsoft.com/playwright:v${playwrightVersion}-noble`

/** Set by tools/ui-verify.ts when the pinned browser is running. */
export const pinnedBrowserEndpointEnv = 'UI_VERIFY_WS_ENDPOINT'

export function pinnedBrowserEndpoint() {
	return process.env[pinnedBrowserEndpointEnv] || undefined
}

export const visualChecksSkippedNote = `Visual diffs skipped: Docker is not available here, so screenshots would not match baselines rendered in ${pinnedBrowserImage}. Axe and keyboard checks still ran. Visual baselines run in CI and on machines that already have Docker. Do not install Docker, a VM or a container runtime to run them.`

/** Makes ui:verify fail instead of skipping visual diffs when Docker is missing. */
export const requireDockerFlag = '--require-docker'

/**
 * Visual diffs are strict in CI, with `--require-docker`, and for `--update`
 * (baselines can only be rendered in the pinned browser). Everywhere else a
 * missing Docker skips them.
 */
export function pinnedBrowserRequired(input: {
	update: boolean
	requireDocker: boolean
	env: Record<string, string | undefined>
}) {
	const ci = input.env.CI
	return (
		input.update ||
		input.requireDocker ||
		(Boolean(ci) && ci !== 'false' && ci !== '0')
	)
}

export function pinnedBrowserMissingMessage(input: { update: boolean }) {
	return input.update
		? `ui:verify --update renders baselines in ${pinnedBrowserImage}, which needs Docker, and Docker is not available here. Baselines can only be updated in CI or on a machine that already has Docker. Do not install Docker, a VM or a container runtime for this; run pnpm run ui:verify without --update for the axe and keyboard checks.`
		: `ui:verify requires the pinned browser (${pinnedBrowserImage}) in this run (CI or ${requireDockerFlag}), and Docker is not available. Visual baselines run only in CI or where Docker already exists. Do not install Docker, a VM or a container runtime; run pnpm run ui:verify without ${requireDockerFlag} outside CI to skip visual diffs.`
}

export function pinnedBrowserRunArgs(input: { name: string; port: number }) {
	return [
		'run',
		'--detach',
		'--rm',
		'--init',
		'--ipc=host',
		'--name',
		input.name,
		'--publish',
		`127.0.0.1:${input.port}:${input.port}`,
		pinnedBrowserImage,
		'npx',
		'--yes',
		`playwright@${playwrightVersion}`,
		'run-server',
		'--port',
		String(input.port),
		'--host',
		'0.0.0.0',
	]
}
