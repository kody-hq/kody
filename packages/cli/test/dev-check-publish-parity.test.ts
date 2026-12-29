import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runCli } from '../src/cli.js'
import {
	parsePackageCheckResult,
	PublishChecksAuthError,
	runDevCheck,
	type PackageCheckResult,
} from '../src/dev-command.js'
import { OpenApiError } from '../src/open-api-client.js'

const stampGateMessage =
	'Credential stamp publish gate (issue #3836 phase 1):\nsrc/index.ts uses a computed |scope= placeholder.'

/**
 * The reported case: a stamped package (kody.credentials) whose fetch uses a
 * `{{secret:TOKEN|scope=package}}` placeholder. Every local check passes;
 * publish refuses it at the credential stamp gate.
 */
async function writeStampedScopePackage(root: string) {
	await writeFile(
		join(root, 'package.json'),
		JSON.stringify({
			name: '@local/poll',
			type: 'module',
			exports: { './poll': './src/index.ts' },
			kody: {
				id: 'poll',
				credentials: { TOKEN: { kind: 'secret', description: 'API token' } },
			},
		}),
	)
	await writeFile(join(root, 'README.md'), '# poll\n')
	await writeFile(join(root, 'AGENTS.md'), '# Agents\n')
	await mkdir(join(root, 'src'), { recursive: true })
	await writeFile(
		join(root, 'src/index.ts'),
		`export default async function poll() {
	const response = await fetch('https://api.example.com/poll', {
		headers: { Authorization: 'Bearer {{secret:TOKEN|scope=package}}' },
	})
	return response.status
}
`,
	)
	await mkdir(join(root, 'node_modules', 'dep'), { recursive: true })
	await writeFile(join(root, 'node_modules', 'dep', 'index.js'), 'export {}\n')
}

async function withPackage(fn: (root: string) => Promise<void>) {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-parity-'))
	try {
		await writeStampedScopePackage(root)
		await fn(root)
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10 })
	}
}

function capture() {
	let stdout = ''
	return {
		io: {
			stdout: (text: string) => {
				stdout += text
			},
			stderr: () => {},
		},
		get stdout() {
			return stdout
		},
	}
}

const refusesLikePublish = async (): Promise<PackageCheckResult> => ({
	ok: false,
	checks: [
		{ kind: 'manifest', ok: true, message: 'Validated package.json.' },
		{ kind: 'credentials', ok: false, message: stampGateMessage },
	],
})

test('kody dev check fails the stamped |scope=package case that publish refuses', async () => {
	await withPackage(async (root) => {
		let sent: Record<string, string> = {}
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			io: out.io,
			runPublishChecks: async ({ files }) => {
				sent = files
				return refusesLikePublish()
			},
		})
		assert.equal(code, 1)
		assert.match(out.stdout, /^FAIL\s+publish:credentials/m)
		assert.match(out.stdout, /Credential stamp publish gate/)
		assert.doesNotMatch(out.stdout, /kody dev check passed/)
		// The server sees the package tree, not dependencies.
		assert.match(sent['src/index.ts'] ?? '', /\|scope=package/)
		assert.ok(sent['package.json'])
		assert.ok(
			!Object.keys(sent).some((path) => path.startsWith('node_modules/')),
		)
	})
})

test('kody dev check passes a data-only app package with no exports field', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-no-exports-'))
	try {
		await writeFile(
			join(root, 'package.json'),
			JSON.stringify({
				name: '@local/board',
				type: 'module',
				kody: {
					id: 'board',
					description: 'Data-only package with an app.',
					app: { entry: './src/app.ts' },
				},
			}),
		)
		await writeFile(join(root, 'README.md'), '# board\n')
		await writeFile(join(root, 'AGENTS.md'), '# Agents\n')
		await mkdir(join(root, 'src'), { recursive: true })
		await writeFile(
			join(root, 'src/app.ts'),
			'export default { async fetch() { return new Response("ok") } }\n',
		)
		let sentManifest: Record<string, unknown> = {}
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			io: out.io,
			runPublishChecks: async ({ files }) => {
				sentManifest = JSON.parse(files['package.json'] ?? '{}')
				return {
					ok: true,
					checks: [
						{ kind: 'manifest', ok: true, message: 'Validated package.json.' },
					],
				}
			},
		})
		assert.equal(code, 0, out.stdout)
		assert.equal('exports' in sentManifest, false)
		assert.match(out.stdout, /^ok\s+app\.entry bundle/m)
		assert.match(out.stdout, /^ok\s+publish:manifest/m)
		assert.doesNotMatch(out.stdout, /export:/)
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10 })
	}
})

test('kody dev check sends binary file bytes and sizes so binary-only app assets count', async () => {
	await withPackage(async (root) => {
		const png = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff,
		])
		await mkdir(join(root, 'icons'), { recursive: true })
		await writeFile(join(root, 'icons/icon-192.png'), png)
		await writeFile(join(root, 'icons/icon-512.png'), Buffer.concat([png, png]))
		let sentFiles: Record<string, string> = {}
		let sentBinary: Record<string, number> = {}
		let sentContents: Record<string, string> = {}
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			io: out.io,
			runPublishChecks: async ({ files, binaryFiles, binaryContents }) => {
				sentFiles = files
				sentBinary = binaryFiles
				sentContents = binaryContents
				return { ok: true, checks: [{ kind: 'bundle', ok: true, message: '' }] }
			},
		})
		assert.equal(code, 0, out.stdout)
		assert.deepEqual(sentBinary, {
			'icons/icon-192.png': png.byteLength,
			'icons/icon-512.png': png.byteLength * 2,
		})
		assert.ok(!Object.keys(sentFiles).some((path) => path.startsWith('icons/')))
		assert.deepEqual(sentContents, {
			'icons/icon-192.png': png.toString('base64'),
			'icons/icon-512.png': Buffer.concat([png, png]).toString('base64'),
		})
		assert.match(
			out.stdout,
			/Git push, remote commit and history checks, and asset uploads/,
		)
	})
})

test('kody dev check --json reports publish check results', async () => {
	await withPackage(async (root) => {
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			json: true,
			io: out.io,
			runPublishChecks: refusesLikePublish,
		})
		assert.equal(code, 1)
		const parsed = JSON.parse(out.stdout) as {
			ok: boolean
			publishChecks: { ran: boolean; ok: boolean | null }
			checks: Array<{ name: string; ok: boolean }>
		}
		assert.equal(parsed.ok, false)
		assert.deepEqual(parsed.publishChecks, { ran: true, ok: false })
		assert.ok(
			parsed.checks.some(
				(check) => check.name === 'publish:credentials' && !check.ok,
			),
		)
	})
})

test('kody dev check fails closed when publish checks cannot run', async () => {
	await withPackage(async (root) => {
		const unreachable = capture()
		assert.equal(
			await runDevCheck({
				target: 'mock',
				cwd: root,
				io: unreachable.io,
				runPublishChecks: async () => {
					throw new Error('Not signed in.')
				},
			}),
			1,
		)
		assert.match(unreachable.stdout, /^FAIL\s+publish checks/m)
		assert.match(unreachable.stdout, /could not run: Not signed in\./)
		assert.match(unreachable.stdout, /--offline/)

		const noRunner = capture()
		assert.equal(
			await runDevCheck({ target: 'mock', cwd: root, io: noRunner.io }),
			1,
		)
		assert.match(noRunner.stdout, /^FAIL\s+publish checks/m)
	})
})

test('kody dev check shows the login hint only for auth failures', async () => {
	await withPackage(async (root) => {
		const serverDown = capture()
		assert.equal(
			await runDevCheck({
				target: 'mock',
				cwd: root,
				json: true,
				io: serverDown.io,
				publishChecksRetryDelayMs: 0,
				runPublishChecks: async () => {
					throw new OpenApiError(
						'The Kody API ran out of server memory or CPU time before it answered this request (request id ray-1).',
						{
							status: 503,
							code: 'internal_error',
							reason: 'origin_resource_limit',
							requestId: 'ray-1',
						},
					)
				},
			}),
			1,
		)
		const parsed = JSON.parse(serverDown.stdout) as {
			checks: Array<{ name: string; ok: boolean; detail?: string }>
			publishChecks: Record<string, unknown>
		}
		const failure = parsed.checks.find(
			(check) => check.name === 'publish checks',
		)
		assert.ok(failure && !failure.ok)
		assert.doesNotMatch(failure.detail ?? '', /kody login/)
		assert.match(
			failure.detail ?? '',
			/\(HTTP 503, code internal_error, reason origin_resource_limit\)/,
		)
		assert.match(failure.detail ?? '', /request id ray-1/)
		assert.deepEqual(parsed.publishChecks, {
			ran: false,
			ok: null,
			error: {
				message:
					'The Kody API ran out of server memory or CPU time before it answered this request (request id ray-1).',
				status: 503,
				code: 'internal_error',
				reason: 'origin_resource_limit',
				requestId: 'ray-1',
			},
		})

		for (const authError of [
			new PublishChecksAuthError('Not signed in.'),
			new OpenApiError('Kody rejected the API token.', {
				status: 401,
				code: 'unauthorized',
			}),
		]) {
			const out = capture()
			await runDevCheck({
				target: 'mock',
				cwd: root,
				io: out.io,
				runPublishChecks: async () => {
					throw authError
				},
			})
			assert.match(out.stdout, /Sign in with `kody login`/)
		}
	})
})

test('--debug is only accepted by kody dev check', async () => {
	let stderr = ''
	const code = await runCli(['search', 'x', '--debug'], {
		stdout: () => {},
		stderr: (text) => {
			stderr += text
		},
	})
	assert.notEqual(code, 0)
	assert.match(stderr, /--debug/)
})

test('kody dev check --offline runs local checks only and says publish can still refuse', async () => {
	await withPackage(async (root) => {
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			offline: true,
			io: out.io,
			runPublishChecks: async () => {
				throw new Error('must not be called offline')
			},
		})
		assert.equal(code, 0)
		assert.match(out.stdout, /^WARN\s+publish checks/m)
		assert.match(out.stdout, /can still refuse this package/)
	})
})

test('--offline is only accepted by kody dev check', async () => {
	let stderr = ''
	const code = await runCli(['search', 'x', '--offline'], {
		stdout: () => {},
		stderr: (text) => {
			stderr += text
		},
	})
	assert.notEqual(code, 0)
	assert.match(stderr, /--offline/)
})

test('parsePackageCheckResult validates the packageCheck response', () => {
	assert.deepEqual(
		parsePackageCheckResult({
			ok: false,
			package_name: '@local/poll',
			checks: [{ kind: 'credentials', ok: false, message: 'no' }],
		}),
		{ ok: false, checks: [{ kind: 'credentials', ok: false, message: 'no' }] },
	)
	assert.throws(() => parsePackageCheckResult({ ok: true }), /unexpected/)
})

test('parsePackageCheckResult keeps notices such as the unmappable-credential lock', () => {
	assert.deepEqual(
		parsePackageCheckResult({
			ok: true,
			package_name: '@local/poll',
			checks: [],
			notices: ['Package "@local/poll" has unmappable credentials.', 7],
		}),
		{
			ok: true,
			notices: ['Package "@local/poll" has unmappable credentials.'],
			checks: [],
		},
	)
})

test('kody dev check prints the unmappable-credential lock notice as a warning', async () => {
	await withPackage(async (root) => {
		const out = capture()
		await runDevCheck({
			target: 'mock',
			cwd: root,
			io: out.io,
			runPublishChecks: async () => ({
				ok: true,
				checks: [],
				notices: [
					'Package "@local/poll" has unmappable credentials: "Prod DB" (need "rooms-db"). Changes are owner-only.',
				],
			}),
		})
		assert.match(out.stdout, /unmappable credentials.*"Prod DB"/)
	})
})

test('kody dev check retries transient timeouts, does not retry deterministic compute limits, and skips offload advice for --build local', async () => {
	await withPackage(async (root) => {
		const limited: PackageCheckResult = {
			ok: false,
			checks: [
				{
					kind: 'bundle',
					ok: false,
					message:
						"The build exceeded the isolated rebuild runner's memory limit even on its own (Cloudflare resets the isolate without reporting peak memory usage or the numeric limit).",
				},
			],
		}
		const cpuLimited: PackageCheckResult = {
			ok: false,
			checks: [
				{
					kind: 'bundle',
					ok: false,
					message:
						"The build exceeded the isolated rebuild runner's CPU time limit even on its own (Cloudflare resets the isolate without reporting CPU time used or the numeric limit).",
				},
			],
		}
		const passing: PackageCheckResult = {
			ok: true,
			checks: [{ kind: 'manifest', ok: true, message: 'Validated.' }],
		}
		let calls = 0
		let stderr = ''
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			io: {
				stdout: out.io.stdout,
				stderr: (text) => {
					stderr += text
				},
			},
			publishChecksRetryDelayMs: 0,
			runPublishChecks: async () => {
				calls += 1
				if (calls <= 2) {
					throw new OpenApiError(
						"The Kody API at https://api.kody.codes accepted the request but sent no answer within the CLI's wait (UND_ERR_HEADERS_TIMEOUT, about 5 minutes).",
					)
				}
				return passing
			},
		})
		assert.equal(calls, 3)
		assert.equal(code, 0)
		assert.match(stderr, /attempt 1 of 3/)
		assert.match(stderr, /attempt 2 of 3/)
		assert.match(stderr, /retrying, as publish does/)

		for (const resourceLimit of [limited, cpuLimited]) {
			const exhausted = capture()
			let limitCalls = 0
			const limitCode = await runDevCheck({
				target: 'mock',
				cwd: root,
				io: exhausted.io,
				publishChecksRetryDelayMs: 0,
				runPublishChecks: async () => {
					limitCalls += 1
					return resourceLimit
				},
			})
			assert.equal(limitCode, 1)
			assert.equal(limitCalls, 1)
			assert.match(exhausted.stdout, /build outside Kody cloud/)
			assert.match(exhausted.stdout, /package publish <package> --build local/)
			assert.match(exhausted.stdout, /--context <name>/)
		}

		const credentialLimited = capture()
		const credentialLimitMessage =
			'The credential stamp scan of the executable module "app.js" exceeded the isolated check runner\'s memory limit even on its own. Split the server bundle into smaller modules (for example, enable code splitting for SSR chunks).'
		let credentialCalls = 0
		const credentialCode = await runDevCheck({
			target: 'mock',
			cwd: root,
			io: credentialLimited.io,
			publishChecksRetryDelayMs: 0,
			runPublishChecks: async () => {
				credentialCalls += 1
				return {
					ok: false,
					checks: [
						{ kind: 'credentials', ok: false, message: credentialLimitMessage },
					],
				}
			},
		})
		assert.equal(credentialCode, 1)
		assert.equal(credentialCalls, 1)
		assert.ok(credentialLimited.stdout.includes(credentialLimitMessage))
		assert.doesNotMatch(
			credentialLimited.stdout,
			/build outside Kody cloud|--build local/,
		)

		let refusedCalls = 0
		await runDevCheck({
			target: 'mock',
			cwd: root,
			io: capture().io,
			publishChecksRetryDelayMs: 0,
			runPublishChecks: async () => {
				refusedCalls += 1
				return refusesLikePublish()
			},
		})
		assert.equal(refusedCalls, 1)
	})
})

test('kody dev check --build local asks packageCheck to skip cloud artifact rebuild and omits redundant --build local advice', async () => {
	await withPackage(async (root) => {
		const seenOptions: Array<{ skipArtifactBuild?: boolean } | undefined> = []
		const out = capture()
		await runDevCheck({
			target: 'mock',
			cwd: root,
			io: out.io,
			localBuild: { apiUrl: 'http://127.0.0.1:1' },
			publishChecksRetryDelayMs: 0,
			runPublishChecks: async (_tree, options) => {
				seenOptions.push(options)
				return {
					ok: false,
					checks: [
						{
							kind: 'typecheck',
							ok: false,
							message:
								"The TypeScript typecheck exceeded the isolated check runner's memory limit even on its own.",
						},
					],
				}
			},
		})
		assert.deepEqual(seenOptions, [{ skipArtifactBuild: true }])
		assert.match(out.stdout, /cloud artifact rebuild skipped/)
		assert.doesNotMatch(out.stdout, /build outside Kody cloud/)
	})
})

test('kody dev check includes request id in HTTP 502/503/504 retry notices when present and keeps final failure id', async () => {
	await withPackage(async (root) => {
		const passing: PackageCheckResult = {
			ok: true,
			checks: [{ kind: 'manifest', ok: true, message: 'Validated.' }],
		}

		for (const status of [502, 503, 504]) {
			let calls = 0
			let stderr = ''
			const out = capture()
			const code = await runDevCheck({
				target: 'mock',
				cwd: root,
				io: {
					stdout: out.io.stdout,
					stderr: (text) => {
						stderr += text
					},
				},
				publishChecksRetryDelayMs: 0,
				runPublishChecks: async () => {
					calls += 1
					if (calls === 1) {
						throw new OpenApiError('unavailable', {
							status,
							requestId: `example-${status}`,
						})
					}
					return passing
				},
			})
			assert.equal(calls, 2)
			assert.equal(code, 0)
			assert.equal(
				stderr,
				`kody dev check: the server publish checks failed with HTTP ${status}, request id example-${status} (attempt 1 of 3). CPU and memory use vary between runs, so a retry can pass; retrying, as publish does.\n`,
			)
		}

		for (const requestId of [undefined, '   ']) {
			let calls = 0
			let stderr = ''
			const out = capture()
			const code = await runDevCheck({
				target: 'mock',
				cwd: root,
				io: {
					stdout: out.io.stdout,
					stderr: (text) => {
						stderr += text
					},
				},
				publishChecksRetryDelayMs: 0,
				runPublishChecks: async () => {
					calls += 1
					if (calls === 1) {
						throw Object.assign(new Error('unavailable'), {
							status: 503,
							...(requestId !== undefined ? { requestId } : {}),
						})
					}
					return passing
				},
			})
			assert.equal(calls, 2)
			assert.equal(code, 0)
			assert.equal(
				stderr,
				'kody dev check: the server publish checks failed with HTTP 503 (attempt 1 of 3). CPU and memory use vary between runs, so a retry can pass; retrying, as publish does.\n',
			)
		}

		let exhaustedCalls = 0
		let exhaustedStderr = ''
		const exhaustedOut = capture()
		const exhaustedCode = await runDevCheck({
			target: 'mock',
			cwd: root,
			io: {
				stdout: exhaustedOut.io.stdout,
				stderr: (text) => {
					exhaustedStderr += text
				},
			},
			publishChecksRetryDelayMs: 0,
			runPublishChecks: async () => {
				exhaustedCalls += 1
				throw Object.assign(new Error('unavailable'), {
					status: 503,
					requestId: `ray-${exhaustedCalls}`,
				})
			},
		})
		assert.equal(exhaustedCalls, 3)
		assert.equal(exhaustedCode, 1)
		assert.match(
			exhaustedStderr,
			/failed with HTTP 503, request id ray-1 \(attempt 1 of 3\)/,
		)
		assert.match(
			exhaustedStderr,
			/failed with HTTP 503, request id ray-2 \(attempt 2 of 3\)/,
		)
		assert.match(
			exhaustedOut.stdout,
			/could not run: unavailable \(HTTP 503, request id ray-3\)/,
		)
	})
})
