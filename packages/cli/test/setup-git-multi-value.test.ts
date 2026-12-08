import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	installGitCredentialConfig,
	refreshGitCredentialHelperPinIfNeeded,
} from '../src/setup-git.js'

const helperKey = 'credential.https://kody.codes.helper'
const stalePin = '!npx -y @kodycodes/cli@3.46.6 git-credential'
const currentPin = '!npx -y @kodycodes/cli@3.70.0 git-credential'

function withScratchGlobalConfig<T>(
	helperLines: Array<string>,
	run: () => T,
): T {
	const dir = mkdtempSync(join(tmpdir(), 'kody-git-multi-value-'))
	const file = join(dir, 'gitconfig')
	writeFileSync(
		file,
		`[credential "https://kody.codes"]\n${helperLines.map((line) => `\t${line}\n`).join('')}`,
	)
	const saved = {
		GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
		GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM,
		GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
	}
	process.env.GIT_CONFIG_GLOBAL = file
	process.env.GIT_CONFIG_SYSTEM = '/dev/null'
	process.env.GIT_CONFIG_NOSYSTEM = '1'
	try {
		return run()
	} finally {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
}

function globalHelperValues(): Array<string> {
	const result = spawnSync(
		'git',
		['config', '--global', '--get-all', '-z', helperKey],
		{ encoding: 'utf8', env: process.env },
	)
	assert.equal(result.status, 0, result.stderr)
	return result.stdout.split('\0').slice(0, -1)
}

function refreshToCurrentPin(): boolean {
	return refreshGitCredentialHelperPinIfNeeded({
		mcpUrl: 'https://kody.codes/mcp',
		packageVersion: '3.70.0',
		which: () => undefined,
		entryPath: '/Users/kent/.npm/_npx/abc/node_modules/.bin/kody',
	})
}

test('pin refresh rewrites a stale pin after the empty reset entry and keeps it first', () => {
	withScratchGlobalConfig(['helper =', `helper = ${stalePin}`], () => {
		assert.equal(refreshToCurrentPin(), true)
		assert.deepEqual(globalHelperValues(), ['', currentPin])
	})
})

test('pin refresh leaves an already-current pin after the empty reset entry alone', () => {
	withScratchGlobalConfig(['helper =', `helper = ${currentPin}`], () => {
		assert.equal(refreshToCurrentPin(), false)
		assert.deepEqual(globalHelperValues(), ['', currentPin])
	})
})

test('pin refresh still rewrites a single stale pin', () => {
	withScratchGlobalConfig([`helper = ${stalePin}`], () => {
		assert.equal(refreshToCurrentPin(), true)
		assert.deepEqual(globalHelperValues(), [currentPin])
	})
})

test('pin refresh collapses every Kody entry into one and leaves other helpers in place', () => {
	withScratchGlobalConfig(
		[
			'helper =',
			`helper = ${stalePin}`,
			'helper = osxkeychain',
			'helper = !npx -y @kodycodes/cli@1 git-credential',
		],
		() => {
			assert.equal(refreshToCurrentPin(), true)
			assert.deepEqual(globalHelperValues(), ['', 'osxkeychain', currentPin])
		},
	)
})

test('installGitCredentialConfig (auth setup-git) replaces only the Kody entry', () => {
	withScratchGlobalConfig(['helper =', `helper = ${stalePin}`], () => {
		installGitCredentialConfig({
			host: 'kody.codes',
			helperCommand: currentPin,
		})
		assert.deepEqual(globalHelperValues(), ['', currentPin])
		installGitCredentialConfig({
			host: 'kody.codes',
			helperCommand: currentPin,
		})
		assert.deepEqual(globalHelperValues(), ['', currentPin])
	})
})

test('installGitCredentialConfig adds the helper after unrelated entries', () => {
	withScratchGlobalConfig(['helper =', 'helper = osxkeychain'], () => {
		installGitCredentialConfig({
			host: 'kody.codes',
			helperCommand: currentPin,
		})
		assert.deepEqual(globalHelperValues(), ['', 'osxkeychain', currentPin])
	})
})

test('installGitCredentialConfig moves the helper after a trailing empty reset', () => {
	withScratchGlobalConfig([`helper = ${stalePin}`, 'helper ='], () => {
		installGitCredentialConfig({
			host: 'kody.codes',
			helperCommand: currentPin,
		})
		assert.deepEqual(globalHelperValues(), ['', currentPin])
	})
})

test('pin refresh leaves a custom git-credential-kody-* helper alone', () => {
	const custom = '!/usr/local/bin/git-credential-kody-sso'
	withScratchGlobalConfig(
		['helper =', `helper = ${stalePin}`, `helper = ${custom}`],
		() => {
			assert.equal(refreshToCurrentPin(), true)
			assert.deepEqual(globalHelperValues(), ['', currentPin, custom])
		},
	)
})
