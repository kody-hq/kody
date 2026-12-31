import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import {
	publishBuilderVersion,
	type EcpPublishBuildSource,
} from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { publishBuilderArtifactPath } from '@kody-internal/shared/publish-builder-artifact.ts'
import { buildPublishBuilder } from '../../../tools/build-publish-builder.mjs'
import { runDevCheck } from '../src/dev-command.js'
import {
	isResourceLimitRefusal,
	offloadCommandsText,
	publishLargePackagesDocsUrl,
	runPublishWithBuild,
} from '../src/publish-offload.js'
import {
	buildWorkingTreeLocally,
	contextCloneGitEnv,
	gitMissingMessage,
	loadPublishBuilder,
	postPublishBuilderRequest,
	publishBuildUploadUrl,
	runContextPublishBuild,
	runLocalPublishBuild,
	ticketFetch,
} from '../src/local-publish-build.js'
import { OpenApiError } from '../src/open-api-client.js'
import { publishGitSizes } from '../src/publish-git-sizes.js'
import { ensureWorkerdBinary } from '../src/workerd-binary.js'

const uploadTicket = {
	uploadUrl: 'https://kody.test/v1/publish-builds/pb_1',
	ticket: 'test-ticket',
}

test('ticket fetch retries a 503 and caps the Retry-After delay', async () => {
	const waits: Array<number> = []
	let requests = 0
	const result = await ticketFetch(
		async () =>
			++requests === 1
				? new Response(null, { status: 503, headers: { 'Retry-After': '90' } })
				: Response.json({ uploaded_chunks: [] }),
		uploadTicket,
		'',
		{},
		async (ms) => {
			waits.push(ms)
		},
	)
	assert.equal(requests, 2)
	assert.deepEqual(waits, [5_000])
	assert.deepEqual(result, { status: 200, body: { uploaded_chunks: [] } })
})

test('ticket fetch reports the final 503 and its request ID after two retries', async () => {
	for (const header of ['x-kody-request-id', 'x-request-id', null]) {
		const waits: Array<number> = []
		let requests = 0
		await assert.rejects(
			ticketFetch(
				async () =>
					Response.json(
						{
							error: {
								message: `Storage unavailable (attempt ${++requests}).`,
							},
							request_id: 'req-body',
						},
						{ status: 503, headers: header ? { [header]: 'req-header' } : {} },
					),
				uploadTicket,
				'/seal',
				{ method: 'POST', body: '{}' },
				async (ms) => {
					waits.push(ms)
				},
			),
			{
				message: `Publish build upload failed: Storage unavailable (attempt 3). (request id ${header ? 'req-header' : 'req-body'})`,
			},
		)
		assert.equal(requests, 3)
		assert.deepEqual(waits, [1_000, 2_000])
	}
})

test(
	'ticket fetch stops during retry backoff when aborted',
	{ timeout: 1000 },
	async () => {
		const controller = new AbortController()
		const reason = new Error('Publish build cancelled')
		let requests = 0
		await assert.rejects(
			ticketFetch(
				async () => {
					requests++
					setImmediate(() => controller.abort(reason))
					return new Response(null, {
						status: 503,
						headers: { 'Retry-After': '5' },
					})
				},
				uploadTicket,
				'/seal',
				{ method: 'POST', body: '{}', signal: controller.signal },
			),
			(error) => error === reason,
		)
		assert.equal(requests, 1)
	},
)

test('ticket fetch does not replay asset requests or origin resource limits', async () => {
	for (const [suffix, init, reason] of [
		['/assets/seal', { method: 'POST' }, 'origin_unreachable'],
		[
			`/blobs/${'a'.repeat(64)}`,
			{ method: 'PUT', body: new Uint8Array([1]) },
			'origin_resource_limit',
		],
	] as const) {
		let requests = 0
		await assert.rejects(
			ticketFetch(
				async () => {
					requests++
					return Response.json(
						{ error: { message: 'Service unavailable.', details: { reason } } },
						{ status: 503 },
					)
				},
				uploadTicket,
				suffix,
				init,
				async () => assert.fail('Unexpected retry'),
			),
			/Publish build upload failed: Service unavailable/,
		)
		assert.equal(requests, 1)
	}
})

function git(dir: string, ...args: Array<string>) {
	return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
}

function repo(files: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), 'kody-publish-build-'))
	git(dir, 'init', '--quiet')
	git(dir, 'config', 'user.email', 'test@example.com')
	git(dir, 'config', 'user.name', 'Test')
	for (const [path, content] of Object.entries(files)) {
		writeFileSync(join(dir, path), content)
	}
	git(dir, 'add', '-A')
	git(dir, 'commit', '--quiet', '-m', 'init')
	return { dir, commit: git(dir, 'rev-parse', 'HEAD') }
}

const encoder = new TextEncoder()
const fakeBuilder = async () => ({
	publishBuilderVersion,
	close: async () => {},
	buildPublishTargets: async (input: {
		files: Array<{ path: string; base64: string }>
	}) => {
		const bytes = (path: string) =>
			Buffer.from(
				input.files.find((file) => file.path === path)?.base64 ?? '',
				'base64',
			)
		return {
			files: input.files.map((file) => ({
				path: file.path,
				size: bytes(file.path).byteLength,
				sha256: createHash('sha256').update(bytes(file.path)).digest('hex'),
			})),
			targets: [
				{
					target: {
						kind: 'module',
						bundleKind: 'module' as const,
						entryPoint: 'index.ts',
					},
					mainModule: 'index.js',
					modules: {
						'index.js': encoder.encode(
							`js\0${bytes('index.ts').toString('utf8')}`,
						),
					},
				},
			],
		}
	},
})

function fakeServer(alreadyUploaded: Array<string> = []) {
	const assetFiles = new Map<string, Buffer>()
	let assetManifest: unknown
	const puts: Array<string> = []
	const chunks = new Map<string, Buffer>()
	let sealed: Record<string, unknown> | null = null
	const fetchFn = (async (url: string, init?: RequestInit) => {
		assert.equal(
			new Headers(init?.headers).get('authorization'),
			'Bearer kpb_ticket',
		)
		if (url.includes('/assets/')) {
			if (url.endsWith('/prepare')) {
				const manifest = JSON.parse(String(init?.body))
				assetManifest = manifest
				return Response.json({
					missing: manifest.files.map((f: { sha256: string }) => f.sha256),
				})
			}
			if (init?.method === 'PUT')
				assetFiles.set(
					url.split('/').at(-1)!,
					Buffer.from(await new Response(init.body).arrayBuffer()),
				)
			return Response.json({ digest: 'e'.repeat(64) })
		}
		if (!init?.method) {
			return Response.json({ uploaded_chunks: alreadyUploaded })
		}
		if (init.method === 'PUT') {
			const hash = url.split('/').at(-1)!
			puts.push(hash)
			chunks.set(hash, Buffer.from(init.body as Uint8Array))
			return Response.json({ ok: true })
		}
		sealed = JSON.parse(String(init.body))
		return Response.json({ ok: true, status: 'sealed' })
	}) as typeof fetch
	return {
		fetchFn,
		puts,
		chunks,
		assetFiles,
		assetManifest: () => assetManifest,
		sealed: () => sealed,
	}
}

const ticket = (commit: string) => ({
	buildId: 'pb_1',
	packageId: 'pkg-1',
	commit,
	userId: '',
	uploadUrl: 'https://kody.test/v1/publish-builds/pb_1',
	ticket: 'kpb_ticket',
})

test('local builds omit ignored source before sending blobs to the builder and protect tracked build output', async (t) => {
	const { dir, commit } = repo({
		'package.json': '{}',
		'index.ts': 'export default 1',
		'.kodyignore': '*.png\nout/\n',
		'original.png': 'tracked image',
	})
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const server = fakeServer()
	const loadBuilder = async () => {
		const builder = await fakeBuilder()
		return {
			...builder,
			buildPublishTargets: async (
				args: Parameters<typeof builder.buildPublishTargets>[0],
			) => {
				assert.deepEqual(args.files.map((f) => f.path).sort(), [
					'.kodyignore',
					'index.ts',
					'package.json',
				])
				return builder.buildPublishTargets(args)
			},
		}
	}
	const options = { dir, apiUrl: 'https://kody.test', loadBuilder }
	await buildWorkingTreeLocally({ ...options, packageId: 'pkg-1' })
	await runLocalPublishBuild({
		...options,
		ticket: ticket(commit),
		fetchFn: server.fetchFn,
	})
	mkdirSync(join(dir, 'out'))
	git(dir, 'mv', 'original.png', 'out/original.png')
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({
			scripts: { 'kody:build-assets': 'build' },
			kody: { app: { assets: './out' } },
		}),
	)
	git(dir, 'commit', '-am', 'tracked output')
	await assert.rejects(
		runLocalPublishBuild({
			...options,
			ticket: ticket(git(dir, 'rev-parse', 'HEAD')),
			fetchFn: server.fetchFn,
			prebuiltDirectory: 'out',
		}),
		/untracked assets/,
	)
})

test('a partial clone keeps ignored blobs on the remote during a pinned build', async (t) => {
	const { dir, commit } = repo({
		'package.json': '{}',
		'index.ts': 'export default 1',
		'.kodyignore': '*.png\n',
		'original.png': 'ignored artwork',
	})
	const partial = mkdtempSync(join(tmpdir(), 'kody-publish-partial-'))
	t.after(() => {
		for (const path of [dir, partial])
			rmSync(path, { recursive: true, force: true })
	})
	git(dir, 'config', 'uploadpack.allowFilter', 'true')
	git(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
	git(
		partial,
		'clone',
		'-q',
		'--no-checkout',
		'--filter=blob:none',
		pathToFileURL(dir).href,
		'.',
	)
	// --batch-all-objects inspects the object store without fetching.
	const stored = () =>
		new Set(
			git(
				partial,
				'cat-file',
				'--batch-all-objects',
				'--batch-check=%(objectname)',
			).split('\n'),
		)
	const art = git(dir, 'rev-parse', 'HEAD:original.png')
	const source = git(dir, 'rev-parse', 'HEAD:index.ts')
	const before = stored()
	assert.ok(!before.has(art))
	assert.ok(!before.has(source))
	const sizes = await publishGitSizes(partial)
	assert.ok(sizes && 'unavailable' in sizes)
	assert.deepEqual(stored(), before)
	await runLocalPublishBuild({
		dir: partial,
		freshClone: true,
		ticket: ticket(commit),
		apiUrl: 'https://kody.test',
		fetchFn: fakeServer().fetchFn,
		loadBuilder: fakeBuilder,
	})
	const after = stored()
	assert.ok(after.has(source))
	assert.ok(!after.has(art))
})

test('a pinned build limits Git symlink data even without blob sizes in the tree listing', async (t) => {
	const { dir } = repo({ 'package.json': '{}' })
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const target = execFileSync('git', ['hash-object', '-w', '--stdin'], {
		cwd: dir,
		input: 'a'.repeat(4097),
		encoding: 'utf8',
	}).trim()
	git(dir, 'update-index', '--add', '--cacheinfo', `120000,${target},index.ts`)
	git(dir, 'commit', '-qm', 'invalid symlink')
	await assert.rejects(
		runLocalPublishBuild({
			dir,
			freshClone: true,
			ticket: ticket(git(dir, 'rev-parse', 'HEAD')),
			apiUrl: 'https://kody.test',
			fetchFn: fakeServer().fetchFn,
			loadBuilder: fakeBuilder,
		}),
		/index.ts.*excessively long/,
	)
})

test('a pinned local build resolves intermediate symlinks before .. without including ignored files', async (t) => {
	const { dir } = repo({ 'package.json': '{}', '.kodyignore': 'art/\n' })
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	mkdirSync(join(dir, 'art/sub/deeper'), { recursive: true })
	writeFileSync(join(dir, 'art/sub/deeper/child'), 'tracked')
	writeFileSync(join(dir, 'art/value.ts'), 'decoy')
	writeFileSync(join(dir, 'art/sub/value.ts'), 'export default 1')
	symlinkSync('sub/deeper', join(dir, 'art/link'))
	symlinkSync('art/link/../value.ts', join(dir, 'index.ts'))
	git(dir, 'add', '.')
	git(dir, 'commit', '-qm', 'linked source')
	const builder = await fakeBuilder()
	await runLocalPublishBuild({
		dir,
		ticket: ticket(git(dir, 'rev-parse', 'HEAD')),
		apiUrl: 'https://kody.test',
		fetchFn: fakeServer().fetchFn,
		loadBuilder: async () => ({
			...builder,
			async buildPublishTargets(args) {
				assert.deepEqual(
					Object.fromEntries(
						args.files.map(({ path, base64 }) => [
							path,
							Buffer.from(base64, 'base64').toString(),
						]),
					),
					{
						'package.json': '{}',
						'.kodyignore': 'art/\n',
						'index.ts': 'export default 1',
					},
				)
				return builder.buildPublishTargets(args)
			},
		}),
	})
})

test('local publish build uploads content-addressed chunks and seals the manifest', async () => {
	const { dir, commit } = repo({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	const server = fakeServer()
	const result = await runLocalPublishBuild({
		dir,
		ticket: ticket(commit),
		apiUrl: 'https://kody.test',
		fetchFn: server.fetchFn,
		loadBuilder: fakeBuilder,
	})
	assert.equal(result.targets, 1)
	assert.equal(server.puts.length, 1)
	const sealed = server.sealed() as {
		commit: string
		files: Array<{ path: string }>
	}
	assert.equal(sealed.commit, commit)
	assert.deepEqual(sealed.files.map((file) => file.path).sort(), [
		'index.ts',
		'package.json',
	])
})

test('local publish build forwards cancellation to status, chunks, and seal', async (t) => {
	const { dir, commit } = repo({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const controller = new AbortController()
	const server = fakeServer()
	const methods: Array<string> = []
	await runLocalPublishBuild({
		dir,
		ticket: ticket(commit),
		apiUrl: 'https://kody.test',
		signal: controller.signal,
		fetchFn: (url, init) => {
			assert.equal(init?.signal, controller.signal)
			methods.push(init?.method ?? 'GET')
			return server.fetchFn(url, init)
		},
		loadBuilder: fakeBuilder,
	})
	assert.deepEqual(methods, ['GET', 'PUT', 'POST'])
})

test('a nested publish build filters only the pinned source root', async (t) => {
	const { dir } = repo({
		'original.txt': 'outside the source root',
		'.kodyignore': '*.ts\n',
	})
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	mkdirSync(join(dir, 'pkg'))
	writeFileSync(join(dir, 'pkg/package.json'), '{}')
	writeFileSync(join(dir, 'pkg/.kodyignore'), '*.txt\n')
	writeFileSync(join(dir, 'pkg/original.txt'), 'ignored build input')
	writeFileSync(join(dir, 'pkg/index.ts'), 'export default 1')
	git(dir, 'add', '.')
	git(dir, 'commit', '-qm', 'nested source')
	const server = fakeServer()
	await runLocalPublishBuild({
		dir,
		ticket: {
			...ticket(git(dir, 'rev-parse', 'HEAD')),
			sourceRoot: '/pkg/',
			manifestPath: 'pkg/package.json',
		},
		apiUrl: 'https://kody.test',
		fetchFn: server.fetchFn,
		loadBuilder: fakeBuilder,
	})
	const sealed = server.sealed() as { files: Array<{ path: string }> }
	assert.deepEqual(sealed.files.map((file) => file.path).sort(), [
		'.kodyignore',
		'original.txt',
		'pkg/.kodyignore',
		'pkg/index.ts',
		'pkg/package.json',
	])
})

test('a rerun resumes: chunks Kody already has are not uploaded again', async () => {
	const { dir, commit } = repo({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	const first = fakeServer()
	await runLocalPublishBuild({
		dir,
		ticket: ticket(commit),
		apiUrl: 'https://kody.test',
		fetchFn: first.fetchFn,
		loadBuilder: fakeBuilder,
	})
	const second = fakeServer(first.puts)
	const result = await runLocalPublishBuild({
		dir,
		ticket: ticket(commit),
		apiUrl: 'https://kody.test',
		fetchFn: second.fetchFn,
		loadBuilder: fakeBuilder,
	})
	assert.equal(second.puts.length, 0)
	assert.equal(result.reusedChunks, 1)
})

async function multiChunkBuilder() {
	const builder = await fakeBuilder()
	return {
		...builder,
		async buildPublishTargets(
			input: Parameters<typeof builder.buildPublishTargets>[0],
		) {
			const result = await builder.buildPublishTargets(input)
			Object.assign(
				result.targets[0]!.modules,
				Object.fromEntries(
					Array.from({ length: 8 }, (_, index) => [
						`chunk-${index}.js`,
						encoder.encode(`js\0export default ${index}`),
					]),
				),
			)
			return result
		},
	}
}

test('uploads at most four distinct chunks at a time and waits before sealing', async (t) => {
	const { dir, commit } = repo({ 'index.ts': 'export default 1' })
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const server = fakeServer()
	let active = 0
	let peak = 0
	const result = await runLocalPublishBuild({
		dir,
		ticket: ticket(commit),
		apiUrl: 'https://kody.test',
		fetchFn: async (url, init) => {
			if (init?.method === 'POST') {
				assert.equal(active, 0)
				assert.equal(server.puts.length, 8)
			}
			if (init?.method !== 'PUT') return server.fetchFn(url, init)
			peak = Math.max(peak, ++active)
			try {
				await delay(10)
				return await server.fetchFn(url, init)
			} finally {
				active -= 1
			}
		},
		loadBuilder: multiChunkBuilder,
	})
	assert.equal(peak, 4)
	assert.equal(new Set(server.puts).size, 8)
	assert.equal(result.uploadedChunks, 8)
	assert.equal(result.reusedChunks, 1)
	assert.ok(server.sealed())
})

test('a rejected chunk PUT stops new uploads, drains in-flight PUTs, and does not seal', async (t) => {
	const { dir, commit } = repo({ 'index.ts': 'export default 1' })
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const server = fakeServer()
	let started = 0
	let finished = 0
	await assert.rejects(
		runLocalPublishBuild({
			dir,
			ticket: ticket(commit),
			apiUrl: 'https://kody.test',
			fetchFn: async (url, init) => {
				if (init?.method !== 'PUT') return server.fetchFn(url, init)
				if (++started === 1) {
					return Response.json(
						{ error: { message: 'Build is not uploading' } },
						{ status: 409 },
					)
				}
				await delay(10)
				finished += 1
				return server.fetchFn(url, init)
			},
			loadBuilder: multiChunkBuilder,
		}),
		/Publish build upload failed: Build is not uploading/,
	)
	assert.equal(started, 4)
	assert.equal(finished, 3)
	assert.equal(server.sealed(), null)
})

test('local publish build refuses a dirty tree or a HEAD that is not the pushed commit', async () => {
	const { dir, commit } = repo({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	writeFileSync(join(dir, 'index.ts'), 'export default 2')
	await assert.rejects(
		runLocalPublishBuild({
			dir,
			ticket: ticket(commit),
			apiUrl: 'https://kody.test',
			fetchFn: fakeServer().fetchFn,
			loadBuilder: fakeBuilder,
		}),
		/clean working tree/,
	)
	git(dir, 'checkout', '--quiet', '--', 'index.ts')
	await assert.rejects(
		runLocalPublishBuild({
			dir,
			ticket: ticket('0'.repeat(40)),
			apiUrl: 'https://kody.test',
			fetchFn: fakeServer().fetchFn,
			loadBuilder: fakeBuilder,
		}),
		/not the pushed commit/,
	)
})

function repoWithKodyRemote(files: Record<string, string>) {
	const local = repo(files)
	const remote = mkdtempSync(join(tmpdir(), 'kody-publish-remote-'))
	git(remote, 'init', '--quiet', '--bare')
	git(local.dir, 'remote', 'add', 'kody', remote)
	git(local.dir, 'push', '--quiet', '-u', 'kody', 'HEAD:main')
	return { ...local, remote }
}

function fakePublishCall(input: {
	remote: string
	/** What `packageGetGitRemote` returns; defaults to the bare repo path. */
	mintedRemote?: string
	confirm?: (expected: string) => string
}) {
	const calls: Array<{ operationId: string; params: Record<string, unknown> }> =
		[]
	const call = async (operationId: string, params: Record<string, unknown>) => {
		calls.push({ operationId, params })
		if (operationId === 'packageGetGitRemote') {
			return {
				remote: input.mintedRemote ?? input.remote,
				git_extra_header: 'Authorization: Bearer minted-for-this-publish',
			}
		}
		if (operationId === 'packagePublishBuildCreate') {
			const expected = String(params.expected_commit)
			// Kody resolves the commit from its own copy of the repo.
			const serverHead = git(input.remote, 'rev-parse', 'refs/heads/main')
			return {
				build_id: 'pb_1',
				package_id: 'pkg-1',
				commit: input.confirm ? input.confirm(expected) : serverHead,
				upload_path: '/v1/publish-builds/pb_1',
				upload_ticket: 'kpb_ticket',
			}
		}
		return { status: 'published' }
	}
	return { call, calls }
}

test('--build local refuses a dirty tree before pushing or asking Kody', async () => {
	const { dir, remote } = repoWithKodyRemote({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	writeFileSync(join(dir, 'index.ts'), 'export default 2')
	const kody = fakePublishCall({ remote })
	await assert.rejects(
		runPublishWithBuild({
			build: 'local',
			target: { kody_id: '@me/pkg' },
			call: kody.call,
			apiUrl: 'https://kody.test',
			cwd: dir,
			interactive: false,
			writeErr: () => {},
			fetchFn: fakeServer().fetchFn,
			loadBuilder: fakeBuilder,
		}),
		/clean working tree/,
	)
	assert.equal(kody.calls.length, 0)
})

test('--build local pushes an unpushed HEAD, has Kody confirm it, then builds it', async () => {
	const {
		dir,
		remote,
		commit: pushedBefore,
	} = repoWithKodyRemote({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	writeFileSync(join(dir, 'index.ts'), 'export default 2')
	git(dir, 'commit', '--quiet', '-am', 'local change')
	const head = git(dir, 'rev-parse', 'HEAD')
	assert.notEqual(head, pushedBefore)
	assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), pushedBefore)
	const kody = fakePublishCall({ remote })
	const server = fakeServer()
	const result = await runPublishWithBuild({
		build: 'local',
		target: { kody_id: '@me/pkg' },
		call: kody.call,
		apiUrl: 'https://kody.test',
		cwd: dir,
		interactive: false,
		writeErr: () => {},
		fetchFn: server.fetchFn,
		loadBuilder: fakeBuilder,
	})
	assert.deepEqual(result, { status: 'published' })
	// Pushed as-is: no new commit, and the remote is at HEAD.
	assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
	assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), head)
	assert.deepEqual(
		kody.calls.map((entry) => entry.operationId),
		[
			'packageGetGitRemote',
			'packagePublishBuildCreate',
			'packagePublishExternalPush',
		],
	)
	assert.deepEqual(kody.calls[0]!.params, {
		kody_id: '@me/pkg',
		scope: 'write',
		ttl_seconds: 900,
	})
	assert.equal(kody.calls[1]!.params.expected_commit, head)
	assert.equal((server.sealed() as { commit: string }).commit, head)
})

for (const outcome of ['recovered', 'exhausted', 'non-404'] as const) {
	test(`--build local rollout retry: ${outcome}`, async (t) => {
		const { dir, remote, commit } = repoWithKodyRemote({
			'package.json': '{}',
			'index.ts': 'export default 1',
		})
		t.after(() => {
			for (const path of [dir, remote])
				rmSync(path, { recursive: true, force: true })
		})
		const events =
			[{ type: 'files', files: [] }, { type: 'done' }]
				.map((event) => JSON.stringify(event))
				.join('\n') + '\n'
		const artifact = gzipSync(
			JSON.stringify({
				entry: Buffer.from(
					`export default { fetch: () => new Response(${JSON.stringify(events)}) }; // ${dir}`,
				).toString('base64'),
				wasm: {},
			}),
		)
		const unavailable = '0'.repeat(64)
		const available = createHash('sha256').update(artifact).digest('hex')
		const kody = fakePublishCall({ remote })
		let attempts = 0
		const downloads: Array<string> = []
		const uploads: Array<string> = []
		const publish = runPublishWithBuild({
			build: 'local',
			target: { kody_id: '@me/pkg' },
			call: async (operation, params) => {
				const result = await kody.call(operation, params)
				if (operation !== 'packagePublishBuildCreate') return result
				assert.equal(params.expected_commit, commit)
				const attempt = ++attempts
				return {
					...result,
					build_id: `pb_${attempt}`,
					upload_path: `/v1/publish-builds/pb_${attempt}`,
					upload_ticket: `ticket_${attempt}`,
					builder_digest:
						outcome === 'recovered' && attempt > 1 ? available : unavailable,
				}
			},
			apiUrl: 'https://kody.test',
			cwd: dir,
			interactive: false,
			writeErr: () => {},
			fetchFn: async (url, init) => {
				const path = new URL(String(url)).pathname
				if (path.startsWith('/v1/publish-builders/')) {
					downloads.push(path)
					if (path === publishBuilderArtifactPath(available))
						return new Response(artifact)
					assert.equal(path, publishBuilderArtifactPath(unavailable))
					return new Response(null, {
						status: outcome === 'non-404' ? 503 : 404,
					})
				}
				uploads.push(path)
				assert.equal(
					new Headers(init?.headers).get('authorization'),
					'Bearer ticket_2',
				)
				return Response.json({ status: 'sealed' })
			},
		})
		if (outcome === 'recovered') {
			assert.deepEqual(await publish, { status: 'published' })
			assert.deepEqual(
				downloads,
				[unavailable, available].map(publishBuilderArtifactPath),
			)
			assert.deepEqual(uploads, [
				'/v1/publish-builds/pb_2',
				'/v1/publish-builds/pb_2/seal',
			])
			assert.equal(kody.calls.at(-1)?.params.publish_build_id, 'pb_2')
		} else {
			await assert.rejects(
				publish,
				outcome === 'exhausted'
					? /still unavailable .* after retrying with fresh tickets/
					: /HTTP 503/,
			)
			assert.equal(attempts, outcome === 'exhausted' ? 4 : 1)
			assert.equal(downloads.length, attempts)
			assert.deepEqual(uploads, [])
			assert.equal(
				kody.calls.some(
					({ operationId }) => operationId === 'packagePublishExternalPush',
				),
				false,
			)
		}
		assert.equal(
			kody.calls.filter(
				({ operationId }) => operationId === 'packageGetGitRemote',
			).length,
			1,
		)
	})
}

test('--build local never builds or uploads a commit Kody does not confirm', async () => {
	const { dir, remote } = repoWithKodyRemote({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	let builderStarted = false
	const loadBuilder = async () => {
		builderStarted = true
		return await fakeBuilder()
	}
	const server = fakeServer()
	const kody = fakePublishCall({ remote, confirm: () => '0'.repeat(40) })
	await assert.rejects(
		runPublishWithBuild({
			build: 'local',
			target: { kody_id: '@me/pkg' },
			call: kody.call,
			apiUrl: 'https://kody.test',
			cwd: dir,
			interactive: false,
			writeErr: () => {},
			fetchFn: server.fetchFn,
			loadBuilder,
		}),
		/Nothing was built or uploaded/,
	)
	// The server's own refusal (expected_commit mismatch) stops it the same way.
	await assert.rejects(
		runPublishWithBuild({
			build: 'local',
			target: { kody_id: '@me/pkg' },
			call: async (operationId, params) => {
				if (operationId !== 'packagePublishBuildCreate') {
					return await kody.call(operationId, params)
				}
				throw new Error(
					'Kody sees abc, not your commit def. Nothing was built.',
				)
			},
			apiUrl: 'https://kody.test',
			cwd: dir,
			interactive: false,
			writeErr: () => {},
			fetchFn: server.fetchFn,
			loadBuilder,
		}),
		/Nothing was built/,
	)
	assert.equal(builderStarted, false)
	assert.equal(server.puts.length, 0)
	assert.equal(server.sealed(), null)
	assert.deepEqual(
		kody.calls.map((entry) => entry.operationId),
		['packageGetGitRemote', 'packagePublishBuildCreate', 'packageGetGitRemote'],
	)
})

/**
 * Serves a bare repo over git smart HTTP (`git http-backend`) and answers 401
 * unless the request carries `authorization`, like a Kody minted remote.
 */
async function authenticatedGitRemote(bareDir: string, authorization: string) {
	let requestedProtocol: string | undefined
	const server = createServer((request, response) => {
		if (request.headers.authorization !== authorization) {
			response.writeHead(401, { 'www-authenticate': 'Basic realm="kody"' })
			response.end()
			return
		}
		const url = new URL(request.url ?? '/', 'http://127.0.0.1')
		requestedProtocol ??= String(request.headers['git-protocol'] ?? '')
		const backend = spawn('git', ['http-backend'], {
			env: {
				...process.env,
				GIT_PROJECT_ROOT: dirname(bareDir),
				GIT_HTTP_EXPORT_ALL: '1',
				REMOTE_USER: 'x',
				REQUEST_METHOD: request.method ?? 'GET',
				PATH_INFO: url.pathname,
				QUERY_STRING: url.search.slice(1),
				CONTENT_TYPE: request.headers['content-type'] ?? '',
				HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
				HTTP_GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
			},
		})
		request.pipe(backend.stdin)
		const chunks: Array<Buffer> = []
		backend.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
		backend.on('close', () => {
			const output = Buffer.concat(chunks)
			const split = output.indexOf('\r\n\r\n')
			const headers = output.subarray(0, split).toString('utf8').split('\r\n')
			let status = 200
			for (const line of headers) {
				const [name, ...rest] = line.split(':')
				const value = rest.join(':').trim()
				if (name!.toLowerCase() === 'status') status = Number.parseInt(value)
				else response.setHeader(name!, value)
			}
			response.writeHead(status)
			response.end(output.subarray(split + 4))
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	return {
		url: `http://127.0.0.1:${port}/${basename(bareDir)}`,
		protocol: () => requestedProtocol,
		close: () => new Promise((resolve) => server.close(resolve)),
	}
}

test('--build local pushes with a remote Kody mints, not the expired credential the clone stored', async () => {
	const { dir, remote } = repoWithKodyRemote({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	// The clone's remote answers 403 the way an Artifacts remote does once
	// the token the checkout stored has expired.
	const expired = createServer((_request, response) => {
		response.writeHead(403).end('token expired')
	})
	await new Promise<void>((resolve) => expired.listen(0, '127.0.0.1', resolve))
	const minted = await authenticatedGitRemote(
		remote,
		'Bearer minted-for-this-publish',
	)
	try {
		const { port } = expired.address() as AddressInfo
		git(
			dir,
			'remote',
			'set-url',
			'kody',
			`http://x:expired-token@127.0.0.1:${port}/package.git`,
		)
		writeFileSync(join(dir, 'index.ts'), 'export default 2')
		git(dir, 'commit', '--quiet', '-am', 'local change')
		const head = git(dir, 'rev-parse', 'HEAD')
		const kody = fakePublishCall({ remote, mintedRemote: minted.url })
		const result = await runPublishWithBuild({
			build: 'local',
			target: { kody_id: '@me/pkg' },
			call: kody.call,
			apiUrl: 'https://kody.test',
			cwd: dir,
			interactive: false,
			writeErr: () => {},
			fetchFn: fakeServer().fetchFn,
			loadBuilder: fakeBuilder,
		})
		assert.deepEqual(result, { status: 'published' })
		assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), head)
	} finally {
		await new Promise((resolve) => expired.close(resolve))
		await minted.close()
	}
})

test('a cloud resource-limit refusal prints the offload commands and docs link for agents', async () => {
	const refusal = {
		status: 'refused',
		message: `Out of memory. See ${publishLargePackagesDocsUrl}`,
	}
	assert.equal(isResourceLimitRefusal(refusal), true)
	assert.equal(isResourceLimitRefusal({ status: 'published' }), false)
	let stderr = ''
	const result = await runPublishWithBuild({
		build: null,
		target: { kody_id: '@me/big' },
		call: async () => refusal,
		apiUrl: 'https://kody.test',
		cwd: process.cwd(),
		interactive: false,
		writeErr: (text) => {
			stderr += text
		},
	})
	assert.equal(result, refusal)
	assert.match(stderr, /--build local/)
	assert.match(stderr, /--context <name>/)
	assert.match(stderr, /execution-contexts#try-publishing-from-a-context/)
	assert.ok(stderr.includes(publishLargePackagesDocsUrl))
	assert.ok(offloadCommandsText('@me/big').includes('@me/big'))
})

test('--build rejects unknown values', async () => {
	await assert.rejects(
		runPublishWithBuild({
			build: 'cloud',
			target: {},
			call: async () => ({}),
			apiUrl: 'https://kody.test',
			cwd: process.cwd(),
			interactive: false,
			writeErr: () => {},
		}),
		/--build must be local or context/,
	)
})

test('uploads go to the Open API host the CLI uses, not the app origin', () => {
	assert.equal(
		publishBuildUploadUrl(
			'https://kody-pr-1-api.example.dev',
			'/v1/publish-builds/pb_1',
		),
		'https://kody-pr-1-api.example.dev/v1/publish-builds/pb_1',
	)
	assert.equal(
		publishBuildUploadUrl('http://localhost:3742/', '/v1/publish-builds/pb_1'),
		'http://localhost:3742/v1/publish-builds/pb_1',
	)
})

test('a resource-limit HTTP error still prints the offload commands', async () => {
	const failure = new OpenApiError(
		`Exceeded memory limit. See ${publishLargePackagesDocsUrl}`,
		{ status: 500 },
	)
	let stderr = ''
	await assert.rejects(
		runPublishWithBuild({
			build: null,
			target: { kody_id: '@me/big' },
			call: async () => {
				throw failure
			},
			apiUrl: 'https://kody.test',
			cwd: process.cwd(),
			interactive: false,
			writeErr: (text) => {
				stderr += text
			},
		}),
		(error) => error === failure,
	)
	assert.match(stderr, /--build local/)
	assert.ok(stderr.includes(publishLargePackagesDocsUrl))
	await assert.rejects(
		runPublishWithBuild({
			build: null,
			target: {},
			call: async () => {
				throw new OpenApiError('Unauthorized', { status: 401 })
			},
			apiUrl: 'https://kody.test',
			cwd: process.cwd(),
			interactive: false,
			writeErr: () => {
				throw new Error('should not print offload commands')
			},
		}),
		/Unauthorized/,
	)
})

test('the context clone token goes in git config env, never argv or the URL', () => {
	const env = contextCloneGitEnv('art_secret?expires=123')
	assert.equal(env.GIT_CONFIG_KEY_0, 'http.extraHeader')
	assert.equal(
		env.GIT_CONFIG_VALUE_0,
		`Authorization: Basic ${Buffer.from('x:art_secret').toString('base64')}`,
	)
	assert.equal(env.GIT_TERMINAL_PROMPT, '0')
})

test('a context requests protocol v2 directly from Artifacts even on a machine configured for v0', async (t) => {
	const { dir, remote, commit } = repoWithKodyRemote({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	const upstream = await authenticatedGitRemote(
		remote,
		`Basic ${Buffer.from('x:context-token').toString('base64')}`,
	)
	const previous = process.env.GIT_CONFIG_GLOBAL
	t.after(async () => {
		if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL
		else process.env.GIT_CONFIG_GLOBAL = previous
		await upstream.close()
		for (const path of [dir, remote])
			rmSync(path, { recursive: true, force: true })
	})
	const config = join(dir, '.git', 'runner.gitconfig')
	writeFileSync(config, '[protocol]\n\tversion = 0\n')
	process.env.GIT_CONFIG_GLOBAL = config
	const upload = fakeServer()
	const built = await runContextPublishBuild({
		source: {
			kind: 'publish-build',
			buildId: 'pb_1',
			packageId: 'pkg-1',
			packageName: '@probe/package',
			commit,
			builderVersion: publishBuilderVersion,
			plan: {
				manifestSha256: createHash('sha256').update('{}').digest('hex'),
				rootManifest: {},
				artifactTargets: [],
				typecheckTargets: [],
			},
			clone: { remote: upstream.url, token: 'context-token', expiresAt: '' },
			upload: { path: '/v1/publish-builds/pb_1', ticket: 'kpb_ticket' },
		},
		userId: 'user-1',
		apiUrl: 'https://kody.test',
		fetchFn: upload.fetchFn,
		loadBuilder: fakeBuilder,
	})
	assert.equal(upstream.protocol(), 'version=2')
	assert.equal(built.commit, commit)
	assert.equal(built.targets, 1)
	assert.ok(upload.sealed())
})

test('dev check with offline and local build typechecks ESM callables with the frozen builder without fetching', async (t) => {
	const { dir } = repo({
		'package.json': JSON.stringify({
			name: '@test/offline',
			type: 'module',
			exports: { '.': './index.ts' },
			kody: {
				id: 'offline',
				description: 'Offline check fixture',
				jobs: {
					tick: {
						entry: './job.ts',
						schedule: { type: 'interval', every: '1h' },
					},
				},
				subscriptions: {
					'email.message.received': { handler: './handler.ts' },
				},
			},
		}),
		'tsconfig.json': JSON.stringify({
			compilerOptions: {
				module: 'nodenext',
				moduleResolution: 'nodenext',
				allowImportingTsExtensions: true,
				noEmit: true,
				strict: true,
			},
		}),
		'index.ts': 'export default function run() { return 1 }',
		'job.ts': "import run from './index.ts'\nexport default async () => run()",
		'handler.ts':
			"import run from './index.ts'\nexport default async () => run()",
		'README.md': '# Offline check fixture',
		'AGENTS.md': '# Offline check fixture',
	})
	const cache = mkdtempSync(join(tmpdir(), 'kody-offline-check-'))
	const previousCache = process.env.KODY_CACHE_DIR
	const previousWorkerd = process.env.KODY_WORKERD_PATH
	t.after(() => {
		if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
		else process.env.KODY_CACHE_DIR = previousCache
		if (previousWorkerd === undefined) delete process.env.KODY_WORKERD_PATH
		else process.env.KODY_WORKERD_PATH = previousWorkerd
		for (const path of [dir, cache])
			rmSync(path, { recursive: true, force: true })
	})
	process.env.KODY_WORKERD_PATH = await ensureWorkerdBinary()
	process.env.KODY_CACHE_DIR = cache
	const fetch = t.mock.method(
		globalThis,
		'fetch',
		async () => new Response(null, { status: 503 }),
	)
	const notice = t.mock.method(console, 'error', () => {})
	let stdout = ''
	const code = await runDevCheck({
		target: 'mock',
		cwd: dir,
		io: {
			stdout: (line) => {
				stdout += line
			},
			stderr: () => {},
		},
		offline: true,
		localBuild: { apiUrl: 'https://kody.test' },
	})
	assert.equal(code, 0, stdout)
	assert.match(stdout, /local publish build.*4 targets/)
	assert.match(
		String(notice.mock.calls[0]?.arguments[0]),
		/Using the embedded v3 publish builder/,
	)
	assert.equal(fetch.mock.callCount(), 0)
})

test('a builder that fails to start leaves no temp folder', async (t) => {
	const { dir } = repo({ 'index.ts': 'export default 1' })
	const privateTmp = mkdtempSync(join(tmpdir(), 'kody-publish-builder-tmp-'))
	t.after(() => {
		for (const path of [dir, privateTmp])
			rmSync(path, { recursive: true, force: true })
	})
	const previous = {
		KODY_PUBLISH_BUILDER_DIR: process.env.KODY_PUBLISH_BUILDER_DIR,
		TMPDIR: process.env.TMPDIR,
		TEMP: process.env.TEMP,
		TMP: process.env.TMP,
	}
	process.env.KODY_PUBLISH_BUILDER_DIR = join(dir, 'no-builder-here')
	process.env.TMPDIR = privateTmp
	process.env.TEMP = privateTmp
	process.env.TMP = privateTmp
	try {
		await assert.rejects(
			buildWorkingTreeLocally({
				dir,
				packageId: 'pkg-1',
				apiUrl: 'https://kody.test',
				loadBuilder: () => loadPublishBuilder(),
			}),
		)
	} finally {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
	const leftovers = readdirSync(privateTmp).filter((name) =>
		name.startsWith('kody-publish-builder-'),
	)
	assert.deepEqual(leftovers, [])
})

test('--context asks Kody to build on that context and is refused with --build local', async () => {
	const calls: Array<{ operationId: string; params: Record<string, unknown> }> =
		[]
	const call = async (operationId: string, params: Record<string, unknown>) => {
		calls.push({ operationId, params })
		return { status: 'published' }
	}
	const base = {
		target: { kody_id: '@me/pkg' },
		call,
		apiUrl: 'https://kody.test',
		cwd: tmpdir(),
		interactive: false,
		writeErr: () => {},
	}
	assert.deepEqual(
		await runPublishWithBuild({ ...base, build: null, context: 'build-box' }),
		{ status: 'published' },
	)
	assert.deepEqual(calls, [
		{
			operationId: 'packagePublishExternalPush',
			params: { kody_id: '@me/pkg', context: 'build-box' },
		},
	])
	await assert.rejects(
		runPublishWithBuild({ ...base, build: 'local', context: 'build-box' }),
		/cannot be combined with --build local/,
	)
	assert.equal(calls.length, 1)
})

test('the context build uses the server plan even when its bundled schema predates form signing', async (t) => {
	const manifest = JSON.stringify({
		name: '@probe/form-webhook',
		version: '1.0.0',
		exports: { './receive': './receive.ts', './helper': './helper.ts' },
		kody: {
			id: 'form-webhook',
			description: 'Synthetic form-signed webhook.',
			webhooks: [
				{
					name: 'receive',
					export: './receive',
					verification: {
						type: 'hmac-sha1',
						header: 'x-form-signature',
						secretName: 'exampleKey',
						encoding: 'base64',
						signedPayload: 'url.form-sorted',
					},
				},
			],
		},
	})
	const { dir, commit } = repo({
		'package.json': manifest,
		'receive.ts':
			'import helper from "kody:@probe/form-webhook/helper"; export default function receive() { return new Response(helper()) }',
		'helper.ts':
			'export default function helper() { return "self-import marker" }',
	})
	const builderDir = join(dir, 'builder')
	const previous = process.env.KODY_PUBLISH_BUILDER_DIR
	process.env.KODY_PUBLISH_BUILDER_DIR = builderDir
	t.after(() => {
		if (previous === undefined) delete process.env.KODY_PUBLISH_BUILDER_DIR
		else process.env.KODY_PUBLISH_BUILDER_DIR = previous
		rmSync(dir, { recursive: true, force: true })
	})
	await buildPublishBuilder({ outDir: builderDir })
	const bundlePath = join(builderDir, 'publish-builder.js')
	const bundle = readFileSync(bundlePath, 'utf8')
	const bundledEnum =
		/webhookSignedPayloadValues = \[[^\]]+"url\.form-sorted"[^\]]*\]/
	assert.match(bundle, bundledEnum)
	writeFileSync(
		bundlePath,
		bundle.replace(
			bundledEnum,
			'webhookSignedPayloadValues = ["body", "timestamp.body"]',
		),
	)

	const artifactTargets = [
		{
			kind: 'module',
			bundleKind: 'module',
			entryPoint: 'receive.ts',
			artifactName: './receive',
		},
		{
			kind: 'importable-module',
			bundleKind: 'importable-module',
			entryPoint: 'receive.ts',
			artifactName: './receive',
		},
	] satisfies EcpPublishBuildSource['plan']['artifactTargets']
	const source = {
		kind: 'publish-build',
		buildId: 'pb_1',
		packageId: 'pkg-1',
		packageName: '@probe/form-webhook',
		commit,
		builderVersion: publishBuilderVersion,
		plan: {
			manifestSha256: createHash('sha256').update(manifest).digest('hex'),
			rootManifest: JSON.parse(manifest),
			artifactTargets,
			typecheckTargets: [
				{ path: 'receive.ts', kind: 'module', emittedEventTopics: [] },
			],
		},
		clone: { remote: dir, token: 'synthetic-clone', expiresAt: '' },
		upload: { path: '/v1/publish-builds/pb_1', ticket: 'kpb_ticket' },
	} satisfies EcpPublishBuildSource
	const upload = fakeServer()
	const input = {
		userId: 'user-1',
		apiUrl: 'https://kody.test',
		fetchFn: upload.fetchFn,
		loadBuilder: () => loadPublishBuilder(),
	}
	await assert.rejects(
		runContextPublishBuild({
			...input,
			source: {
				...source,
				plan: { ...source.plan, manifestSha256: 'a'.repeat(64) },
			},
		}),
		/package.json does not match the server's publish build plan/,
	)
	assert.equal(upload.sealed(), null)
	await assert.rejects(
		runContextPublishBuild({
			...input,
			source: { ...source, builderVersion: 2 },
		}),
		/supported server publish build plan/,
	)
	const result = await runContextPublishBuild({ ...input, source })
	assert.equal(result.targets, artifactTargets.length)
	assert.equal(upload.sealed()?.builderVersion, publishBuilderVersion)
	const sealedTargets = upload.sealed()?.targets
	assert(Array.isArray(sealedTargets))
	assert.deepEqual(
		sealedTargets.map(({ kind, bundleKind, entryPoint, artifactName }) => ({
			kind,
			bundleKind,
			entryPoint,
			artifactName,
		})),
		artifactTargets,
	)
	const modules = [...upload.chunks.values()].map((bytes) => bytes.toString())
	assert(!modules.some((source) => source.includes('.__kody_linked__/')))
	assert(modules.some((source) => source.includes('self-import marker')))
})

test('a context publish build on a machine without git says so', async () => {
	const path = process.env.PATH
	process.env.PATH = mkdtempSync(join(tmpdir(), 'kody-no-git-'))
	try {
		await assert.rejects(
			runContextPublishBuild({
				source: {
					kind: 'publish-build',
					buildId: 'pb_1',
					packageId: 'pkg-1',
					packageName: '@probe/package',
					commit: 'a'.repeat(40),
					builderVersion: publishBuilderVersion,
					plan: {
						manifestSha256: 'a'.repeat(64),
						rootManifest: {},
						artifactTargets: [],
						typecheckTargets: [],
					},
					clone: {
						remote: 'https://example.com/repo.git',
						token: 'token',
						expiresAt: '',
					},
					upload: { path: '/v1/publish-builds/pb_1', ticket: 'ticket' },
				},
				userId: 'user-1',
				apiUrl: 'https://kody.example',
			}),
			{ message: gitMissingMessage },
		)
	} finally {
		process.env.PATH = path
	}
})

test('postPublishBuilderRequest streams NDJSON targets with binary Wasm bytes and surfaces premature close', async () => {
	const wasmTagged = Buffer.concat([
		Buffer.from('wasm\0', 'utf8'),
		Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
	])
	let mode: 'ok' | 'error' | 'truncated' = 'ok'
	const server = createServer((req, res) => {
		req.resume()
		req.on('end', () => {
			res.writeHead(200, { 'content-type': 'application/x-ndjson' })
			if (mode === 'error') {
				res.end(
					`${JSON.stringify({ type: 'error', message: 'Typecheck failed' })}\n`,
				)
				return
			}
			const filesLine = `${JSON.stringify({
				type: 'files',
				files: [{ path: 'src/add.wasm', size: 8, sha256: 'a'.repeat(64) }],
			})}\n`
			res.write(filesLine.slice(0, 20))
			res.write(filesLine.slice(20))
			if (mode === 'truncated') {
				res.end()
				return
			}
			res.write(
				`${JSON.stringify({
					type: 'target',
					target: {
						kind: 'export',
						bundleKind: 'module',
						artifactName: '.',
						entryPoint: 'src/index.ts',
					},
					mainModule: 'bundle.js',
					modules: {
						'bundle.js': Buffer.from('js\0export default 1').toString('base64'),
						'./.__kody_wasm__/add.wasm': wasmTagged.toString('base64'),
					},
				})}\n`,
			)
			res.end(`${JSON.stringify({ type: 'done' })}\n`)
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const port = (server.address() as AddressInfo).port
	try {
		const output: Array<string> = []
		const built = await postPublishBuilderRequest({
			port,
			payload: '{}',
			getStderr: () => '',
			onOutput: (message) => output.push(message),
		})
		assert.deepEqual(output, ['Built src/index.ts (module).'])
		assert.equal(built.files.length, 1)
		assert.equal(built.targets.length, 1)
		assert.deepEqual(
			built.targets[0]?.modules['./.__kody_wasm__/add.wasm'],
			new Uint8Array(wasmTagged),
		)

		mode = 'error'
		await assert.rejects(
			postPublishBuilderRequest({ port, payload: '{}', getStderr: () => '' }),
			/Typecheck failed/,
		)

		mode = 'truncated'
		await assert.rejects(
			postPublishBuilderRequest({
				port,
				payload: '{}',
				getStderr: () => 'workerd exited early',
			}),
			/builder stream ended before completion[\s\S]*workerd exited early/,
		)
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()))
	}
})

test(
	'context builds upload generated assets without credentials or a Git change',
	{ skip: process.platform !== 'darwin' },
	async (t) => {
		const { dir } = repo({
			'package.json': JSON.stringify({
				name: '@probe/site',
				version: '1.0.0',
				scripts: { 'kody:build-assets': 'node build.cjs' },
				kody: {
					id: 'site',
					description: 'Static site.',
					app: { entry: './app.ts', assets: './dist' },
				},
			}),
			'package-lock.json': JSON.stringify({
				name: 'site',
				version: '1.0.0',
				lockfileVersion: 3,
				packages: { '': { name: 'site', version: '1.0.0' } },
			}),
			'app.ts': 'export default {fetch(){return new Response("ok")}}',
			'.kodyignore': 'art.txt\nlinked.txt\ndangling.txt\npackage-lock.json\n',
			'art.txt': 'hello',
			'build.cjs': `const fs=require('node:fs')
 if(process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID || process.env.KODY_SANDBOX!=='seatbelt') throw Error('unsafe environment')
 fs.mkdirSync('dist')
 if(fs.lstatSync('linked.txt').isSymbolicLink() || fs.existsSync('dangling.txt')) throw Error('unexpected link')
 fs.writeFileSync('dist/index.html',fs.readFileSync('linked.txt'))
 fs.writeFileSync('dist/large.bin',Buffer.alloc(17*1024*1024,7))`,
		})
		symlinkSync('art.txt', join(dir, 'linked.txt'))
		symlinkSync('missing.txt', join(dir, 'dangling.txt'))
		git(dir, 'add', '.')
		git(dir, 'commit', '-qm', 'ignored build links')
		const commit = git(dir, 'rev-parse', 'HEAD')
		const previous = process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
		t.after(() => {
			rmSync(dir, { recursive: true, force: true })
			if (previous === undefined)
				delete process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
			else process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = previous
		})
		const server = fakeServer()
		const manifest = readFileSync(join(dir, 'package.json'), 'utf8')
		const { targetManifest } =
			await import('@kody-internal/shared/build-contract.ts')
		const buildRequest = {
			version: 1 as const,
			packageId: 'pkg-1',
			commit,
			assetDirectory: 'dist',
			targetsSha256: createHash('sha256')
				.update(
					targetManifest([
						{ kind: 'app', bundleKind: 'app', entryPoint: 'app.ts' },
					]),
				)
				.digest('hex'),
		}
		const transfers: Array<{ unit?: 'asset'; done: number; total: number }> = []
		const build = () =>
			runContextPublishBuild({
				onOutput(_line, progress) {
					if (progress) transfers.push(progress)
				},
				source: {
					kind: 'publish-build',
					buildRequest,
					packageName: '@probe/site',
					buildId: 'pb_1',
					packageId: 'pkg-1',
					commit,
					builderVersion: publishBuilderVersion,
					clone: { remote: dir, token: 'synthetic-clone', expiresAt: '' },
					upload: { path: '/v1/publish-builds/pb_1', ticket: 'kpb_ticket' },
					plan: {
						assetDirectory: 'dist',
						manifestSha256: createHash('sha256').update(manifest).digest('hex'),
						rootManifest: JSON.parse(manifest),
						artifactTargets: [
							{ kind: 'app', bundleKind: 'app', entryPoint: 'app.ts' },
						],
						typecheckTargets: [],
					},
				},
				userId: 'user',
				apiUrl: 'https://kody.test',
				fetchFn: server.fetchFn,
				loadBuilder: async () => {
					const builder = await loadPublishBuilder()
					return {
						...builder,
						buildPublishTargets(input) {
							assert.ok(
								!input.files.some(
									(f) =>
										f.path.endsWith('.txt') || f.path === 'package-lock.json',
								),
							)
							return builder.buildPublishTargets(input)
						},
					}
				},
			})
		process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = 'different'
		await assert.rejects(build, /context operator/)
		process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = 'pkg-1'
		await build()
		assert.deepEqual(transfers[0], { unit: 'asset', done: 0, total: 2 })
		const chunks = transfers.findIndex((progress) => !progress.unit)
		assert.ok(chunks > 0)
		assert.deepEqual(transfers[chunks - 1], {
			unit: 'asset',
			done: 2,
			total: 2,
		})
		assert.equal(transfers[chunks]!.done, 0)
		assert.equal(transfers.at(-1)!.done, transfers.at(-1)!.total)
		const sha = createHash('sha256').update('hello').digest('hex')
		assert.equal(server.sealed()?.assets, undefined)
		const sealed = server.sealed() as { files: Array<{ path: string }> }
		assert.ok(!sealed.files.some((file) => file.path === 'art.txt'))
		assert.equal(server.assetFiles.get(sha)?.toString(), 'hello')
		assert.equal(
			[...server.assetFiles.values()].some(
				(file) => file.length === 17 * 1024 * 1024,
			),
			true,
		)
		// Run the separate CI upload step against the same Git tree and public output.
		const { mkdirSync } = await import('node:fs')
		const { uploadProviderBuild } = await import('../src/provider-upload.js')
		const ci = fakeServer()
		mkdirSync(join(dir, 'dist'))
		writeFileSync(join(dir, 'dist/index.html'), 'hello')
		writeFileSync(
			join(dir, 'dist/large.bin'),
			Buffer.alloc(17 * 1024 * 1024, 7),
		)
		await uploadProviderBuild({
			dir,
			apiUrl: 'https://kody.test',
			job: {
				buildRequest,
				packageId: 'pkg-1',
				commit,
				assetDirectory: 'dist',
				buildId: 'pb_' + 'a'.repeat(24),
				ticket: 'kpb_ticket',
				builderVersion: publishBuilderVersion,
				expiresAt: new Date(Date.now() + 60000).toISOString(),
			},
			fetchFn: async (url, init) =>
				url instanceof URL
					? new Response(null, { status: 404 })
					: ci.fetchFn(url, init),
		})
		assert.deepEqual(ci.assetManifest(), server.assetManifest())
		for (const key of ['files', 'targets'])
			assert.deepEqual(ci.sealed()?.[key], server.sealed()?.[key])
		rmSync(join(dir, 'dist'), { recursive: true })
		assert.equal(git(dir, 'status', '--porcelain'), '')
	},
)

test('external CI uploads only the declared output for the requested commit', async (t) => {
	const { uploadProviderBuild } = await import('../src/provider-upload.js')
	const { mkdirSync, symlinkSync } = await import('node:fs')
	const { dir, commit } = repo({
		'package.json': JSON.stringify({
			name: '@probe/site',
			version: '1.0.0',
			scripts: { 'kody:build-assets': 'vite build' },
			kody: {
				id: 'site',
				description: 'Static site.',
				app: { entry: './app.ts', assets: './dist' },
			},
		}),
		'app.ts': 'export default {fetch(){return new Response("ok")}}',
	})
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	mkdirSync(join(dir, 'dist'))
	writeFileSync(join(dir, 'dist/index.html'), 'hello')
	const job = {
		commit,
		buildId: 'pb_' + 'a'.repeat(24),
		ticket: 'kpb_ticket',
		packageId: 'pkg-1',
		builderVersion: publishBuilderVersion,
		assetDirectory: 'dist',
		expiresAt: new Date(Date.now() + 60000).toISOString(),
	}
	const server = fakeServer()
	await assert.rejects(
		uploadProviderBuild({ job, dir, apiUrl: 'http://kody.test' }),
		/use https/,
	)
	const upload = (patch: Record<string, unknown>) =>
		uploadProviderBuild({
			job: { ...job, ...patch },
			dir,
			apiUrl: 'https://kody.test',
			fetchFn: async (url, init) =>
				url instanceof URL
					? new Response(null, { status: 404 })
					: server.fetchFn(url, init),
		})
	await assert.rejects(
		upload({ commit: 'f'.repeat(40) }),
		/requested build commit/,
	)
	await assert.rejects(
		upload({ buildRequest: { version: 2 } }),
		/Unsupported or mismatched/,
	)
	await assert.rejects(
		upload({
			buildRequest: {
				version: 1,
				packageId: job.packageId,
				assetDirectory: 'dist',
				commit,
				targetsSha256: '0'.repeat(64),
			},
		}),
		/built targets do not match/,
	)
	await assert.rejects(upload({ assetDirectory: '..' }), /committed manifest/)
	assert.equal(server.sealed(), null)
	await upload({})
	assert.equal(server.sealed()?.commit, commit)
	const hash = createHash('sha256').update('hello').digest('hex')
	assert.deepEqual(server.assetManifest(), {
		directory: 'dist',
		immutable: [],
		files: [{ path: 'index.html', bytes: 5, sha256: hash }],
	})
	assert.equal(server.assetFiles.get(hash)?.toString(), 'hello')
	assert.equal(server.sealed()?.assets, undefined)
	assert.doesNotMatch(JSON.stringify(server.sealed()?.files), /dist\/index/)
	if (process.platform !== 'win32') {
		symlinkSync('../package.json', join(dir, 'dist/link'))
		await assert.rejects(upload({}), /regular build files/)
	}
})

test(
	'context asset builds refuse a lockfile that cannot be materialized',
	{ skip: process.platform !== 'darwin' },
	async (t) => {
		const { buildContextAssets } =
			await import('../src/execution-context/build-assets.js')
		const previous = process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
		process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = 'lock-test'
		t.after(() => {
			if (previous === undefined)
				delete process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
			else process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = previous
		})
		const manifest = Buffer.from(
			JSON.stringify({
				scripts: { 'kody:build-assets': 'exit 73' },
				kody: { app: { assets: 'dist' } },
			}),
		)
		for (const path of ['package-lock.json', 'pnpm-lock.yaml']) {
			await assert.rejects(
				buildContextAssets({
					packageId: 'lock-test',
					directory: 'dist',
					manifestSha256: createHash('sha256').update(manifest).digest('hex'),
					tree: [
						{ path: 'package.json', bytes: manifest },
						// A broken pnpm lockfile must not switch the build to npm.
						...(path === 'pnpm-lock.yaml'
							? [{ path: 'package-lock.json', bytes: Buffer.from('{}') }]
							: []),
						{ path, readBytes: async () => null },
						{
							path: 'unrelated',
							readBytes: async () => assert.fail('read past missing lockfile'),
						},
					],
					upload: async () => assert.fail('unexpected upload'),
				}),
				{
					message: `The committed ${path} must resolve to a regular file before building assets.`,
				},
			)
		}
	},
)

test(
	'a real asset build streams both package script pipes and keeps asset bytes out of the log',
	{ skip: process.platform !== 'darwin', timeout: 20_000 },
	async (t) => {
		const { buildContextAssets } =
			await import('../src/execution-context/build-assets.js')
		const previous = process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
		process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = 'stream-test'
		t.after(() => {
			if (previous === undefined)
				delete process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
			else process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = previous
		})
		const identity = { name: 'stream-test', version: '1.0.0' }
		const manifest = JSON.stringify({
			...identity,
			scripts: { 'kody:build-assets': 'node compile.cjs' },
			kody: { app: { assets: 'dist' } },
		})
		const output: Array<string> = []
		let uploaded = false
		await buildContextAssets({
			packageId: 'stream-test',
			directory: 'dist',
			onOutput: (line) => output.push(line),
			upload: async (root) => {
				assert.ok(output.includes('from stdout'))
				assert.ok(output.includes('from stderr'))
				assert.equal(
					readFileSync(join(root, 'dist', 'index.html'), 'utf8'),
					'asset-only',
				)
				uploaded = true
			},
			manifestSha256: createHash('sha256').update(manifest).digest('hex'),
			tree: [
				{ path: 'package.json', bytes: Buffer.from(manifest) },
				{
					path: 'package-lock.json',
					bytes: Buffer.from(
						JSON.stringify({
							...identity,
							lockfileVersion: 3,
							packages: { '': identity },
						}),
					),
				},
				{
					path: 'compile.cjs',
					bytes: Buffer.from(
						[
							"const fs = require('node:fs')",
							"process.stdout.write('from ')",
							"console.log('stdout')",
							"console.error('from stderr')",
							"fs.mkdirSync('dist')",
							"fs.writeFileSync('dist/index.html', 'asset-only')",
						].join('\n'),
					),
				},
			],
		})
		assert.ok(uploaded)
		assert.doesNotMatch(output.join('\n'), /asset-only|dist\/index\.html/)
	},
)

test(
	'cancelling a context asset build stops the process group and clears scratch files',
	{ skip: process.platform !== 'darwin', timeout: 15000 },
	async (t) => {
		const { buildContextAssets } =
			await import('../src/execution-context/build-assets.js')
		const previous = process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
		const previousTmp = process.env.TMPDIR
		const root = mkdtempSync(join(tmpdir(), 'kody-cancel-test-'))
		process.env.TMPDIR = root
		t.after(() => {
			if (previousTmp === undefined) delete process.env.TMPDIR
			else process.env.TMPDIR = previousTmp
			rmSync(root, { recursive: true, force: true })
		})
		process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = 'cancel-test'
		t.after(() => {
			if (previous === undefined)
				delete process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
			else process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID = previous
		})
		const manifest = JSON.stringify({
			name: 'cancel-test',
			version: '1.0.0',
			scripts: { 'kody:build-assets': 'node wait.cjs' },
			kody: { app: { assets: 'dist' } },
		})
		const controller = new AbortController()
		const promise = buildContextAssets({
			upload: async () => assert.fail('Cancelled output must not upload'),
			signal: controller.signal,
			packageId: 'cancel-test',
			directory: 'dist',
			manifestSha256: createHash('sha256').update(manifest).digest('hex'),
			tree: [
				{ path: 'package.json', bytes: Buffer.from(manifest) },
				{
					path: 'package-lock.json',
					bytes: Buffer.from(
						JSON.stringify({
							name: 'cancel-test',
							version: '1.0.0',
							lockfileVersion: 3,
							packages: { '': { name: 'cancel-test', version: '1.0.0' } },
						}),
					),
				},
				{
					path: 'wait.cjs',
					bytes: Buffer.from(
						"require('node:fs').writeFileSync('ready-cancel-test',String(process.pid));setTimeout(()=>{},10000)",
					),
				},
			],
		})
		const rejected = assert.rejects(promise, { name: 'AbortError' })
		try {
			for (let i = 0; i < 150; i++) {
				for (const dir of readdirSync(tmpdir()).filter((name) =>
					name.startsWith('kody-assets-'),
				)) {
					const cwd = join(tmpdir(), dir)
					if (!readdirSync(cwd).includes('ready-cancel-test')) continue
					const pid = Number(
						readFileSync(join(cwd, 'ready-cancel-test'), 'utf8'),
					)
					controller.abort()
					await rejected
					assert.throws(() => readdirSync(cwd), { code: 'ENOENT' })
					assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
					return
				}
				await delay(50)
			}
			assert.fail('Build did not reach the waiting script')
		} finally {
			controller.abort()
			await rejected
		}
	},
)

test('a provider can upload a regular app from a clean checkout with no assets', async (t) => {
	const { uploadProviderBuild } = await import('../src/provider-upload.js')
	const { targetManifest } =
		await import('@kody-internal/shared/build-contract.ts')
	const { dir, commit } = repo({
		'package.json': JSON.stringify({
			name: '@probe/site',
			version: '1.0.0',
			kody: {
				id: 'site',
				description: 'Regular app',
				app: { entry: './app.ts' },
			},
		}),
		'app.ts': 'export default {fetch(){return new Response("ok")}}',
	})
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const server = fakeServer()
	const buildRequest = {
		version: 1,
		packageId: 'pkg-1',
		commit,
		assetDirectory: null,
		targetsSha256: createHash('sha256')
			.update(
				targetManifest([
					{ kind: 'app', bundleKind: 'app', entryPoint: 'app.ts' },
				]),
			)
			.digest('hex'),
	}
	const job = {
		...buildRequest,
		buildRequest,
		buildId: 'pb_' + 'a'.repeat(24),
		ticket: 'kpb_ticket',
		builderVersion: publishBuilderVersion,
		expiresAt: new Date(Date.now() + 60000).toISOString(),
	}
	await uploadProviderBuild({
		job,
		dir,
		apiUrl: 'https://kody.test',
		fetchFn: async (url, init) =>
			url instanceof URL
				? new Response(null, { status: 404 })
				: server.fetchFn(url, init),
	})
	assert.equal(server.sealed()?.commit, commit)
})

test('sandbox output is bounded and cannot select a host destination', async (t) => {
	const { receiveBuildAssets } =
		await import('../src/execution-context/build-assets.js')
	const { existsSync } = await import('node:fs')
	const root = mkdtempSync(join(tmpdir(), 'kody-receive-'))
	t.after(() => rmSync(root, { recursive: true, force: true }))
	const header = (path: string, size: number) =>
		Buffer.from(JSON.stringify([path, size]) + '\n')
	const receive = (...chunks: Array<Buffer>) =>
		receiveBuildAssets(
			(async function* () {
				yield* chunks
			})(),
			root,
			'dist',
		)
	for (const path of [
		'dist/../outside',
		'dist/.env',
		'dist/node_modules/a',
		'/tmp/other',
		'dist/a\\b',
	]) {
		await assert.rejects(receive(header(path, 0)), /public files/)
	}
	assert.equal(existsSync(join(root, 'outside')), false)
	await assert.rejects(
		receive(header('dist/large', 96 * 1024 * 1024)),
		/oversized/,
	)
	await assert.rejects(
		receive(header('dist/short', 4), Buffer.from('ab')),
		/Truncated/,
	)
	await assert.rejects(receive(Buffer.alloc(8193, 65)), /header/)
	const data = Buffer.concat([
		header('dist/empty', 0),
		header('dist/nested/file', 3),
		Buffer.from('abc'),
	])
	await receive(data.subarray(0, 2), data.subarray(2, -1), data.subarray(-1))
	await assert.rejects(receive(header('dist/nested/file', 0)), {
		code: 'EEXIST',
	})
	assert.equal(readFileSync(join(root, 'dist/nested/file'), 'utf8'), 'abc')
})

test('the CLI posts output while the builder is running, retries with the same cursor and drains before seal', async (t) => {
	const { dir, remote } = repoWithKodyRemote({
		'package.json': '{}',
		'index.ts': 'export default 1',
	})
	t.after(() => {
		rmSync(dir, { recursive: true, force: true })
		rmSync(remote, { recursive: true, force: true })
	})
	const kody = fakePublishCall({ remote })
	const server = fakeServer()
	const writes: Array<{ lines: Array<string>; offset: number }> = []
	let received!: () => void
	const firstLine = new Promise<void>((resolve) => {
		received = resolve
	})
	let active = false
	let sentWhileBuilding = false
	let sealedAt = 0
	const result = await runPublishWithBuild({
		build: 'local',
		target: { kody_id: '@me/pkg' },
		call: async (op, params) => {
			const answer = await kody.call(op, params)
			return op === 'packagePublishBuildCreate'
				? { ...answer, stream_output: true }
				: answer
		},
		apiUrl: 'https://kody.test',
		cwd: dir,
		interactive: false,
		writeErr: () => {},
		fetchFn: async (url, init) => {
			if (String(url).endsWith('/log')) {
				assert.equal(
					String(url),
					'https://kody.test/v1/publish-builds/pb_1/log',
				)
				assert.equal(
					new Headers(init?.headers).get('authorization'),
					'Bearer kpb_ticket',
				)
				writes.push(JSON.parse(String(init?.body)))
				if (writes.length === 1) throw new Error('Lost response')
				sentWhileBuilding ||= active
				received()
				return Response.json({ ok: true })
			}
			if (String(url).endsWith('/seal')) sealedAt = writes.length
			return server.fetchFn(url, init)
		},
		loadBuilder: async () => {
			const underlying = await fakeBuilder()
			return {
				...underlying,
				buildPublishTargets: async (input) => {
					active = true
					await Promise.race([
						firstLine,
						delay(3000, undefined, { ref: false }),
					])
					active = false
					return underlying.buildPublishTargets(input)
				},
			}
		},
	})
	assert.deepEqual(result, { status: 'published' })
	assert.ok(sentWhileBuilding)
	assert.equal(sealedAt, 4)
	assert.deepEqual(writes[0], writes[1])
	assert.equal(writes[0]?.offset, 0)
	assert.equal(writes[2]?.offset, writes[1]?.lines.length)
	assert.match(writes[2]!.lines[0]!, /^Uploading /)
	assert.match(writes[3]!.lines[0]!, /^Uploaded 1 of 1/)
})

test('a noisy install cannot crowd out upload progress or overflow a reconnect', async () => {
	const { builderTranscript } =
		await import('../src/execution-context/build-output.js')
	const { ecpBuildLogMaxChars, ecpBuildLogMaxLines } =
		await import('@kody-internal/shared/execution-context-protocol/frames.ts')
	for (const line of ['a', 'b'.repeat(16000)]) {
		const entries: Array<string> = []
		const counts: Array<number> = []
		const output = builderTranscript([], (offset, batch, progress) => {
			assert.equal(entries.length, offset)
			entries.push(...batch)
			if (progress) counts.push(progress.done)
		})
		for (let i = 0; i < 3000; i++) output.line(line)
		for (let done = 0; done <= 2000; done++)
			output.line('assets', { unit: 'asset', done, total: 2000 })
		for (let done = 0; done <= 400; done++)
			output.line('chunks', { done, total: 400 })
		output.finish()
		assert.ok(entries.length <= ecpBuildLogMaxLines)
		assert.ok(entries.join('').length <= ecpBuildLogMaxChars)
		assert.equal(
			entries.filter((text) => text.includes('limit reached')).length,
			1,
		)
		assert.equal(counts.length, 42)
		assert.equal(counts[20], 2000)
		assert.equal(counts[21], 0)
		assert.equal(counts.at(-1), 400)
		const sent = entries.splice(0)
		counts.splice(0)
		output.replay()
		assert.deepEqual(entries, sent)
		assert.deepEqual(counts, [400])
	}
})

test('a failed noisy build keeps its final diagnostics redacted and in order on replay', async () => {
	const { builderTranscript } =
		await import('../src/execution-context/build-output.js')
	const { ecpBuildLogMaxChars, ecpBuildLogMaxLines } =
		await import('@kody-internal/shared/execution-context-protocol/frames.ts')
	const entries: Array<string> = []
	const output = builderTranscript(['private-ticket'], (offset, batch) => {
		assert.equal(offset, entries.length)
		entries.push(...batch)
	})
	for (let i = 0; i < 3000; i++) output.line('installer ' + i)
	for (let i = 0; i < 40; i++)
		output.line('diagnostic ' + i + ' private-ticket')
	output.line('[error] src/routes.ts:19:8 Invalid route')
	output.finish(true)
	output.finish(true)
	assert.ok(entries.length <= ecpBuildLogMaxLines)
	assert.ok(entries.join('').length <= ecpBuildLogMaxChars)
	assert.doesNotMatch(
		entries.join(' '),
		/private-ticket|diagnostic 0 |installer 2999/,
	)
	assert.deepEqual(entries.slice(-2), [
		'diagnostic 39 [redacted]',
		'[error] src/routes.ts:19:8 Invalid route',
	])
	const sent = entries.splice(0)
	output.replay()
	assert.deepEqual(entries, sent)
})
