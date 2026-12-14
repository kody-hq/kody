import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import {
	createFileBackend,
	deleteCredentials,
	fileStorePath,
	listStoredAccounts,
	listStoredOrgs,
	loadCredentials,
	saveCredentials,
	saveInteractiveLogin,
	setActiveCredentialAccount,
	type SecretBackend,
	type StoredCredentials,
} from '../src/store.js'

const apiUrl = 'https://api.kody.codes'
const sample: StoredCredentials = {
	version: 1,
	mcpUrl: 'https://kody.codes/mcp',
	resource: 'https://kody.codes/mcp',
	authorizationServerUrl: 'https://kody.codes',
	clientId: 'client-1',
	accessToken: 'access-1',
	refreshToken: 'refresh-1',
	tokenType: 'bearer',
	expiresAt: Date.now() + 60_000,
	scope: 'profile email',
	org: 'acme',
}

/** A keyring that keeps serving what it holds while rejecting writes and/or deletes. */
function readableKeyring(): SecretBackend & {
	value: string | null
	rejectWrites: boolean
	rejectDeletes: boolean
} {
	const keyring = {
		kind: 'keyring' as const,
		value: null as string | null,
		rejectWrites: false,
		rejectDeletes: false,
		get: () => keyring.value,
		set(value: string) {
			if (keyring.rejectWrites) throw new Error('setPassword failed')
			keyring.value = value
		},
		delete() {
			if (keyring.rejectDeletes) throw new Error('deleteCredential failed')
			const had = keyring.value !== null
			keyring.value = null
			return had
		},
	}
	return keyring
}

function setup() {
	const keyring = readableKeyring()
	const path = join(mkdtempSync(join(tmpdir(), 'kody-store-')), 'creds.json')
	return {
		keyring,
		resolution: { createKeyring: () => keyring, fileStorePath: () => path },
	}
}

const token = (resolution: ReturnType<typeof setup>['resolution']) =>
	loadCredentials(sample.mcpUrl, undefined, resolution, { apiUrl })?.accessToken

test('save lands in the file when a readable keyring rejects writes but accepts the delete', () => {
	const { keyring, resolution } = setup()
	saveCredentials(sample, undefined, resolution, { apiUrl })
	keyring.rejectWrites = true
	const saved = saveCredentials(
		{ ...sample, accessToken: 'access-2' },
		undefined,
		resolution,
		{ apiUrl },
	)
	assert.equal(saved.backend.kind, 'file')
	assert.equal(keyring.value, null)
	assert.equal(token(resolution), 'access-2')
})

test('save surfaces the conflict when a readable keyring rejects writes and deletes', () => {
	const { keyring, resolution } = setup()
	saveCredentials(sample, undefined, resolution, { apiUrl })
	keyring.rejectWrites = true
	keyring.rejectDeletes = true
	assert.throws(
		() =>
			saveCredentials(
				{ ...sample, accessToken: 'access-2' },
				undefined,
				resolution,
				{ apiUrl },
			),
		/still holds an older login/,
	)
	assert.equal(token(resolution), 'access-1')
})

test('account switch is only reported once ordinary resolution returns the new account', () => {
	for (const rejectDeletes of [false, true]) {
		const { keyring, resolution } = setup()
		const first = { id: 'a'.repeat(64) }
		const second = { id: 'b'.repeat(64) }
		for (const identity of [first, second]) {
			saveInteractiveLogin(
				{ ...sample, accessToken: identity.id },
				{ apiUrl, identity, resolution },
			)
		}
		keyring.rejectWrites = true
		keyring.rejectDeletes = rejectDeletes
		const active = () =>
			listStoredAccounts(sample.mcpUrl, undefined, resolution, {
				apiUrl,
			}).find((row) => row.active)?.key
		if (rejectDeletes) {
			assert.throws(
				() =>
					setActiveCredentialAccount(
						sample.mcpUrl,
						apiUrl,
						first.id,
						resolution,
					),
				/still holds an older login/,
			)
			assert.equal(active(), second.id)
		} else {
			setActiveCredentialAccount(sample.mcpUrl, apiUrl, first.id, resolution)
			assert.equal(active(), first.id)
			assert.equal(token(resolution), first.id)
		}
	}
})

test('logout fails while a readable keyring rejects the delete, and succeeds via the file when only writes fail', () => {
	const { keyring, resolution } = setup()
	saveCredentials(sample, undefined, resolution, { apiUrl })
	saveCredentials(
		{ ...sample, org: 'other', accessToken: 'access-other' },
		undefined,
		resolution,
		{ apiUrl, activate: false },
	)
	keyring.rejectDeletes = true
	keyring.rejectWrites = true
	assert.throws(
		() =>
			deleteCredentials(sample.mcpUrl, undefined, resolution, {
				apiUrl,
				org: 'acme',
			}),
		/Could not remove the stored login from the OS keyring/,
	)
	assert.equal(token(resolution), 'access-1')

	keyring.rejectDeletes = false
	const removed = deleteCredentials(sample.mcpUrl, undefined, resolution, {
		apiUrl,
		org: 'acme',
	})
	assert.deepEqual(
		{ deleted: removed.deleted, kind: removed.backend.kind },
		{ deleted: true, kind: 'file' },
	)
	assert.deepEqual(
		listStoredOrgs(sample.mcpUrl, undefined, resolution, { apiUrl }),
		[{ slug: 'other', active: true }],
	)

	keyring.rejectWrites = false
	saveCredentials(sample, undefined, resolution, { apiUrl })
	keyring.rejectDeletes = true
	for (const org of ['acme', 'other']) {
		const attempt = () =>
			deleteCredentials(sample.mcpUrl, undefined, resolution, { apiUrl, org })
		if (org === 'acme') attempt()
		else
			assert.throws(
				attempt,
				/Could not remove the stored login from the OS keyring/,
			)
	}
	assert.deepEqual(
		listStoredOrgs(sample.mcpUrl, undefined, resolution, { apiUrl }),
		[{ slug: 'other', active: true }],
	)
})

test('concurrent saves from separate processes keep every org', async () => {
	const home = mkdtempSync(join(tmpdir(), 'kody-store-race-'))
	const storeModule = pathToFileURL(
		join(import.meta.dirname, '../src/store.ts'),
	)
	const worker = join(home, 'worker.ts')
	writeFileSync(
		worker,
		`import { saveCredentials } from ${JSON.stringify(storeModule.href)}
const sample = JSON.parse(process.env.SAMPLE)
for (let i = 0; i < 8; i++) {
	saveCredentials(
		{ ...sample, org: process.env.WORKER + '-' + i, accessToken: 'token-' + process.env.WORKER + '-' + i },
		undefined,
		undefined,
		{ apiUrl: ${JSON.stringify(apiUrl)}, activate: false },
	)
}
`,
	)
	const workers = Array.from({ length: 6 }, (_, index) => `w${index}`)
	await Promise.all(
		workers.map(
			(name) =>
				new Promise<void>((resolve, reject) => {
					const child = spawn(process.execPath, ['--import', 'tsx', worker], {
						env: {
							...process.env,
							HOME: home,
							XDG_CONFIG_HOME: home,
							APPDATA: home,
							KODY_CLI_CREDENTIAL_STORE: 'file',
							WORKER: name,
							SAMPLE: JSON.stringify(sample),
						},
						stdio: ['ignore', 'ignore', 'pipe'],
					})
					let stderr = ''
					child.stderr.on('data', (chunk) => (stderr += chunk))
					child.on('error', reject)
					child.on('exit', (code) =>
						code === 0 ? resolve() : reject(new Error(stderr)),
					)
				}),
		),
	)
	const previous = {
		HOME: process.env.HOME,
		XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
		APPDATA: process.env.APPDATA,
	}
	Object.assign(process.env, {
		HOME: home,
		XDG_CONFIG_HOME: home,
		APPDATA: home,
	})
	let path: string
	try {
		path = fileStorePath(sample.mcpUrl, home, apiUrl)
	} finally {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
	const slugs = listStoredOrgs(
		sample.mcpUrl,
		createFileBackend(path),
		undefined,
		{ apiUrl },
	).map((row) => row.slug)
	assert.equal(slugs.length, workers.length * 8)
	assert.deepEqual(
		readdirSync(dirname(path)).filter(
			(name) =>
				name.endsWith('.tmp') ||
				name.endsWith('.lock') ||
				name.endsWith('.reap'),
		),
		[],
	)
})

test('a refused keyring logout leaves the fallback file untouched', () => {
	const { keyring, resolution } = setup()
	keyring.rejectWrites = true
	saveCredentials(
		{ ...sample, org: 'other', accessToken: 'access-other' },
		undefined,
		resolution,
		{ apiUrl },
	)
	const path = resolution.fileStorePath()
	const fallback = createFileBackend(path).get()
	assert.ok(fallback)
	keyring.rejectWrites = false
	keyring.value = fallback.replace('access-other', 'access-1')
	keyring.rejectDeletes = true
	assert.throws(
		() =>
			deleteCredentials(sample.mcpUrl, undefined, resolution, {
				apiUrl,
				org: 'other',
			}),
		/Could not remove the stored login from the OS keyring/,
	)
	assert.equal(createFileBackend(path).get(), fallback)
})

test('file logout fails when the credential file cannot be removed', () => {
	const path = join(mkdtempSync(join(tmpdir(), 'kody-store-')), 'creds.json')
	const file: SecretBackend = {
		...createFileBackend(path),
		delete: () => false,
	}
	const resolution = { createKeyring: () => file, fileStorePath: () => path }
	saveCredentials(sample, file, resolution, { apiUrl })
	assert.throws(
		() => deleteCredentials(sample.mcpUrl, file, resolution, { apiUrl }),
		/Could not remove the stored login from .*creds\.json/,
	)
	assert.equal(
		loadCredentials(sample.mcpUrl, file, resolution, { apiUrl })?.accessToken,
		'access-1',
	)
})

test('a lock left by an exited process is reclaimed', () => {
	const { resolution } = setup()
	const path = resolution.fileStorePath()
	const exited = spawnSync(process.execPath, ['-e', ''])
	assert.ok(exited.pid)
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(`${path}.lock`, String(exited.pid))
	saveCredentials(sample, undefined, resolution, { apiUrl })
	assert.equal(token(resolution), 'access-1')
	assert.deepEqual(
		readdirSync(dirname(path)).filter((name) => /\.(lock|reap)$/.test(name)),
		[],
	)
})
