import { expect, test } from 'vitest'
import {
	inspectInstalledLockfile,
	parseDependencyLockfile,
} from './check-installed-lockfile.ts'

const envDocument = `---
lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies:
      pnpm:
        specifier: '>=12.30.1'
        version: 12.30.1
`

function lockfile(input: { zod: string; patchHash: string }) {
	return `lockfileVersion: '9.0'
patchedDependencies:
  zod@${input.zod}: ${input.patchHash}
importers:
  .:
    devDependencies:
      zod:
        specifier: ${input.zod}
        version: ${input.zod}(patch_hash=${input.patchHash})
packages:
  zod@${input.zod}:
    resolution: {integrity: sha512-x}
snapshots:
  zod@${input.zod}(patch_hash=${input.patchHash}): {}
`
}

test('install:check reads the dependency document after the env document', () => {
	const parsed = parseDependencyLockfile(
		`${envDocument}---\n${lockfile({ zod: '4.6.6', patchHash: 'a' })}`,
	)
	expect(parsed.patchedDependencies).toEqual({ 'zod@4.6.6': 'a' })
})

test('install:check passes when node_modules matches pnpm-lock.yaml', () => {
	const current = lockfile({ zod: '4.6.6', patchHash: 'a' })
	expect(
		inspectInstalledLockfile({
			wanted: `${envDocument}---\n${current}`,
			installed: current,
		}),
	).toEqual({ ok: true, detail: 'installed dependencies match pnpm-lock.yaml' })
})

test('install:check names the lockfile sections an old install misses', () => {
	const result = inspectInstalledLockfile({
		wanted: lockfile({ zod: '4.6.6', patchHash: 'b' }),
		installed: lockfile({ zod: '4.6.6', patchHash: 'a' }),
	})
	expect(result.ok).toBe(false)
	expect(result.detail).toBe(
		'Installed dependencies do not match pnpm-lock.yaml (patchedDependencies, importers, snapshots differ). Run `pnpm install`.',
	)
})

test('install:check fails when node_modules was not installed by pnpm', () => {
	expect(
		inspectInstalledLockfile({
			wanted: lockfile({ zod: '4.6.6', patchHash: 'a' }),
			installed: null,
		}).ok,
	).toBe(false)
})
