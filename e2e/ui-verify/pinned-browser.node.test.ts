import { createRequire } from 'node:module'
import { expect, test } from 'vitest'
import {
	pinnedBrowserImage,
	pinnedBrowserMissingMessage,
	pinnedBrowserRequired,
	pinnedBrowserRunArgs,
	visualChecksSkippedNote,
} from './pinned-browser.ts'

const { version } = createRequire(import.meta.url)(
	'@playwright/test/package.json',
)

test('pinned browser matches the installed Playwright and stays on loopback', () => {
	const args = pinnedBrowserRunArgs({ name: 'ui-verify', port: 4100 })
	expect(pinnedBrowserImage).toBe(
		`mcr.microsoft.com/playwright:v${version}-noble`,
	)
	expect(args).toContain(`playwright@${version}`)
	expect(args[args.indexOf('--publish') + 1]).toBe('127.0.0.1:4100:4100')
	expect(args.slice(args.indexOf('run-server'))).toEqual([
		'run-server',
		'--port',
		'4100',
		'--host',
		'0.0.0.0',
	])
})

test('visual diffs are only required in CI, with --require-docker, or for --update', () => {
	const local = { update: false, requireDocker: false }
	expect(pinnedBrowserRequired({ ...local, env: {} })).toBe(false)
	expect(pinnedBrowserRequired({ ...local, env: { CI: 'false' } })).toBe(false)
	expect(pinnedBrowserRequired({ ...local, env: { CI: '0' } })).toBe(false)
	expect(pinnedBrowserRequired({ ...local, env: { CI: 'true' } })).toBe(true)
	expect(
		pinnedBrowserRequired({ ...local, requireDocker: true, env: {} }),
	).toBe(true)
	expect(pinnedBrowserRequired({ ...local, update: true, env: {} })).toBe(true)
})

test('missing-Docker messages never tell anyone to start or install Docker', () => {
	const messages = [
		visualChecksSkippedNote,
		pinnedBrowserMissingMessage({ update: false }),
		pinnedBrowserMissingMessage({ update: true }),
	]
	for (const message of messages) {
		expect(message).toMatch(/Do not install Docker/)
		const rest = message.replaceAll('Do not install Docker', '')
		expect(rest).not.toMatch(
			/\b(start|install|run|launch|open)\s+(docker|colima|lima|a vm)/i,
		)
	}
})
