import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type * as EphemeralGitWorkspaceModule from './ephemeral-git-workspace.ts'

// Peak live memory is sampled (after a forced GC) on every git filesystem
// call: pack writes, index builds, and checkout all pass through it, which is
// where the clone holds the most bytes at once.
const memory = vi.hoisted(() => ({ sampling: false, baseline: 0, peak: 0 }))
function sampleLiveBytes() {
	globalThis.gc?.()
	const usage = process.memoryUsage()
	return usage.heapUsed + usage.arrayBuffers
}
vi.mock('./ephemeral-git-workspace.ts', async (importOriginal) => {
	const original = await importOriginal<typeof EphemeralGitWorkspaceModule>()
	return {
		...original,
		createEphemeralGitWorkspace() {
			const workspace = original.createEphemeralGitWorkspace()
			const promises = workspace.fs.promises as Record<string, unknown>
			for (const [name, method] of Object.entries(promises)) {
				if (typeof method !== 'function') continue
				promises[name] = async (...args: Array<unknown>) => {
					const result = await method.apply(promises, args)
					if (memory.sampling) {
						memory.peak = Math.max(memory.peak, sampleLiveBytes())
					}
					return result
				}
			}
			return workspace
		},
	}
})

const { cloneExternalPublishWorkspace } =
	await import('./external-publish-clone.ts')

const gitAvailable =
	spawnSync('git', ['--version'], { stdio: 'ignore', timeout: 5_000 })
		.status === 0
// Set to a file path to append peak live memory per scenario. Run node with
// `--expose-gc` so samples exclude garbage.
const memoryReportPath = process.env.KODY_PUBLISH_CLONE_MEMORY_REPORT
const gitFixtureTimeoutMs = 30_000

function git(cwd: string, args: Array<string>, input?: string | Uint8Array) {
	const result = spawnSync('git', args, {
		cwd,
		encoding: 'utf8',
		input,
		timeout: gitFixtureTimeoutMs,
		killSignal: 'SIGKILL',
	})
	if (result.error) {
		const code = (result.error as NodeJS.ErrnoException).code
		const detail =
			code === 'ETIMEDOUT'
				? `timed out after ${gitFixtureTimeoutMs}ms`
				: result.error.message
		throw new Error(
			`git fixture command failed (${detail}): git ${args.join(' ')} (cwd: ${cwd}, signal: ${result.signal ?? 'none'}, stderr: ${result.stderr?.trim() || 'none'})`,
		)
	}
	if (result.status !== 0) {
		throw new Error(
			`git fixture command exited ${result.status ?? 'null'} (signal: ${result.signal ?? 'none'}): git ${args.join(' ')} (cwd: ${cwd}, stderr: ${result.stderr?.trim() || 'none'})`,
		)
	}
	return result.stdout.trim()
}

type Server = {
	url: string
	uploadPacks: number
	responseBytes: number
	refusePinnedWant: boolean
	close: () => Promise<void>
}

let root = ''
let commits: Array<string> = []
let server: Server

async function createFixtureRepo(repo: string) {
	await mkdir(repo, { recursive: true })
	git(repo, ['init', '-q', '-b', 'main'])
	git(repo, ['config', 'user.email', 'fixture@example.com'])
	git(repo, ['config', 'user.name', 'Fixture'])
	git(repo, ['config', 'uploadpack.allowReachableSHA1InWant', 'true'])
	await writeFile(path.join(repo, 'package.json'), '{"name":"fixture"}\n')
	await mkdir(path.join(repo, 'assets'))
	// Incompressible blobs: an 18 MiB pack, under the 20 MiB clone limit.
	for (let index = 0; index < 36; index++) {
		await writeFile(
			path.join(repo, 'assets', `blob-${index}.bin`),
			randomBytes(512 * 1024),
		)
	}
	git(repo, ['add', '.'])
	git(repo, ['commit', '-q', '-m', 'initial'])
	for (let index = 0; index < 24; index++) {
		await writeFile(path.join(repo, 'counter.txt'), `${index}\n`)
		git(repo, ['add', '.'])
		git(repo, ['commit', '-q', '-m', `step ${index}`])
		commits.push(git(repo, ['rev-parse', 'HEAD']))
	}
}

function startGitHttpServer(repo: string) {
	const state = {
		uploadPacks: 0,
		responseBytes: 0,
		refusePinnedWant: false,
	}
	const httpServer = http.createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://localhost')
		if (url.pathname.endsWith('/info/refs')) {
			res.setHeader(
				'content-type',
				'application/x-git-upload-pack-advertisement',
			)
			res.write('001e# service=git-upload-pack\n0000')
			spawn('git', [
				'upload-pack',
				'--stateless-rpc',
				'--advertise-refs',
				repo,
			]).stdout.pipe(res)
			return
		}
		state.uploadPacks++
		const chunks: Array<Buffer> = []
		req.on('data', (chunk: Buffer) => chunks.push(chunk))
		req.on('end', () => {
			const body = Buffer.concat(chunks)
			res.setHeader('content-type', 'application/x-git-upload-pack-result')
			// The pinned request is the only one without multi_ack_detailed.
			if (
				state.refusePinnedWant &&
				!body.toString('latin1').includes('multi_ack_detailed')
			) {
				const line = 'ERR upload-pack: not our ref\n'
				res.end(`${(line.length + 4).toString(16).padStart(4, '0')}${line}`)
				return
			}
			const child = spawn('git', ['upload-pack', '--stateless-rpc', repo])
			child.stdout.on('data', (chunk: Buffer) => {
				state.responseBytes += chunk.byteLength
			})
			child.stdout.pipe(res)
			child.stdin.end(body)
		})
	})
	return new Promise<Server>((resolve) => {
		httpServer.listen(0, '127.0.0.1', () => {
			const address = httpServer.address()
			if (!address || typeof address === 'string') throw new Error('no port')
			resolve(
				Object.assign(state, {
					url: `http://127.0.0.1:${address.port}/repo.git`,
					close: () =>
						new Promise<void>((done) => httpServer.close(() => done())),
				}),
			)
		})
	})
}

async function cloneMeasured(label: string, checkoutCommit: string) {
	server.uploadPacks = 0
	server.responseBytes = 0
	memory.baseline = sampleLiveBytes()
	memory.peak = memory.baseline
	memory.sampling = Boolean(memoryReportPath)
	const clone = await cloneExternalPublishWorkspace({
		remote: server.url,
		token: 'fixture-token',
		branch: 'main',
		checkoutCommit,
	}).finally(() => {
		memory.sampling = false
	})
	if (memoryReportPath) {
		await appendFile(
			memoryReportPath,
			`${JSON.stringify({
				label,
				peakLiveMiB: Number(
					((memory.peak - memory.baseline) / 2 ** 20).toFixed(1),
				),
				uploadPackRequests: server.uploadPacks,
				responseMiB: Number((server.responseBytes / 2 ** 20).toFixed(1)),
			})}\n`,
		)
	}
	return clone
}

beforeAll(async () => {
	if (!gitAvailable) return
	root = await mkdtemp(path.join(tmpdir(), 'kody-publish-clone-'))
	await createFixtureRepo(path.join(root, 'repo'))
	server = await startGitHttpServer(path.join(root, 'repo'))
}, 60_000)

afterAll(async () => {
	await server?.close()
	if (root) await rm(root, { recursive: true, force: true })
})

for (const refusePinnedWant of [false, true]) {
	const mode = refusePinnedWant ? 'branch clone fallback' : 'pinned fetch'
	test.skipIf(!gitAvailable)(
		`${mode}: the branch tip publishes with one upload-pack`,
		{ timeout: 60_000 },
		async () => {
			server.refusePinnedWant = refusePinnedWant
			const tip = commits.at(-1)!
			const clone = await cloneMeasured(`${mode} tip`, tip)
			expect(clone.headCommit).toBe(tip)
			const { files } = await clone.collectFiles()
			expect(Object.keys(files)).toHaveLength(38)
			expect(files['counter.txt']).toBe('23\n')
			// The fallback spends one extra upload-pack on the refused want.
			expect(server.uploadPacks).toBe(refusePinnedWant ? 2 : 1)
		},
	)

	test.skipIf(!gitAvailable)(
		`${mode}: an older pinned commit checks out and keeps ancestry`,
		{ timeout: 60_000 },
		async () => {
			server.refusePinnedWant = refusePinnedWant
			const pinned = commits.at(-21)!
			const clone = await cloneMeasured(`${mode} 20 commits back`, pinned)
			expect(clone.headCommit).toBe(commits.at(-1))
			const { files } = await clone.collectFiles()
			expect(files['counter.txt']).toBe('3\n')
			// Pinned: one pack for the commit. Fallback: tip, then deepen 16, 32.
			expect(server.uploadPacks).toBe(refusePinnedWant ? 4 : 1)
			await expect(
				clone.isAncestorCommit({ ancestor: commits[0]!, descendant: pinned }),
			).resolves.toBe(true)
			await expect(
				clone.isAncestorCommit({
					ancestor: commits.at(-1)!,
					descendant: pinned,
				}),
			).resolves.toBe(false)
		},
	)
}

test.skipIf(!gitAvailable)(
	'deepening a pinned commit follows its parents even when main cannot reach it',
	{ timeout: 60_000 },
	async () => {
		server.refusePinnedWant = false
		const repo = path.join(root, 'repo')
		const side = git(repo, [
			'commit-tree',
			'HEAD^{tree}',
			'-p',
			commits[1]!,
			'-m',
			'side',
		])
		git(repo, ['branch', 'side', side])
		const pinned = git(repo, [
			'commit-tree',
			'HEAD^{tree}',
			'-p',
			side,
			'-m',
			'pinned',
		])
		git(repo, ['branch', 'pinned', pinned])
		const clone = await cloneMeasured('pinned on another branch', pinned)
		expect(clone.headCommit).toBe(commits.at(-1))
		expect(server.uploadPacks).toBe(1)
		await expect(
			clone.isAncestorCommit({
				ancestor: commits[0]!,
				descendant: pinned,
			}),
		).resolves.toBe(true)
		expect(server.uploadPacks).toBe(2)
		await expect(
			clone.isAncestorCommit({
				ancestor: commits.at(-1)!,
				descendant: pinned,
			}),
		).resolves.toBe(false)
	},
)

test.skipIf(!gitAvailable)(
	'an unknown commit falls back and stays a caller-facing missing commit',
	{ timeout: 60_000 },
	async () => {
		server.refusePinnedWant = false
		await expect(
			cloneExternalPublishWorkspace({
				remote: server.url,
				token: 'fixture-token',
				branch: 'main',
				checkoutCommit: 'f'.repeat(40),
			}),
		).rejects.toThrow('was not found in the package source')
	},
)

function gitOnlyEnv() {
	return {
		ARTIFACTS: {
			create: vi.fn(),
			get: async () => ({
				info: async () => ({ remote: server.url }),
				createToken: async () => ({
					id: 'test',
					scope: 'read',
					token: 'fixture-token',
				}),
				[Symbol.dispose]() {},
			}),
		},
	} as unknown as Env
}

test.skipIf(!gitAvailable)(
	'the Git-only picker follows shallow boundaries to distinguish a long range from a rewritten head',
	{ timeout: 60_000 },
	async () => {
		const { listArtifactCommitsAfter } =
			await import('./artifact-commit-log.ts')
		const repo = path.join(root, 'repo')
		server.refusePinnedWant = false
		server.uploadPacks = 0
		const tree = git(repo, ['mktree'])
		const commit = (subject: string, ...parents: Array<string>) =>
			git(repo, [
				'commit-tree',
				tree,
				...parents.flatMap((id) => ['-p', id]),
				'-m',
				subject,
			])
		const first = commit('base')
		const published = commit('published', first)
		const diverged = commit('diverged', first)
		let head = published
		for (let i = 1; i <= 25; i++) head = commit('change ' + i, head)
		git(repo, ['branch', 'picker', head])
		const query = {
			env: gitOnlyEnv(),
			repoId: 'repo-1',
			head,
			after: published,
			limit: 20,
		}
		const result = await listArtifactCommitsAfter(query)
		expect(result?.truncated).toBe(true)
		expect(result?.commits.map((c) => c.subject)).toEqual(
			Array.from({ length: 20 }, (_, i) => 'change ' + (25 - i)),
		)
		expect(server.uploadPacks).toBe(2)
		expect(
			await listArtifactCommitsAfter({ ...query, after: diverged }),
		).toBeNull()
		// A published parent can take a slot in the first page. The other
		// parent still leads to more pending commits beyond that page.
		const merge = commit('merge', head, diverged)
		git(repo, ['branch', 'picker-merge', merge])
		const short = await listArtifactCommitsAfter({
			...query,
			head: merge,
			after: diverged,
			limit: 2,
		})
		expect(short?.commits.map((c) => c.commit)).toEqual([merge, head])
		expect(short?.truncated).toBe(true)
		// The second parent here is also an ancestor of the published
		// first parent, but their connecting chain is longer than a page.
		const redundant = commit('redundant', head, first)
		git(repo, ['branch', 'picker-redundant', redundant])
		const single = await listArtifactCommitsAfter({
			...query,
			head: redundant,
			after: head,
		})
		expect(single?.commits.map((c) => c.commit)).toEqual([redundant])
		expect(single?.truncated).toBe(false)
	},
)

test.skipIf(!gitAvailable)(
	'the Git-only picker stops receiving an oversized history pack before indexing it',
	{ timeout: 60_000 },
	async () => {
		const { listArtifactCommitsAfter } =
			await import('./artifact-commit-log.ts')
		const repo = path.join(root, 'repo')
		server.refusePinnedWant = false
		// Reuse the fixture's 18 MiB tree without changing its worktree or main.
		const base = git(repo, ['rev-parse', 'main^{tree}'])
		const blobPath = path.join(root, 'oversized-history-blob.bin')
		await writeFile(blobPath, randomBytes(4 * 1024 * 1024))
		const blob = git(repo, ['hash-object', '-w', '--no-filters', blobPath])
		const tree = git(
			repo,
			['mktree'],
			`040000 tree ${base}\tbase\n100644 blob ${blob}\tmore.bin\n`,
		)
		const head = git(repo, ['commit-tree', tree, '-m', 'large'])
		git(repo, ['branch', 'picker-large', head])
		await expect(
			listArtifactCommitsAfter({
				env: gitOnlyEnv(),
				repoId: 'repo-1',
				head,
				after: null,
				limit: 20,
			}),
		).rejects.toThrow(/in-memory fetch budget/)
	},
)
