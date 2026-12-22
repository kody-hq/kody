import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { writeLocalSiblingDevConfig } from './local-sibling-dev-config.ts'

test('writeLocalSiblingDevConfig falls back to origin .env when forwarded keys are unset in process.env', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'kody-sibling-dev-config-'))
	const previousKeys = {
		COOKIE_SECRET: process.env.COOKIE_SECRET,
		SECRET_STORE_KEY: process.env.SECRET_STORE_KEY,
		ECP_FRAME_SIGNING_KEYS: process.env.ECP_FRAME_SIGNING_KEYS,
		PACKAGE_APP_BASE_URL: process.env.PACKAGE_APP_BASE_URL,
		VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
		VAPID_SUBJECT: process.env.VAPID_SUBJECT,
	}
	delete process.env.COOKIE_SECRET
	delete process.env.SECRET_STORE_KEY
	delete process.env.ECP_FRAME_SIGNING_KEYS
	delete process.env.VAPID_PRIVATE_KEY
	delete process.env.VAPID_SUBJECT
	process.env.PACKAGE_APP_BASE_URL = 'http://override.localhost:3742'
	try {
		const platformDir = path.join(root, 'packages', 'platform-worker')
		const workerDir = path.join(root, 'packages', 'worker')
		await mkdir(platformDir, { recursive: true })
		await mkdir(workerDir, { recursive: true })
		const configPath = path.join(platformDir, 'wrangler.jsonc')
		await writeFile(
			configPath,
			JSON.stringify({
				name: 'kody-platform',
				env: {
					development: {
						vars: {
							PACKAGE_APP_BASE_URL: 'https://kody.run',
						},
					},
				},
			}),
		)
		await writeFile(
			path.join(workerDir, '.env'),
			[
				'COOKIE_SECRET=cookie-from-dotenv',
				'SECRET_STORE_KEY=secret-from-dotenv',
				'ECP_FRAME_SIGNING_KEYS=[{"kid":"local-1","secret":"ecp-from-dotenv"}]',
				'PACKAGE_APP_BASE_URL=http://dotenv.localhost:3742',
				'VAPID_PRIVATE_KEY=local-test-key',
				'VAPID_SUBJECT=mailto:local@example.test',
			].join('\n'),
		)

		const outputPath = await writeLocalSiblingDevConfig({
			configPath,
			envName: 'development',
			mainWorkerDevName: 'kody-development',
			port: '3742',
		})
		const generated = JSON.parse(await readFile(outputPath, 'utf8')) as {
			env: { development: { vars: Record<string, string> } }
		}
		expect(generated.env.development.vars.COOKIE_SECRET).toBe(
			'cookie-from-dotenv',
		)
		expect(generated.env.development.vars.SECRET_STORE_KEY).toBe(
			'secret-from-dotenv',
		)
		expect(generated.env.development.vars.ECP_FRAME_SIGNING_KEYS).toBe(
			'[{"kid":"local-1","secret":"ecp-from-dotenv"}]',
		)
		expect(generated.env.development.vars.PACKAGE_APP_BASE_URL).toBe(
			'http://override.localhost:3742',
		)
		expect(generated.env.development.vars).toMatchObject({
			VAPID_PRIVATE_KEY: 'local-test-key',
			VAPID_SUBJECT: 'mailto:local@example.test',
		})

		await writeFile(
			configPath,
			JSON.stringify({ name: 'kody-runtime', env: { development: {} } }),
		)
		const runtimePath = await writeLocalSiblingDevConfig({
			configPath,
			envName: 'development',
			mainWorkerDevName: 'kody-development',
			port: '3742',
		})
		const runtime = JSON.parse(await readFile(runtimePath, 'utf8'))
		expect(runtime.env.development.vars).not.toHaveProperty('VAPID_PRIVATE_KEY')
		expect(runtime.env.development.vars).not.toHaveProperty('VAPID_SUBJECT')
	} finally {
		for (const [key, value] of Object.entries(previousKeys)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
		await rm(root, { recursive: true, force: true })
	}
})

test('writeLocalSiblingDevConfig strips quotes and trailing inline comments in origin .env fallback', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'kody-sibling-dev-config-'))
	const previousKeys = {
		SECRET_STORE_KEY: process.env.SECRET_STORE_KEY,
		ECP_FRAME_SIGNING_KEYS: process.env.ECP_FRAME_SIGNING_KEYS,
	}
	delete process.env.SECRET_STORE_KEY
	delete process.env.ECP_FRAME_SIGNING_KEYS
	try {
		const platformDir = path.join(root, 'packages', 'platform-worker')
		const workerDir = path.join(root, 'packages', 'worker')
		await mkdir(platformDir, { recursive: true })
		await mkdir(workerDir, { recursive: true })
		const configPath = path.join(platformDir, 'wrangler.jsonc')
		await writeFile(
			configPath,
			JSON.stringify({
				name: 'kody-platform',
				env: { development: { vars: {} } },
			}),
		)
		await writeFile(
			path.join(workerDir, '.env'),
			[
				'SECRET_STORE_KEY="secret-from-dotenv" # inline comment',
				`ECP_FRAME_SIGNING_KEYS='[{"kid":"ecp-frame-test-1","secret":"ecp-from-dotenv"}]' # local key`,
			].join('\n'),
		)

		const outputPath = await writeLocalSiblingDevConfig({
			configPath,
			envName: 'development',
			mainWorkerDevName: 'kody-development',
			port: '3742',
		})
		const generated = JSON.parse(await readFile(outputPath, 'utf8')) as {
			env: { development: { vars: Record<string, string> } }
		}
		expect(generated.env.development.vars.SECRET_STORE_KEY).toBe(
			'secret-from-dotenv',
		)
		expect(generated.env.development.vars.ECP_FRAME_SIGNING_KEYS).toBe(
			'[{"kid":"ecp-frame-test-1","secret":"ecp-from-dotenv"}]',
		)
	} finally {
		for (const [key, value] of Object.entries(previousKeys)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
		await rm(root, { recursive: true, force: true })
	}
})
