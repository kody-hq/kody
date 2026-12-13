import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

const script = path.resolve(import.meta.dirname, 'prepare-e2e-env.ts')
const exampleContents = 'COOKIE_SECRET=example-secret\nAPP_NAME=kody\n'

async function createWorkspaceFixture(env?: string) {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'kody-e2e-env-'))
	const workerDir = path.join(directory, 'packages', 'worker')
	await mkdir(workerDir, { recursive: true })
	await writeFile(path.join(workerDir, '.env.example'), exampleContents)
	const envPath = path.join(workerDir, '.env')
	if (env !== undefined) await writeFile(envPath, env)
	return {
		prepare: () =>
			spawnSync(process.execPath, [script], {
				cwd: directory,
				encoding: 'utf8',
			}),
		readEnv: () => readFile(envPath, 'utf8'),
		[Symbol.asyncDispose]: () =>
			rm(directory, { recursive: true, force: true }),
	}
}

test('fresh setup copies .env.example and re-runs are idempotent', async () => {
	await using fixture = await createWorkspaceFixture()
	expect(fixture.prepare().status).toBe(0)
	expect(await fixture.readEnv()).toBe(exampleContents)
	expect(fixture.prepare().status).toBe(0)
	expect(await fixture.readEnv()).toBe(exampleContents)
})

test('an existing .env with COOKIE_SECRET is left byte-for-byte unchanged', async () => {
	const developerEnv =
		'# local overrides\nCOOKIE_SECRET="developer-secret"\nGITHUB_TOKEN=dev\n'
	await using fixture = await createWorkspaceFixture(developerEnv)
	expect(fixture.prepare().status).toBe(0)
	expect(fixture.prepare().status).toBe(0)
	expect(await fixture.readEnv()).toBe(developerEnv)
})

test('an existing .env without COOKIE_SECRET keeps its values and backfills once', async () => {
	await using fixture = await createWorkspaceFixture(
		'GITHUB_TOKEN=dev\nCOOKIE_SECRET=\n',
	)
	expect(fixture.prepare().status).toBe(0)
	const backfilled = await fixture.readEnv()
	expect(backfilled).toBe('GITHUB_TOKEN=dev\nCOOKIE_SECRET=example-secret\n')
	expect(fixture.prepare().status).toBe(0)
	expect(await fixture.readEnv()).toBe(backfilled)
})
