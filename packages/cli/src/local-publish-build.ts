import {
	uploadedMessage,
	type BuilderLine,
} from './execution-context/build-output.js'
import {
	checkBuildRequest,
	targetManifest,
	type BuildRequestV1,
} from '@kody-internal/shared/build-contract.ts'
import { assetBuildDirectory } from '@kody-internal/shared/publish-assets.ts'
import { resolvePinnedGitFiles } from '@kody-internal/shared/pinned-git-file.ts'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { cliApiHeaders } from './client-telemetry.js'
import { readRateLimit } from './rate-limit.js'
import { parseRetryAfterMs } from './cpu-budget-retry.js'
import { packageGitEnv } from './package-git-env.js'
import {
	createKodyIgnoreMatcher,
	listPackageCheckPaths,
} from './package-check-files.js'
import {
	extractPublishBuilder,
	resolvePublishBuilderArtifact,
} from './publish-builder-artifact.js'
import {
	publishBuilderVersion,
	type EcpPublishBuildSource,
	type PublishBuildPlan,
} from '@kody-internal/shared/execution-context-protocol/frames.ts'

const execFileAsync = promisify(execFile)

export const gitMissingMessage =
	'Publish builds need git, and this machine has none on PATH. Install git, or publish on Kody cloud with `--context cloud`.'

/** Matches the worker's `publishOffloadLimits.uploadChunkBytes`. */
const publishBuildChunkBytes = 4 * 1024 * 1024
const publishBuildUploadConcurrency = 4

type PublishBuiltTarget = {
	target: {
		kind: string
		bundleKind: 'app' | 'app-client' | 'module' | 'importable-module'
		artifactName?: string | null
		entryPoint: string
	}
	mainModule: string
	/** Tagged module bytes, exactly what Kody hashes (`workerLoaderModuleBytes`). */
	modules: Record<string, Uint8Array>
}

type PublishBuildFileManifestEntry = {
	path: string
	size: number
	sha256: string
}

export type PublishBuilder = {
	publishBuilderVersion: number
	/**
	 * `files` are the commit's raw blobs at repo-root paths. The builder
	 * turns them into the snapshot the server keeps (binary encoding,
	 * `.kodyignore`) and returns the manifest the server checks.
	 */
	buildPublishTargets(input: {
		files: Array<{ path: string; base64: string }>
		sourceRoot: string
		manifestPath: string
		plan?: PublishBuildPlan
		rootPackageId: string
		userId: string
		baseUrl: string
	}): Promise<{
		files: Array<PublishBuildFileManifestEntry>
		targets: Array<PublishBuiltTarget>
	}>
	close(): Promise<void>
}

function sha256Hex(bytes: Uint8Array) {
	return createHash('sha256').update(bytes).digest('hex')
}

function builderWorkerdConfig(input: { wasmModules: Array<string> }) {
	const wasm = input.wasmModules
		.map(
			(name) =>
				`    (name = ${JSON.stringify(name)}, wasm = embed ${JSON.stringify(name)}),`,
		)
		.join('\n')
	return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [ (name = "main", worker = .builder) ],
  sockets = [ (name = "http", address = "127.0.0.1:0", http = (), service = "main") ],
);

const builder :Workerd.Worker = (
  modules = [
    (name = "publish-builder.js", esModule = embed "publish-builder.js"),
${wasm}
  ],
  compatibilityDate = "2026-04-16",
  compatibilityFlags = ["nodejs_compat"],
);
`
}

/**
 * Run the publish builder in a local workerd. The builder can fetch npm
 * dependencies even when its own artifact is loaded offline.
 */
export async function loadPublishBuilder(
	input?: Parameters<typeof resolvePublishBuilderArtifact>[0] & {
		log?: (line: string) => void
		onOutput?: BuilderLine
	},
): Promise<PublishBuilder> {
	const { fileURLToPath } = await import('node:url')
	const artifact = input
		? await resolvePublishBuilderArtifact(input)
		: undefined
	const override =
		input === undefined ? process.env.KODY_PUBLISH_BUILDER_DIR : undefined
	if (artifact && 'fallback' in artifact) {
		const reason =
			artifact.fallback === 'offline'
				? 'offline with no cached builder'
				: 'the server does not advertise a publish builder'
		;(input?.log ?? console.error)(
			`Using the embedded v3 publish builder because ${reason}.`,
		)
	}
	const workDir = await mkdtemp(path.join(tmpdir(), 'kody-publish-builder-'))
	try {
		let wasmModules: Array<string>
		if (override) {
			const { copyFile, readdir } = await import('node:fs/promises')
			const wasmDir = path.join(override, 'publish-builder-wasm')
			wasmModules = await readdir(wasmDir).catch(() => [])
			await copyFile(
				path.join(override, 'publish-builder.js'),
				path.join(workDir, 'publish-builder.js'),
			)
			await Promise.all(
				wasmModules.map((name) =>
					copyFile(path.join(wasmDir, name), path.join(workDir, name)),
				),
			)
		} else {
			const bytes =
				artifact && 'bytes' in artifact
					? artifact.bytes
					: await readFile(
							path.join(
								path.dirname(fileURLToPath(import.meta.url)),
								'publish-builder-v3.bin',
							),
						).catch((error: NodeJS.ErrnoException) => {
							if (error.code !== 'ENOENT') throw error
							return readFile(
								new URL('../publish-builder-fallback/v3.bin', import.meta.url),
							)
						})
			wasmModules = await extractPublishBuilder(bytes, workDir)
		}
		return await startPublishBuilder({
			wasmModules,
			workDir,
			offline: input?.mode === 'offline-check',
			...(input?.onOutput ? { onOutput: input.onOutput } : {}),
		})
	} catch (error) {
		await rm(workDir, { recursive: true, force: true })
		throw error
	}
}

type BuilderTargetPayload = Omit<PublishBuiltTarget, 'modules'> & {
	modules: Record<string, string>
}

type BuilderStreamEvent =
	| {
			type: 'files'
			files: Array<PublishBuildFileManifestEntry>
	  }
	| ({ type: 'target' } & BuilderTargetPayload)
	| { type: 'done' }
	| { type: 'error'; message: string }

function decodeBuilderTarget(entry: BuilderTargetPayload): PublishBuiltTarget {
	return {
		target: entry.target,
		mainModule: entry.mainModule,
		modules: Object.fromEntries(
			Object.entries(entry.modules).map(([modulePath, base64]) => [
				modulePath,
				new Uint8Array(Buffer.from(base64, 'base64')),
			]),
		),
	}
}

function formatBuilderTransportError(error: unknown, stderr: string) {
	const parts: Array<string> = []
	if (error instanceof Error) {
		parts.push(error.message)
		const cause = error.cause
		if (
			cause instanceof Error &&
			cause.message &&
			cause.message !== error.message
		) {
			parts.push(cause.message)
		} else if (typeof cause === 'string' && cause) {
			parts.push(cause)
		}
	} else {
		parts.push(String(error))
	}
	const detail = parts.join(': ')
	const trimmedStderr = stderr.trim()
	return trimmedStderr
		? `The local publish builder stopped: ${detail}\n${trimmedStderr}`
		: `The local publish builder stopped: ${detail}`
}

/**
 * POST to the local workerd publish builder over `node:http` with no client
 * header/body timeout (unlike Node's global undici `fetch`, which aborts at
 * 300 s) and read the NDJSON stream target by target.
 */
export function postPublishBuilderRequest(input: {
	port: number
	payload: string
	getStderr: () => string
	onOutput?: BuilderLine
}): Promise<{
	files: Array<PublishBuildFileManifestEntry>
	targets: Array<PublishBuiltTarget>
}> {
	return new Promise((resolvePromise, rejectPromise) => {
		const payloadBuffer = Buffer.from(input.payload, 'utf8')
		const req = httpRequest(
			{
				hostname: '127.0.0.1',
				port: input.port,
				path: '/',
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'content-length': String(payloadBuffer.byteLength),
				},
			},
			(res) => {
				res.setTimeout(0)
				res.setEncoding('utf8')
				let buffer = ''
				let files: Array<PublishBuildFileManifestEntry> | null = null
				const targets: Array<PublishBuiltTarget> = []
				let done = false
				let settled = false
				const finishError = (err: Error) => {
					if (settled) return
					settled = true
					rejectPromise(err)
				}
				const handleLine = (line: string) => {
					const trimmed = line.trim()
					if (!trimmed) return
					const event = JSON.parse(trimmed) as BuilderStreamEvent
					if (event.type === 'files') {
						files = event.files
					} else if (event.type === 'target') {
						targets.push(decodeBuilderTarget(event))
						input.onOutput?.(
							'Built ' +
								event.target.entryPoint +
								' (' +
								event.target.bundleKind +
								').',
						)
					} else if (event.type === 'error') {
						input.onOutput?.('[error] ' + event.message)
						finishError(new Error(event.message))
					} else if (event.type === 'done') {
						done = true
					}
				}
				res.on('data', (chunk: string) => {
					if (settled) return
					buffer += chunk
					for (;;) {
						const newline = buffer.indexOf('\n')
						if (newline === -1) break
						const line = buffer.slice(0, newline)
						buffer = buffer.slice(newline + 1)
						try {
							handleLine(line)
						} catch (error) {
							finishError(
								new Error(
									formatBuilderTransportError(error, input.getStderr()),
								),
							)
							res.destroy()
							return
						}
					}
				})
				res.on('end', () => {
					if (settled) return
					try {
						if (buffer.trim()) handleLine(buffer)
					} catch (error) {
						finishError(
							new Error(formatBuilderTransportError(error, input.getStderr())),
						)
						return
					}
					if (settled) return
					if (!done || files === null) {
						finishError(
							new Error(
								formatBuilderTransportError(
									new Error('builder stream ended before completion'),
									input.getStderr(),
								),
							),
						)
						return
					}
					settled = true
					resolvePromise({ files, targets })
				})
				res.on('error', (error) => {
					finishError(
						new Error(formatBuilderTransportError(error, input.getStderr())),
					)
				})
			},
		)
		req.setTimeout(0)
		req.on('error', (error) => {
			rejectPromise(
				new Error(formatBuilderTransportError(error, input.getStderr())),
			)
		})
		req.end(payloadBuffer)
	})
}

async function startPublishBuilder(input: {
	wasmModules: Array<string>
	workDir: string
	offline: boolean
	onOutput?: BuilderLine
}): Promise<PublishBuilder> {
	const { writeFile } = await import('node:fs/promises')
	const { ensureWorkerdBinary } = await import('./workerd-binary.js')
	const { startWorkerd } = await import('./dev/workerd-process.js')
	const { wasmModules, workDir, onOutput } = input
	const configPath = path.join(workDir, 'config.capnp')
	await writeFile(configPath, builderWorkerdConfig({ wasmModules }))
	const workerdPath = await ensureWorkerdBinary({ offline: input.offline })
	let stderr = ''
	const workerd = await startWorkerd({
		workerdPath,
		configPath,
		cwd: workDir,
		env: { PATH: process.env.PATH ?? '' },
		onStdoutLine: (line) => onOutput?.(line),
		onStderrLine: (line) => {
			onOutput?.(line)
			stderr = `${stderr}${line}\n`.slice(-4000)
		},
	})
	const close = async () => {
		await workerd.kill()
		await rm(workDir, { recursive: true, force: true })
	}
	return {
		publishBuilderVersion,
		close,
		async buildPublishTargets(input) {
			return await postPublishBuilderRequest({
				port: workerd.port,
				payload: JSON.stringify(input),
				getStderr: () => stderr,
				...(onOutput ? { onOutput } : {}),
			})
		},
	}
}

export type PublishBuildTicket = {
	buildId: string
	packageId: string
	commit: string
	builderDigest?: string
	/** Entity source root and manifest path; default `/` and `package.json`. */
	sourceRoot?: string
	manifestPath?: string
	userId: string
	/** `…/v1/publish-builds/{buildId}` */
	uploadUrl: string
	ticket: string
}

export type LocalPublishBuildResult = {
	buildId: string
	commit: string
	targets: number
	uploadedChunks: number
	reusedChunks: number
	buildMs: number
}

async function git(
	cwd: string,
	args: Array<string>,
	{
		env,
		maxBuffer = 256 * 1024 * 1024,
	}: { env?: Record<string, string>; maxBuffer?: number } = {},
) {
	try {
		const { stdout } = await execFileAsync('git', args, {
			cwd,
			env: packageGitEnv(env),
			maxBuffer,
			encoding: 'buffer',
		})
		return stdout as Buffer
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new Error(gitMissingMessage, { cause: error })
		}
		throw error
	}
}

/**
 * Refuses tracked or untracked working-tree changes in `dir`: the publish
 * pushes and builds committed bytes only, so uncommitted edits would silently
 * be left out.
 */
async function assertCleanWorkingTree(dir: string) {
	const status = (await git(dir, ['status', '--porcelain'])).toString('utf8')
	if (status.trim()) {
		throw new Error(
			'Local publish builds need a clean working tree. Commit or stash your changes and try again.',
		)
	}
}

async function gitText(dir: string, args: Array<string>) {
	return (await git(dir, args)).toString('utf8').trim()
}

/**
 * `--build local`: push HEAD to its upstream branch on the package's Kody
 * repo (no new commit) before the CLI builds the confirmed commit. Git talks to a
 * write remote Kody mints for this publish with the CLI's own login, never
 * the checkout's remote URL or a stored git credential, which may have
 * expired since the clone.
 */
export async function pushHeadForPublish(
	dir: string,
	mintRemote: () => Promise<PublishPushRemote>,
	log: (line: string) => void = () => {},
) {
	await assertCleanWorkingTree(dir)
	const head = await gitText(dir, ['rev-parse', 'HEAD'])
	const branch = await gitText(dir, [
		'symbolic-ref',
		'--quiet',
		'--short',
		'HEAD',
	]).catch(() => '')
	const mergeRef = branch
		? await gitText(dir, ['config', `branch.${branch}.merge`]).catch(() => '')
		: ''
	if (!mergeRef) {
		throw new Error(
			"Local publish builds push HEAD to its upstream branch on the package's Kody remote, and this checkout has none. Check out the branch and set its upstream (git push -u <kody remote> HEAD), then try again.",
		)
	}
	const minted = await mintRemote()
	const env = gitExtraHeaderEnv(minted.git_extra_header)
	const noStoredCredential = ['-c', 'credential.helper=']
	const remoteHead = (
		await git(
			dir,
			[...noStoredCredential, 'ls-remote', minted.remote, mergeRef],
			{ env },
		)
	)
		.toString('utf8')
		.split(/\s/)[0]
	if (remoteHead === head) return { head, pushed: false }
	log(`Pushing ${head.slice(0, 12)} to ${mergeRef}…`)
	await git(
		dir,
		[
			...noStoredCredential,
			'push',
			'--quiet',
			minted.remote,
			`HEAD:${mergeRef}`,
		],
		{ env },
	)
	return { head, pushed: true }
}

/** The parts of `packageGetGitRemote` a publish push uses. */
export type PublishPushRemote = { remote: string; git_extra_header: string }

function gitExtraHeaderEnv(header: string) {
	return {
		GIT_TERMINAL_PROMPT: '0',
		GIT_CONFIG_COUNT: '1',
		GIT_CONFIG_KEY_0: 'http.extraHeader',
		GIT_CONFIG_VALUE_0: header,
	}
}

async function assertCleanCheckoutAt(dir: string, commit: string) {
	await assertCleanWorkingTree(dir)
	const head = (await git(dir, ['rev-parse', 'HEAD'])).toString('utf8').trim()
	if (head !== commit) {
		throw new Error(
			`Local HEAD ${head.slice(0, 12)} is not the pushed commit ${commit.slice(0, 12)}. Push HEAD (git push) or check out ${commit.slice(0, 12)}, then try again.`,
		)
	}
}

class InvalidPinnedSymlink extends Error {}

/** Filter the pinned tree before materializing blobs. A context running the
 * asset script still needs all build inputs, including ignored originals. */
async function readCommitTree(
	dir: string,
	commit: string,
	options: {
		sourceRoot: string
		includeBuildInputs: boolean
		prebuiltDirectory?: string
	},
) {
	// ls-tree -l silently downloads missing blobs in a partial clone, even
	// the ones excluded by .kodyignore. Only ask for names, modes and OIDs.
	const listing = (await git(dir, ['ls-tree', '-rtz', commit]))
		.toString('utf8')
		.split('\0')
		.filter(Boolean)
	type Entry = { path: string; type: string; object: string }
	const entries = new Map<string, Entry>()
	for (const line of listing) {
		const tab = line.indexOf('\t')
		const [mode, type, object] = line.slice(0, tab).split(' ')
		const file = line.slice(tab + 1)
		if (
			options.prebuiltDirectory &&
			file.startsWith(options.prebuiltDirectory + '/')
		)
			throw new Error(
				'Expected an untracked assets directory matching the committed manifest.',
			)
		if (!object || !type) throw new Error('Invalid Git tree listing.')
		entries.set(file, {
			path: file,
			type:
				mode === '120000' ? 'symlink' : type === 'commit' ? 'gitlink' : type,
			object,
		})
	}
	async function read(entry: Entry) {
		const [resolved] = await resolvePinnedGitFiles([entry], {
			lookup: async () => entries,
			async readTarget(link) {
				try {
					const bytes = await git(dir, ['cat-file', 'blob', link.object], {
						maxBuffer: 4096,
					})
					return new Blob([Uint8Array.from(bytes)])
				} catch (error) {
					if (
						(error as NodeJS.ErrnoException).code ===
						'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
					)
						throw new InvalidPinnedSymlink(
							`Tracked symlink "${link.path}" has an excessively long target.`,
							{ cause: error },
						)
					throw error
				}
			},
			invalid: (message) => new InvalidPinnedSymlink(message),
		})
		return git(dir, ['cat-file', 'blob', resolved!.object])
	}
	const root = options.sourceRoot.replace(/^(?:\.\/|\/)+|\/+$/g, '')
	const prefix = root && root !== '.' ? root + '/' : ''
	const ignorePath = prefix + '.kodyignore'
	const ignoreEntry = entries.get(ignorePath)
	const ignore =
		ignoreEntry &&
		(ignoreEntry.type === 'blob' || ignoreEntry.type === 'symlink')
			? await read(ignoreEntry)
			: null
	const ignored = createKodyIgnoreMatcher(ignore?.toString('utf8'))
	const files: Array<{ path: string; bytes: Buffer }> = []
	const buildInputs: Array<{
		path: string
		readBytes: () => Promise<Buffer | null>
	}> = []
	for (const [file, entry] of entries) {
		if (entry.type !== 'blob' && entry.type !== 'symlink') continue
		if (file.startsWith(prefix) && ignored?.(file.slice(prefix.length))) {
			// The asset sandbox needs ignored originals, but the source builder
			// never needs their bytes or a second, base64-encoded copy.
			if (options.includeBuildInputs)
				buildInputs.push({
					path: file,
					async readBytes() {
						// Copy valid file targets as bytes, never as host symlinks.
						// Keep dangling or unsupported ignored links out of the sandbox.
						try {
							return await read(entry)
						} catch (error) {
							if (error instanceof InvalidPinnedSymlink) return null
							throw error
						}
					},
				})
			continue
		}
		files.push({
			path: file,
			bytes: file === ignorePath && ignore ? ignore : await read(entry),
		})
	}
	return { files, buildInputs }
}

function splitChunks(bytes: Uint8Array) {
	const chunks: Array<Uint8Array> = []
	for (
		let offset = 0;
		offset < bytes.byteLength;
		offset += publishBuildChunkBytes
	) {
		chunks.push(bytes.subarray(offset, offset + publishBuildChunkBytes))
	}
	if (chunks.length === 0) chunks.push(new Uint8Array())
	return chunks
}

/** The upload API lives on the Open API host the CLI already talks to. */
export function publishBuildUploadUrl(apiUrl: string, path: string) {
	return new URL(path, apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`).toString()
}

export async function ticketFetch(
	fetchFn: typeof fetch,
	ticket: Pick<PublishBuildTicket, 'ticket' | 'uploadUrl'>,
	suffix: string,
	init: RequestInit = {},
	sleep: (ms: number, signal?: AbortSignal) => Promise<void> = (ms, signal) =>
		delay(ms, undefined, { signal }),
) {
	const signal = init.signal ?? undefined
	const method = (init.method ?? 'GET').toUpperCase()
	const replaySafe =
		(method === 'GET' && suffix === '') ||
		(method === 'PUT' &&
			suffix.startsWith('/blobs/') &&
			!(init.body instanceof ReadableStream)) ||
		(method === 'POST' && suffix === '/seal' && typeof init.body === 'string')
	for (let attempt = 0; ; attempt++) {
		signal?.throwIfAborted()
		const response = await fetchFn(`${ticket.uploadUrl}${suffix}`, {
			...init,
			redirect: 'error',
			headers: {
				...(init.headers as Record<string, string> | undefined),
				authorization: `Bearer ${ticket.ticket}`,
				...cliApiHeaders(),
			},
		})
		const body = (await response.json().catch(() => null)) as Record<
			string,
			unknown
		> | null
		if (response.ok || (suffix === '/seal' && response.status === 409)) {
			return { status: response.status, body: body ?? {} }
		}
		const error = body?.error as
			| { message?: string; details?: { reason?: string; request_id?: string } }
			| undefined
		if (
			replaySafe &&
			response.status === 503 &&
			error?.details?.reason !== 'origin_resource_limit' &&
			attempt < 2
		) {
			const waitMs =
				parseRetryAfterMs(response.headers.get('retry-after')) ??
				1_000 * 2 ** attempt
			signal?.throwIfAborted()
			try {
				await sleep(Math.min(waitMs, 5_000), signal)
			} catch (error) {
				signal?.throwIfAborted()
				throw error
			}
			continue
		}
		const message =
			error?.message ??
			(typeof body?.message === 'string' ? body.message : null) ??
			`HTTP ${response.status}`
		const requestId =
			response.headers.get('x-kody-request-id') ??
			response.headers.get('x-request-id') ??
			(typeof body?.request_id === 'string' ? body.request_id : undefined) ??
			error?.details?.request_id
		throw Object.assign(
			new Error(
				`Publish build upload failed: ${message}${requestId ? ` (request id ${requestId})` : ''}`,
			),
			{ rateLimit: readRateLimit(response, body) },
		)
	}
}

async function uploadPublishBuildChunks(
	fetchFn: typeof fetch,
	ticket: PublishBuildTicket,
	pending: Map<string, Uint8Array>,
	signal?: AbortSignal,
	onOutput?: BuilderLine,
) {
	const chunks = pending.entries()
	let lastUpdate = Date.now()
	let done = 0
	let failed = false
	const upload = async () => {
		while (!failed) {
			const next = chunks.next()
			if (next.done) return
			const [sha, chunk] = next.value
			try {
				await ticketFetch(fetchFn, ticket, `/blobs/${sha}`, {
					method: 'PUT',
					headers: { 'content-type': 'application/octet-stream' },
					body: chunk,
					...(signal ? { signal } : {}),
				})
				done++
				if (done === pending.size || Date.now() - lastUpdate >= 500) {
					lastUpdate = Date.now()
					const progress = { done, total: pending.size }
					onOutput?.(uploadedMessage(progress), progress)
				}
			} catch (error) {
				failed = true
				throw error
			}
		}
	}
	const results = await Promise.allSettled(
		Array.from(
			{ length: Math.min(pending.size, publishBuildUploadConcurrency) },
			upload,
		),
	)
	const failure = results.find((result) => result.status === 'rejected')
	if (failure) throw failure.reason
}

/**
 * Publish offload: build `ticket.commit` here with the worker's bundler,
 * upload content-addressed 4 MiB chunks (skipping ones already uploaded, so
 * a rerun resumes), then seal the build. Kody verifies and writes the
 * registry when the publish runs with this build id.
 */
export async function runLocalPublishBuild(input: {
	signal?: AbortSignal
	dir: string
	ticket: PublishBuildTicket
	apiUrl: string
	fetchFn?: typeof fetch
	/** Skip the clean-tree check (context builds use a fresh clone). */
	freshClone?: boolean
	prebuiltDirectory?: string
	buildRequest?: BuildRequestV1
	plan?: PublishBuildPlan
	loadBuilder?: () => Promise<PublishBuilder>
	log?: (line: string) => void
	onOutput?: BuilderLine
	flushOutput?: () => Promise<void>
}): Promise<LocalPublishBuildResult> {
	const fetchFn = input.fetchFn ?? fetch
	const log = input.log ?? (() => {})
	if (input.prebuiltDirectory) {
		if (
			(await gitText(input.dir, ['rev-parse', 'HEAD'])) !== input.ticket.commit
		)
			throw new Error('Check out the requested build commit before uploading.')
	} else if (!input.freshClone) {
		await assertCleanCheckoutAt(input.dir, input.ticket.commit)
	}
	const started = Date.now()
	const { files: tree, buildInputs } = await readCommitTree(
		input.dir,
		input.ticket.commit,
		{
			sourceRoot: input.ticket.sourceRoot ?? '/',
			includeBuildInputs: Boolean(
				input.freshClone &&
				input.plan?.assetDirectory &&
				!input.prebuiltDirectory,
			),
			prebuiltDirectory: input.prebuiltDirectory,
		},
	)
	if (
		input.prebuiltDirectory &&
		assetBuildDirectory(
			tree.find((file) => file.path === 'package.json')?.bytes.toString() ??
				'{}',
		) !== input.prebuiltDirectory
	)
		throw new Error(
			'Expected an untracked assets directory matching the committed manifest.',
		)
	input.signal?.throwIfAborted()
	log(`Building ${tree.length} files at ${input.ticket.commit.slice(0, 12)}…`)
	const builder = await (input.loadBuilder?.() ??
		loadPublishBuilder({
			mode: 'publish',
			apiUrl: input.apiUrl,
			...(input.ticket.builderDigest === undefined
				? {}
				: { digest: input.ticket.builderDigest }),
			...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
			...(input.log ? { log: input.log } : {}),
			...(input.onOutput ? { onOutput: input.onOutput } : {}),
		}))
	const { files, targets: built } = await builder
		.buildPublishTargets({
			files: tree.map((file) => ({
				path: file.path,
				base64: file.bytes.toString('base64'),
			})),
			sourceRoot: input.ticket.sourceRoot ?? '/',
			manifestPath: input.ticket.manifestPath ?? 'package.json',
			...(input.plan ? { plan: input.plan } : {}),
			rootPackageId: input.ticket.packageId,
			userId: input.ticket.userId,
			baseUrl: input.apiUrl,
		})
		.finally(() => builder.close())
	if (
		input.buildRequest &&
		createHash('sha256')
			.update(targetManifest(built.map((entry) => entry.target)))
			.digest('hex') !== input.buildRequest.targetsSha256
	)
		throw new Error(
			'The built targets do not match the requested package. Publish again from the requested commit.',
		)
	const directory =
		input.prebuiltDirectory ??
		(input.freshClone ? input.plan?.assetDirectory : null)
	if (directory) {
		const manifest = tree
			.find((file) => file.path === 'package.json')!
			.bytes.toString()
		const { uploadGeneratedAssets } = await import('./publish-assets.js')
		const upload = async (root: string) => {
			await uploadGeneratedAssets(
				root,
				directory,
				manifest,
				input.ticket,
				fetchFn,
				input.signal,
				input.onOutput,
			)
		}
		if (input.prebuiltDirectory) await upload(input.dir)
		else
			await (
				await import('./execution-context/build-assets.js')
			).buildContextAssets({
				...(input.onOutput ? { onOutput: input.onOutput } : {}),
				...(input.signal ? { signal: input.signal } : {}),
				tree: [...tree, ...buildInputs],
				manifestSha256: input.plan!.manifestSha256,
				directory,
				packageId: input.ticket.packageId,
				upload,
			})
	}
	const buildMs = Date.now() - started
	input.signal?.throwIfAborted()
	const requestInit = input.signal ? { signal: input.signal } : {}
	const status = await ticketFetch(fetchFn, input.ticket, '', requestInit)
	const uploaded = new Set(
		Array.isArray(status.body.uploaded_chunks)
			? (status.body.uploaded_chunks as Array<string>)
			: [],
	)
	const pending = new Map<string, Uint8Array>()
	let reusedChunks = 0
	function stageBlob(bytes: Uint8Array) {
		const chunks = []
		for (const chunk of splitChunks(bytes)) {
			const sha = sha256Hex(chunk)
			chunks.push(sha)
			if (uploaded.has(sha) || pending.has(sha)) {
				reusedChunks += 1
				continue
			}
			pending.set(sha, chunk)
		}
		return {
			sha256: sha256Hex(bytes),
			size: bytes.byteLength,
			chunks,
		}
	}
	const targets = []
	for (const entry of built) {
		const modules: Record<
			string,
			{ sha256: string; size: number; chunks: Array<string> }
		> = {}
		for (const [modulePath, bytes] of Object.entries(entry.modules)) {
			modules[modulePath] = stageBlob(bytes)
		}
		targets.push({
			kind: entry.target.kind,
			bundleKind: entry.target.bundleKind,
			artifactName: entry.target.artifactName ?? null,
			entryPoint: entry.target.entryPoint,
			mainModule: entry.mainModule,
			modules,
		})
	}
	input.signal?.throwIfAborted()
	input.onOutput?.(
		pending.size
			? 'Uploading ' +
					pending.size +
					(pending.size === 1 ? ' chunk.' : ' chunks.') +
					(reusedChunks ? ' Reusing ' + reusedChunks + '.' : '')
			: 'Reusing all uploaded chunks.',
		{ done: 0, total: pending.size },
	)
	await uploadPublishBuildChunks(
		fetchFn,
		input.ticket,
		pending,
		input.signal,
		input.onOutput,
	)
	input.signal?.throwIfAborted()
	await input.flushOutput?.()
	const sealed = await ticketFetch(fetchFn, input.ticket, '/seal', {
		...requestInit,
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			builderVersion: builder.publishBuilderVersion,
			commit: input.ticket.commit,
			files,
			targets,
			buildMs,
		}),
	})
	if (sealed.status === 409) {
		if (Array.isArray(sealed.body.missing_chunks)) {
			throw new Error(
				'Kody is missing some uploaded chunks (they may have expired). Run the build again; it resumes from what is already uploaded.',
			)
		}
		const error = sealed.body.error as { message?: string } | undefined
		throw new Error(
			`Publish build seal failed: ${error?.message ?? 'HTTP 409'}`,
		)
	}
	return {
		buildId: input.ticket.buildId,
		commit: input.ticket.commit,
		targets: targets.length,
		uploadedChunks: pending.size,
		reusedChunks,
		buildMs,
	}
}

/**
 * Git reads `GIT_CONFIG_*` from its environment, which other local users
 * cannot read (unlike argv), so the clone token never reaches a command
 * line or the fetched remote URL.
 */
export function contextCloneGitEnv(token: string) {
	const password = token.split('?expires=')[0] ?? ''
	return gitExtraHeaderEnv(
		`Authorization: Basic ${Buffer.from(`x:${password}`).toString('base64')}`,
	)
}

/**
 * Context builds: clone one commit with the read-only, single-repo token
 * from the run request (never the operator's CLI login), build, upload.
 */
export async function runContextPublishBuild(input: {
	signal?: AbortSignal
	onOutput?: BuilderLine
	source: EcpPublishBuildSource
	userId: string
	apiUrl: string
	fetchFn?: typeof fetch
	loadBuilder?: () => Promise<PublishBuilder>
}) {
	if (input.source.buildRequest)
		checkBuildRequest(input.source.buildRequest, {
			...input.source,
			assetDirectory: input.source.plan?.assetDirectory ?? null,
		})
	if (
		input.source.builderVersion !== publishBuilderVersion ||
		!input.source.plan
	) {
		throw new Error(
			'Kody did not supply a supported server publish build plan. Update the Kody CLI on this context to the server-supported version.',
		)
	}
	const dir = await mkdtemp(path.join(tmpdir(), 'kody-publish-build-'))
	try {
		input.onOutput?.(
			'Fetching commit ' + input.source.commit.slice(0, 12) + '.',
		)
		await git(dir, ['init', '--quiet'])
		await git(
			dir,
			[
				'-c',
				'credential.helper=',
				// This direct Artifacts fetch bypasses Kody's HTTP proxy. V2
				// avoids the extra pack in Artifacts' v0/v1 shallow discovery.
				'-c',
				'protocol.version=2',
				'fetch',
				'--quiet',
				'--depth=1',
				input.source.clone.remote,
				input.source.commit,
			],
			{ env: contextCloneGitEnv(input.source.clone.token) },
		)
		return await runLocalPublishBuild({
			dir,
			freshClone: true,
			...(input.onOutput
				? { log: input.onOutput, onOutput: input.onOutput }
				: {}),
			...(input.signal ? { signal: input.signal } : {}),
			plan: input.source.plan,
			...(input.source.buildRequest
				? { buildRequest: input.source.buildRequest }
				: {}),
			apiUrl: input.apiUrl,
			...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
			...(input.loadBuilder ? { loadBuilder: input.loadBuilder } : {}),
			ticket: {
				buildId: input.source.buildId,
				packageId: input.source.packageId,
				commit: input.source.commit,
				...(input.source.builderDigest === undefined
					? {}
					: { builderDigest: input.source.builderDigest }),
				...(input.source.sourceRoot
					? { sourceRoot: input.source.sourceRoot }
					: {}),
				...(input.source.manifestPath
					? { manifestPath: input.source.manifestPath }
					: {}),
				userId: input.userId,
				uploadUrl: publishBuildUploadUrl(
					input.apiUrl,
					input.source.upload.path,
				),
				ticket: input.source.upload.ticket,
			},
		})
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
}

/**
 * `kody dev check --build local`: run the same publish builder over the
 * working tree (tracked + untracked, not ignored) without uploading, so a
 * build problem shows up before publish.
 */
export async function buildWorkingTreeLocally(input: {
	dir: string
	packageId: string
	apiUrl: string
	offline?: boolean
	loadBuilder?: () => Promise<PublishBuilder>
}) {
	const paths = await listPackageCheckPaths(input.dir)
	const files: Array<{ path: string; base64: string }> = []
	for (const file of paths) {
		try {
			const bytes = await readFile(path.join(input.dir, file))
			files.push({ path: file, base64: bytes.toString('base64') })
		} catch {
			// Deleted but still in the index.
		}
	}
	const started = Date.now()
	const builder = await (input.loadBuilder?.() ??
		loadPublishBuilder({
			mode: input.offline ? 'offline-check' : 'check',
			apiUrl: input.apiUrl,
		}))
	const built = await builder
		.buildPublishTargets({
			files,
			sourceRoot: '/',
			manifestPath: 'package.json',
			rootPackageId: input.packageId,
			userId: '',
			baseUrl: input.apiUrl,
		})
		.finally(() => builder.close())
	return { targets: built.targets.length, buildMs: Date.now() - started }
}
