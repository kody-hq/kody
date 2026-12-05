import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	stableNodeAliases,
	stableNodePath,
	workingNodePath,
} from '../src/execution-context/node-path.js'
import { unsupportedNodeMessage } from '../src/node-engine.js'
import { autoUpdateProblem } from '../src/execution-context/auto-update.js'

const cellar = '/opt/homebrew/Cellar/node/26.13.1_4/bin/node'
const opt = '/opt/homebrew/opt/node/bin/node'

/** A file system of symlinks: each path resolves to its target. */
function fakeFs(links: Record<string, string>) {
	return {
		exists: (path: string) => path in links,
		realpath: (path: string) => links[path] ?? null,
		env: { PATH: '/usr/bin:/bin' },
		platform: 'darwin' as const,
	}
}

test('a Homebrew Cellar node is written into the service as its opt link', () => {
	const fs = fakeFs({ [cellar]: cellar, [opt]: cellar })
	assert.equal(stableNodePath(cellar, fs), opt)
	// node@22 stays on its own formula, so it keeps its major.
	const keg = '/usr/local/Cellar/node@22/22.19.0/bin/node'
	assert.deepEqual(stableNodeAliases(keg), [
		'/usr/local/opt/node@22/bin/node',
		'/usr/local/bin/node',
	])
	// No alias that resolves to the same binary: the versioned path stays.
	assert.equal(stableNodePath(cellar, fakeFs({ [cellar]: cellar })), cellar)
	assert.equal(
		stableNodePath(
			cellar,
			fakeFs({
				[cellar]: cellar,
				[opt]: '/opt/homebrew/Cellar/node/27/bin/node',
			}),
		),
		cellar,
	)
})

test('fnm and mise use their default and major aliases; nvm and the official installer keep their path', () => {
	const fnm =
		'/Users/me/.local/share/fnm/node-versions/v22.20.0/installation/bin/node'
	const fnmDefault = '/Users/me/.local/share/fnm/aliases/default/bin/node'
	assert.equal(
		stableNodePath(fnm, fakeFs({ [fnm]: fnm, [fnmDefault]: fnm })),
		fnmDefault,
	)
	const mise = '/home/me/.local/share/mise/installs/node/22.20.0/bin/node'
	const miseMajor = '/home/me/.local/share/mise/installs/node/22/bin/node'
	assert.equal(
		stableNodePath(mise, fakeFs({ [mise]: mise, [miseMajor]: mise })),
		miseMajor,
	)
	// `fnm use` puts a per-shell link on PATH that a reboot removes: never written.
	const multishell = '/run/user/1000/fnm_multishells/123_456/bin/node'
	assert.equal(
		stableNodePath(multishell, {
			...fakeFs({ [multishell]: fnm, [fnm]: fnm }),
			env: { PATH: '/run/user/1000/fnm_multishells/123_456/bin' },
		}),
		fnm,
	)
	// nvm-windows runs node through its stable symlink folder: kept as is.
	const nvmWindows = 'C:\\Program Files\\nodejs\\node.exe'
	assert.equal(
		stableNodePath(nvmWindows, {
			exists: () => true,
			realpath: () => 'C:\\nvm\\v22.20.0\\node.exe',
			platform: 'win32',
		}),
		nvmWindows,
	)
	const nvm = '/home/me/.nvm/versions/node/v22.20.0/bin/node'
	assert.equal(stableNodePath(nvm, fakeFs({ [nvm]: nvm })), nvm)
	const official = '/usr/local/bin/node'
	assert.equal(
		stableNodePath(official, fakeFs({ [official]: official })),
		official,
	)
})

test('once an upgrade deleted the running node, the stable alias or PATH node takes over', () => {
	const fs = fakeFs({ [opt]: '/opt/homebrew/Cellar/node/27.0.0/bin/node' })
	assert.equal(workingNodePath(cellar, fs), opt)
	assert.equal(
		workingNodePath(cellar, fakeFs({ '/usr/bin/node': '/usr/bin/node' })),
		'/usr/bin/node',
	)
	assert.equal(workingNodePath(cellar, fakeFs({})), null)
	assert.equal(
		workingNodePath('C:\\nodejs\\node.exe', {
			exists: (path) => path === 'C:\\tools\\node.exe',
			env: { Path: 'C:\\tools;relative' },
			platform: 'win32',
		}),
		'C:\\tools\\node.exe',
	)
})

test('an unsupported Node.js major is named with the fix', () => {
	assert.equal(
		unsupportedNodeMessage({
			version: '26.13.1',
			nodePath: opt,
			cliVersion: '3.72.0',
		}),
		null,
	)
	assert.equal(
		unsupportedNodeMessage({
			version: '20.11.0',
			nodePath: opt,
			cliVersion: '3.72.0',
		}),
		`kody 3.72.0 needs Node.js 22.19 or newer, but ${opt} is v20.11.0. Install Node.js 22.19 or newer, then run: kody daemon install`,
	)
})

test('the last failed auto-update is a problem until the daemon runs that version', () => {
	const error = `kody 3.71.12 did not start (kody version printed: spawn ${cellar} ENOENT)`
	const state = {
		lastLatest: '3.71.12',
		lastError: null,
		failures: {
			'3.71.12': { count: 2, nextAttemptAt: '2026-12-05T20:00:00.000Z', error },
		},
	}
	const problem = autoUpdateProblem(state, '3.71.8')
	assert.equal(problem?.code, 'auto-update-failed')
	assert.equal(problem?.fix, 'kody update')
	assert.match(
		problem!.message,
		/could not move to kody 3\.71\.12 \(2 attempt\(s\), next try after/,
	)
	assert.ok(problem!.message.includes(error))
	assert.equal(autoUpdateProblem(state, '3.71.12'), null)
	assert.match(
		autoUpdateProblem(
			{ lastError: 'npm registry answered 503', lastCheckAt: 'now' },
			'3.71.8',
		)!.message,
		/last auto-update check \(now\) failed: npm registry answered 503/,
	)
	assert.equal(autoUpdateProblem({}, '3.71.8'), null)
})
