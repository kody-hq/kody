import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import type { TreeEntry } from 'isomorphic-git'
import { createKodyIgnoreMatcher } from './kodyignore.ts'
import { normalizeRepoWorkspacePath } from './manifest.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	hasArtifactsAccess,
	isSnapshotOnlyArtifactsRemote,
	listArtifactServerRefs,
	resolveArtifactSourceRepo,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import { confirmRemoteRefAtCommit } from './confirm-remote-ref.ts'
import { writeArtifactSourceSnapshot } from './artifact-source-snapshot.ts'
import {
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { getEntitySourceById } from './entity-sources.ts'
import { buildHistoryRepairMerge } from './history-repair-grafts.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const packageCodemodCommitAuthor = {
	name: 'Kody Package Codemod',
	email: 'package-codemod@local.invalid',
}

const stagedTransferRefPrefix = 'refs/kody/staged/'
const absentGitRef = '0'.repeat(40)
const sourceCheckoutBranch = 'codemod-source-checkout'

export async function stagePackagePreviewCommit(input: {
	env: Env
	repoId: string
	sourceRoot: string
	sourceCommit: string
	baseCommit: string
	branch: string
	files: Record<string, string>
	exactSourceBytes?: Record<string, string>
}) {
	const access = await ensureWriteAccess(input)
	if (access.defaultBranch !== 'main') {
		throw new Error('Preview promotion requires main to be the default branch.')
	}
	const prefix = normalizeRepoWorkspacePath(input.sourceRoot).replace(
		/\/+$/,
		'',
	)
	const root = !prefix || prefix === '.' ? [] : prefix.split('/')
	const ignored = createKodyIgnoreMatcher(input.files['.kodyignore'])
	const {
		git,
		http,
		workspace,
		onAuth: auth,
	} = await materializePublishedCommitWorkspace({
		...access,
		publishedCommit: input.baseCommit,
		checkout: false,
	})
	const { fs, dir } = workspace
	const ref = `refs/heads/${input.branch}`
	let commit = input.baseCommit
	if (input.sourceCommit !== input.baseCommit) {
		const refs = await listArtifactServerRefs(access)
		const reviewed = refs.find(
			(entry) =>
				entry.ref.startsWith('refs/heads/') && entry.oid === input.sourceCommit,
		)
		if (!reviewed) return null
		await withDeadline(
			{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.fetch({
					fs,
					http,
					dir,
					remote: 'origin',
					ref: reviewed.ref,
					onAuth: auth,
				}),
		)
		if (
			!(await git.isDescendent({
				fs,
				dir,
				oid: input.sourceCommit,
				ancestor: input.baseCommit,
			}))
		)
			return null
		commit = input.sourceCommit
	}
	const parent = await git.readCommit({ fs, dir, oid: commit })
	const tree = await overlayPreviewSource({
		git,
		fs,
		dir,
		root,
		baseTree: parent.commit.tree,
		files: input.files,
		exactSourceBytes: input.exactSourceBytes,
		ignored,
	})
	if (tree !== parent.commit.tree) {
		const author = {
			name: 'Kody Preview Promotion',
			email: 'preview-promotion@local.invalid',
			timestamp: parent.commit.committer.timestamp,
			timezoneOffset: 0,
		}
		commit = await git.writeCommit({
			fs,
			dir,
			commit: {
				message: 'Promote hosted package preview\n',
				parent: [commit],
				tree,
				author,
				committer: author,
			},
		})
	}
	await git.writeRef({ fs, dir, ref, value: commit })
	await withDeadline(
		{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.push({
				fs,
				http,
				dir,
				remote: 'origin',
				ref,
				remoteRef: ref,
				onAuth: auth,
				onPrePush: ({ remoteRef }) =>
					remoteRef.oid === absentGitRef || remoteRef.oid === commit,
			}),
	)
	await confirmRemoteRefAtCommit({ ...access, ref, commit })
	return commit
}

type PreviewTree = Map<string, PreviewTree | Uint8Array>

async function overlayPreviewSource(input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	root: Array<string>
	baseTree: string
	files: Record<string, string>
	exactSourceBytes?: Record<string, string>
	ignored: ReturnType<typeof createKodyIgnoreMatcher>
}) {
	const { git, fs, dir, ignored } = input
	const snapshot: PreviewTree = new Map()
	const encoder = new TextEncoder()
	for (const [path, content] of Object.entries(input.files)) {
		if (ignored?.(path)) continue
		const parts = path.split('/')
		let tree = snapshot
		for (const [index, name] of parts.entries()) {
			const existing = tree.get(name)
			if (
				!name ||
				name === '.' ||
				name === '..' ||
				name === '.git' ||
				existing instanceof Uint8Array
			)
				throw new Error('Invalid preview source tree.')
			if (index === parts.length - 1) {
				if (existing) throw new Error('Invalid preview source tree.')
				const binary =
					input.exactSourceBytes && Object.hasOwn(input.exactSourceBytes, path)
						? input.exactSourceBytes[path]
						: undefined
				tree.set(
					name,
					binary === undefined
						? encoder.encode(content)
						: base64ToBytes(binary),
				)
			} else {
				const children = existing ?? new Map()
				tree.set(name, children)
				tree = children
			}
		}
	}
	const read = async (oid: string | undefined) =>
		oid ? (await git.readTree({ fs, dir, oid })).tree : []
	const write = async (
		base: Array<TreeEntry>,
		oid: string | undefined,
		entries: Array<TreeEntry>,
	) => {
		const previous = new Map(base.map((entry) => [entry.path, entry]))
		if (
			oid &&
			previous.size === entries.length &&
			entries.every((entry) => {
				const old = previous.get(entry.path)
				return old?.oid === entry.oid && old.mode === entry.mode
			})
		)
			return oid
		return git.writeTree({ fs, dir, tree: entries })
	}
	const merge = async (
		oid: string | undefined,
		next: PreviewTree | undefined,
		prefix: string,
	): Promise<{ entries: Array<TreeEntry>; base: Array<TreeEntry> }> => {
		const base = await read(oid)
		const previous = new Map(base.map((entry) => [entry.path, entry]))
		const result: Array<TreeEntry> = []
		for (const [name, value] of next ?? []) {
			const old = previous.get(name)
			previous.delete(name)
			if (value instanceof Uint8Array) {
				const { oid: blobOid } = await git.hashBlob({ object: value })
				if (old?.type === 'blob' && old.oid === blobOid) {
					result.push(old)
				} else {
					await git.writeBlob({ fs, dir, blob: value })
					result.push({
						path: name,
						oid: blobOid,
						type: 'blob',
						mode: old?.mode === '100755' ? old.mode : '100644',
					})
				}
			} else {
				const oldOid = old?.type === 'tree' ? old.oid : undefined
				const { base, entries } = await merge(
					oldOid,
					value,
					`${prefix}${name}/`,
				)
				result.push({
					path: name,
					type: 'tree',
					mode: '040000',
					oid: await write(base, oldOid, entries),
				})
			}
		}
		for (const old of previous.values()) {
			const path = prefix + old.path
			if (ignored?.(old.type === 'tree' ? path + '/' : path)) {
				result.push(old)
			} else if (ignored && old.type === 'tree') {
				const { base, entries } = await merge(old.oid, undefined, path + '/')
				if (entries.length)
					result.push({ ...old, oid: await write(base, old.oid, entries) })
			}
		}
		return { entries: result, base }
	}
	const replace = async (
		oid: string | undefined,
		depth: number,
	): Promise<string> => {
		const name = input.root[depth]
		if (name === undefined) {
			const { base, entries } = await merge(oid, snapshot, '')
			return write(base, oid, entries)
		}
		const base = await read(oid)
		const old = base.find((entry) => entry.path === name)
		const child = await replace(
			old?.type === 'tree' ? old.oid : undefined,
			depth + 1,
		)
		return write(base, oid, [
			...base.filter((entry) => entry.path !== name),
			{ path: name, oid: child, mode: '040000', type: 'tree' },
		])
	}
	return replace(input.baseTree, 0)
}

function canSyncPublishedSource(env: Env) {
	const runtimeEnv = env as Env & {
		APP_DB?: D1Database | undefined
		BUNDLE_ARTIFACTS_KV?: KVNamespace | undefined
	}
	return (
		hasArtifactsAccess(env) &&
		typeof runtimeEnv.APP_DB?.prepare === 'function' &&
		runtimeEnv.BUNDLE_ARTIFACTS_KV != null
	)
}

async function ensureWriteAccess(input: {
	env: Env
	repoId: string
}): Promise<{ remote: string; token: string; defaultBranch: string }> {
	const repo = await withDeadline(
		{ label: 'artifacts.source_repo', timeoutMs: outboundTimeoutMs.artifacts },
		() => resolveArtifactSourceRepo(input.env, input.repoId),
	)
	return await artifactWriteAccess(repo)
}

async function artifactWriteAccess(
	repo: Awaited<ReturnType<typeof resolveArtifactSourceRepo>>,
) {
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.info(),
	)
	if (!info?.remote) {
		throw new Error('Artifact repo remote URL is unavailable.')
	}
	const token = await withDeadline(
		{ label: 'artifacts.create_token', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.createToken('write', 3600),
	)
	if (typeof token.plaintext !== 'string' || token.plaintext.length === 0) {
		throw new Error('Artifacts createToken result is missing plaintext.')
	}
	return {
		remote: info.remote,
		token: token.plaintext,
		defaultBranch: info.defaultBranch || 'main',
	}
}

async function materializePublishedCommitWorkspace(input: {
	remote: string
	token: string
	publishedCommit: string
	checkout?: false
}) {
	const auth = buildArtifactsGitAuth({ token: input.token })
	const authenticatedRemote = buildAuthenticatedArtifactsRemote({
		remote: input.remote,
		token: input.token,
	})
	const { git, http } = await loadIsomorphicGit()
	const onAuth = () => auth

	const workspace = await runArtifactsGitWithRetry(async () => {
		const next = createEphemeralGitWorkspace()
		await git.init({
			fs: next.fs,
			dir: next.dir,
		})
		await git.addRemote({
			fs: next.fs,
			dir: next.dir,
			remote: 'origin',
			url: authenticatedRemote,
		})
		try {
			await withDeadline(
				{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
				() =>
					git.fetch({
						fs: next.fs,
						http,
						dir: next.dir,
						remote: 'origin',
						ref: input.publishedCommit,
						depth: 1,
						singleBranch: true,
						tags: false,
						onAuth,
					}),
			)
		} catch (error) {
			throw wrapArtifactsGitHttpError({
				operation: 'git fetch',
				remote: input.remote,
				error,
			})
		}
		if (input.checkout === false) return next
		try {
			// Point a local branch at the OID before checkout. Some Artifacts
			// fetches leave the commit reachable as an object without a named
			// ref; checkout-by-OID alone then fails looking up `.git/refs`.
			await git.branch({
				fs: next.fs,
				dir: next.dir,
				ref: sourceCheckoutBranch,
				object: input.publishedCommit,
				force: true,
			})
			await git.checkout({
				fs: next.fs,
				dir: next.dir,
				ref: sourceCheckoutBranch,
				force: true,
			})
		} catch (error) {
			throw new Error(
				`Published commit checkout failed for "${input.publishedCommit}": ${getErrorMessage(error)}`,
				{ cause: error },
			)
		}
		return next
	})

	return { git, http, workspace, onAuth, authenticatedRemote }
}

export async function syncWorkspaceFiles(input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	filesystem: ReturnType<typeof createEphemeralGitWorkspace>['filesystem']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	files: Record<string, string>
}) {
	const existing = await input.git.listFiles({
		fs: input.fs,
		dir: input.dir,
	})
	const nextPaths = new Set(Object.keys(input.files))
	for (const relative of existing) {
		if (relative.split('/').includes('.git')) continue
		if (nextPaths.has(relative)) continue
		const absolute = `${input.dir}/${relative}`.replace(/\/+/g, '/')
		await input.filesystem.rm(absolute)
		await input.git.remove({
			fs: input.fs,
			dir: input.dir,
			filepath: relative,
		})
	}
	for (const [relative, content] of Object.entries(input.files)) {
		const absolute = `${input.dir}/${relative}`.replace(/\/+/g, '/')
		const parent = absolute.slice(0, absolute.lastIndexOf('/'))
		if (parent && parent !== input.dir) {
			await input.filesystem.mkdir(parent, { recursive: true })
		}
		await input.filesystem.writeFileBytes(
			absolute,
			snapshotStringToBytes(content, relative),
		)
	}
	await input.git.add({
		fs: input.fs,
		dir: input.dir,
		filepath: '.',
	})
}

export async function writePackageCodemodBranch(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	files: Record<string, string>
	editPaths: ReadonlyArray<string>
	expectedPublishedCommit: string
	branch: string
	commitMessage: string
}): Promise<string> {
	if (!canSyncPublishedSource(input.env)) {
		throw new Error('Package codemod branches require an Artifacts Git remote.')
	}
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.entity_kind !== 'package') {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- internal maintenance path with no caller to blame
		throw new Error('Package source was not found for codemod branch writing.')
	}
	if (source.user_id !== input.userId) {
		throw new Error(
			'Package source ownership mismatch for codemod branch writing.',
		)
	}
	if (source.published_commit !== input.expectedPublishedCommit) {
		throw new Error(
			`Published commit moved for source "${source.id}" (expected ${input.expectedPublishedCommit}, found ${source.published_commit ?? 'null'}).`,
		)
	}
	if (
		!input.branch.startsWith('kody/codemod-') &&
		!input.branch.startsWith('kody/revert-')
	) {
		throw new Error(
			'Package codemod branches must use a Kody migration prefix.',
		)
	}
	const access = await ensureWriteAccess({
		env: input.env,
		repoId: source.repo_id,
	})
	if (isSnapshotOnlyArtifactsRemote(input.env, access.remote)) {
		throw new Error('Package codemod branches require an Artifacts Git remote.')
	}
	const { git, http, workspace, onAuth } =
		await materializePublishedCommitWorkspace({
			remote: access.remote,
			token: access.token,
			publishedCommit: input.expectedPublishedCommit,
		})
	await applyPublishedSourceEdits({ ...input, git, workspace })
	const commit = await commitPublishedOnlyTree({
		git,
		fs: workspace.fs,
		dir: workspace.dir,
		message: input.commitMessage,
		parentCommit: input.expectedPublishedCommit,
	})
	await git.branch({
		fs: workspace.fs,
		dir: workspace.dir,
		ref: input.branch,
		object: commit,
		force: true,
	})
	await git.push({
		fs: workspace.fs,
		http,
		dir: workspace.dir,
		remote: 'origin',
		ref: input.branch,
		remoteRef: `refs/heads/${input.branch}`,
		force: true,
		onAuth,
	})
	return commit
}

async function applyPublishedSourceEdits(input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	workspace: ReturnType<typeof createEphemeralGitWorkspace>
	files: Record<string, string>
	editPaths: ReadonlyArray<string>
}) {
	const { git, workspace } = input
	const existing = await git.listFiles({
		fs: workspace.fs,
		dir: workspace.dir,
	})
	for (const path of input.editPaths) {
		if (path.split('/').includes('.git')) continue
		const absolute = `${workspace.dir}/${path}`.replace(/\/+/g, '/')
		const content = input.files[path]
		if (content === undefined) {
			if (existing.includes(path)) {
				await workspace.filesystem.rm(absolute)
				await git.remove({
					fs: workspace.fs,
					dir: workspace.dir,
					filepath: path,
				})
			}
			continue
		}
		const parent = absolute.slice(0, absolute.lastIndexOf('/'))
		if (parent && parent !== workspace.dir) {
			await workspace.filesystem.mkdir(parent, { recursive: true })
		}
		await workspace.filesystem.writeFileBytes(
			absolute,
			snapshotStringToBytes(content, path),
		)
		await git.add({ fs: workspace.fs, dir: workspace.dir, filepath: path })
	}
}

export async function verifyStagedPackageTransferCommit(input: {
	env: Env
	repoId: string
	ref: string
	commit: string
	contentHash: string
}) {
	if (input.ref !== stagedTransferRefPrefix + input.contentHash) {
		throw new Error('The staged transfer ref does not match its content hash.')
	}
	const access = await ensureWriteAccess(input)
	await confirmRemoteRefAtCommit({ ...access, ...input, delaysMs: [] })
}

export class PackageTransferGitPreconditionError extends Error {}

export class PackageTransferSourceBranchMismatchError extends PackageTransferGitPreconditionError {
	constructor() {
		super('Publish or reconcile the source branch before staging a transfer.')
	}
}

export async function stagePackageTransferCommit(input: {
	env: Env
	repoId: string
	publishedCommit: string
	contentHash: string
	credentialNeedsDigest?: string
	files: Record<string, string>
	editPaths: ReadonlyArray<string>
	signal?: AbortSignal
	beforePush?: (stage: {
		ref: string
		commit: string
		branch: string
	}) => Promise<void>
}): Promise<{ ref: string; commit: string; branch: string }> {
	if (!/^[0-9a-f]{64}$/u.test(input.contentHash)) {
		throw new PackageTransferGitPreconditionError(
			'The staged transfer must have a SHA-256 content hash.',
		)
	}
	if (
		input.credentialNeedsDigest !== undefined &&
		!/^[0-9a-f]{64}$/u.test(input.credentialNeedsDigest)
	)
		throw new PackageTransferGitPreconditionError(
			'The staged credential needs must have a SHA-256 digest.',
		)
	const access = await ensureWriteAccess(input)
	if (isSnapshotOnlyArtifactsRemote(input.env, access.remote)) {
		throw new PackageTransferGitPreconditionError(
			'Staging a transfer requires an Artifacts Git remote.',
		)
	}
	const mainRef = `refs/heads/${access.defaultBranch}`
	const refs = await listArtifactServerRefs({
		remote: access.remote,
		token: access.token,
		prefix: mainRef,
	})
	if (refs.find((ref) => ref.ref === mainRef)?.oid !== input.publishedCommit) {
		throw new PackageTransferSourceBranchMismatchError()
	}
	const { git, http, workspace, onAuth } =
		await materializePublishedCommitWorkspace({
			remote: access.remote,
			token: access.token,
			publishedCommit: input.publishedCommit,
		})
	await applyPublishedSourceEdits({ ...input, git, workspace })
	const parent = await git.readCommit({
		fs: workspace.fs,
		dir: workspace.dir,
		oid: input.publishedCommit,
	})
	const author = {
		name: 'Kody Package Transfer',
		email: 'package-transfer@local.invalid',
		timestamp: parent.commit.committer.timestamp,
		timezoneOffset: 0,
	}
	const commit = await commitPublishedOnlyTree({
		git,
		fs: workspace.fs,
		dir: workspace.dir,
		message: input.credentialNeedsDigest
			? `Rename package for organization transfer\n\nKody-Credential-Needs: ${input.credentialNeedsDigest}`
			: 'Rename package for organization transfer',
		parentCommit: input.publishedCommit,
		author,
		allowEmpty: input.credentialNeedsDigest !== undefined,
	})
	const ref = `${stagedTransferRefPrefix}${input.contentHash}`
	await input.beforePush?.({ ref, commit, branch: access.defaultBranch })
	await git.writeRef({
		fs: workspace.fs,
		dir: workspace.dir,
		ref,
		value: commit,
	})
	input.signal?.throwIfAborted()
	await withDeadline(
		{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.push({
				fs: workspace.fs,
				http,
				dir: workspace.dir,
				remote: 'origin',
				ref,
				remoteRef: ref,
				onPrePush: ({ remoteRef }) =>
					remoteRef.oid === absentGitRef || remoteRef.oid === commit,
				onAuth,
			}),
	)
	await confirmRemoteRefAtCommit({ ...access, ref, commit })
	return { ref, commit, branch: access.defaultBranch }
}

export async function writeIndependentPackageDraft(input: {
	env: Env
	sourceRepoId: string
	publishedCommit: string
	targetRepoId: string
	manifestPath: string
	manifest: string
	files: Record<string, string>
}) {
	const target = await ensureWriteAccess({
		env: input.env,
		repoId: input.targetRepoId,
	})
	if (isSnapshotOnlyArtifactsRemote(input.env, target.remote)) {
		await writeArtifactSourceSnapshot({
			env: input.env,
			repoId: input.targetRepoId,
			files: { ...input.files, [input.manifestPath]: input.manifest },
		})
		return
	}
	const source = await resolveExistingArtifactSourceRepo(
		input.env,
		input.sourceRepoId,
	)
	// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- internal maintenance path with no caller to blame
	if (!source) throw new Error('The published source repo was not found.')
	const [info, token] = await Promise.all([
		withDeadline(
			{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
			() => source.info(),
		),
		withDeadline(
			{
				label: 'artifacts.create_token',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => source.createToken('read', 300),
		),
	])
	if (!info?.remote || !token.plaintext) {
		throw new Error('The published source repo is not readable.')
	}
	const { git, http, workspace } = await materializePublishedCommitWorkspace({
		remote: info.remote,
		token: token.plaintext,
		publishedCommit: input.publishedCommit,
	})
	await applyPublishedSourceEdits({
		git,
		workspace,
		files: { [input.manifestPath]: input.manifest },
		editPaths: [input.manifestPath],
	})
	const { fs, dir } = workspace
	const author = {
		name: 'Kody Package Copy',
		email: 'package-copy@local.invalid',
	}
	const ref = `refs/heads/${target.defaultBranch}`
	const commit = await git.commit({
		fs,
		dir,
		ref,
		parent: [],
		message: 'Initialize independent package copy',
		author,
		committer: author,
	})
	await withDeadline(
		{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.push({
				fs,
				http,
				dir,
				url: buildAuthenticatedArtifactsRemote(target),
				ref,
				remoteRef: ref,
				onAuth: () => buildArtifactsGitAuth(target),
				onPrePush: ({ remoteRef }) => remoteRef.oid === absentGitRef,
			}),
	)
	await confirmRemoteRefAtCommit({ ...target, ref, commit })
}

/**
 * Writes the additive history repair for one package to a Kody migration
 * branch: one merge commit on top of the published commit that reconnects
 * commits a pre-fix codemod cut off (see `collectHistoryRepairGrafts`). The
 * tree is unchanged and no existing commit is rewritten. With `write: false`
 * it only reports the grafts.
 */
export async function writePackageHistoryRepairBranch(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	expectedPublishedCommit: string
	cuts: ReadonlyMap<string, string>
	branch: string
	commitMessage: string
	write: boolean
}): Promise<{ grafts: Array<string>; commit: string | null }> {
	if (!canSyncPublishedSource(input.env)) {
		throw new Error('Package history repair requires an Artifacts Git remote.')
	}
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.entity_kind !== 'package') {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- internal maintenance path with no caller to blame
		throw new Error('Package source was not found for history repair.')
	}
	if (source.user_id !== input.userId) {
		throw new Error('Package source ownership mismatch for history repair.')
	}
	if (source.published_commit !== input.expectedPublishedCommit) {
		throw new Error(
			`Published commit moved for source "${source.id}" (expected ${input.expectedPublishedCommit}, found ${source.published_commit ?? 'null'}).`,
		)
	}
	if (!input.branch.startsWith('kody/codemod-')) {
		throw new Error('Package history repair must use a Kody migration branch.')
	}
	const access = await ensureWriteAccess({
		env: input.env,
		repoId: source.repo_id,
	})
	if (isSnapshotOnlyArtifactsRemote(input.env, access.remote)) {
		throw new Error('Package history repair requires an Artifacts Git remote.')
	}
	const auth = buildArtifactsGitAuth({ token: access.token })
	const onAuth = () => auth
	const { git, http } = await loadIsomorphicGit()
	const workspace = createEphemeralGitWorkspace()
	await git.init({ fs: workspace.fs, dir: workspace.dir })
	await git.addRemote({
		fs: workspace.fs,
		dir: workspace.dir,
		remote: 'origin',
		url: buildAuthenticatedArtifactsRemote({
			remote: access.remote,
			token: access.token,
		}),
	})
	const loadHistory = async (commit: string) => {
		await runArtifactsGitWithRetry(async () => {
			try {
				await withDeadline(
					{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
					() =>
						git.fetch({
							fs: workspace.fs,
							http,
							dir: workspace.dir,
							remote: 'origin',
							ref: commit,
							singleBranch: true,
							tags: false,
							onAuth,
						}),
				)
			} catch (error) {
				throw wrapArtifactsGitHttpError({
					operation: 'git fetch',
					remote: access.remote,
					error,
				})
			}
		})
	}
	const repair = await buildHistoryRepairMerge({
		git,
		fs: workspace.fs,
		dir: workspace.dir,
		tip: input.expectedPublishedCommit,
		cuts: input.cuts,
		loadHistory,
		message: input.commitMessage,
		author: packageCodemodCommitAuthor,
	})
	if (!repair.commit || !input.write) return { ...repair, commit: null }
	await git.branch({
		fs: workspace.fs,
		dir: workspace.dir,
		ref: input.branch,
		object: repair.commit,
		force: true,
	})
	await withDeadline(
		{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.push({
				fs: workspace.fs,
				http,
				dir: workspace.dir,
				remote: 'origin',
				ref: input.branch,
				remoteRef: `refs/heads/${input.branch}`,
				force: true,
				onAuth,
			}),
	)
	return repair
}

export async function fastForwardPackageCodemodBranch(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	branch: string
	commit: string
	expectedDefaultBranchCommit: string
}): Promise<'fast_forwarded' | 'main_moved'> {
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.entity_kind !== 'package') {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- internal maintenance path with no caller to blame
		throw new Error('Package source was not found for codemod branch publish.')
	}
	if (source.user_id !== input.userId) {
		throw new Error(
			'Package source ownership mismatch for codemod branch publish.',
		)
	}
	return await fastForwardArtifactBranch({
		...input,
		repoId: source.repo_id,
		ref: `refs/heads/${input.branch}`,
	})
}

export async function reconcileStagedPackageTransferBranch(input: {
	env: Env
	repoId: string
	ref: string
	branch: string
	commit: string
	expectedDefaultBranchCommit: string
}): Promise<'fast_forwarded' | 'main_moved'> {
	if (!input.ref.startsWith(stagedTransferRefPrefix)) {
		throw new Error('The transfer release ref is not a staged ref.')
	}
	return await fastForwardArtifactBranch({
		...input,
		expectedDefaultBranch: input.branch,
	})
}

export async function deleteStagedPackageTransferRef(input: {
	env: Env
	repoId: string
	ref: string
	commit: string
}) {
	if (!input.ref.startsWith(stagedTransferRefPrefix))
		throw new Error('Not a staged transfer ref.')
	const repo = await withDeadline(
		{ label: 'artifacts.source_repo', timeoutMs: outboundTimeoutMs.artifacts },
		() => resolveExistingArtifactSourceRepo(input.env, input.repoId),
	)
	if (!repo) return
	const access = await artifactWriteAccess(repo)
	const refs = await listArtifactServerRefs({ ...access, prefix: input.ref })
	const current = refs.find(({ ref }) => ref === input.ref)
	if (!current) return
	if (current.oid !== input.commit) throw new Error('The staged ref moved.')
	const { git, http } = await loadIsomorphicGit()
	const { fs, dir } = createEphemeralGitWorkspace()
	await git.init({ fs, dir })
	await git.writeRef({ fs, dir, ref: input.ref, value: input.commit })
	await withDeadline(
		{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.push({
				fs,
				dir,
				http,
				ref: input.ref,
				remoteRef: input.ref,
				delete: true,
				url: buildAuthenticatedArtifactsRemote(access),
				onPrePush: ({ remoteRef }) => remoteRef.oid === input.commit,
				onAuth: () => buildArtifactsGitAuth(access),
			}),
	)
}

async function fastForwardArtifactBranch(input: {
	env: Env
	repoId: string
	ref: string
	expectedDefaultBranch?: string
	commit: string
	expectedDefaultBranchCommit: string
}): Promise<'fast_forwarded' | 'main_moved'> {
	const access = await ensureWriteAccess({
		env: input.env,
		repoId: input.repoId,
	})
	if (isSnapshotOnlyArtifactsRemote(input.env, access.remote)) {
		throw new Error('Package codemod branches require an Artifacts Git remote.')
	}
	if (
		input.expectedDefaultBranch &&
		access.defaultBranch !== input.expectedDefaultBranch
	) {
		return 'main_moved'
	}
	const refs = await listArtifactServerRefs({
		remote: access.remote,
		token: access.token,
	})
	const mainRef = `refs/heads/${access.defaultBranch}`
	const currentMain = refs.find((ref) => ref.ref === mainRef)?.oid ?? null
	if (currentMain === input.commit) return 'fast_forwarded'
	if (currentMain !== input.expectedDefaultBranchCommit) return 'main_moved'
	if (refs.find((ref) => ref.ref === input.ref)?.oid !== input.commit) {
		throw new Error('Codemod branch moved before it could be published.')
	}

	const workspace = createEphemeralGitWorkspace()
	const { git, http } = await loadIsomorphicGit()
	const auth = buildArtifactsGitAuth({ token: access.token })
	await git.init({ fs: workspace.fs, dir: workspace.dir })
	await git.addRemote({
		fs: workspace.fs,
		dir: workspace.dir,
		remote: 'origin',
		url: buildAuthenticatedArtifactsRemote({
			remote: access.remote,
			token: access.token,
		}),
	})
	const sourceRef = input.ref.replace(/^refs\/heads\//u, '')
	for (const ref of [access.defaultBranch, sourceRef]) {
		await withDeadline(
			{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.fetch({
					fs: workspace.fs,
					http,
					dir: workspace.dir,
					remote: 'origin',
					ref,
					singleBranch: true,
					tags: false,
					onAuth: () => auth,
				}),
		)
	}
	if (sourceRef.startsWith('refs/')) {
		await git.writeRef({
			fs: workspace.fs,
			dir: workspace.dir,
			ref: sourceRef,
			value: input.commit,
			force: true,
		})
	} else {
		await git.branch({
			fs: workspace.fs,
			dir: workspace.dir,
			ref: sourceRef,
			object: input.commit,
			force: true,
		})
	}
	if (
		!(await git.isDescendent({
			fs: workspace.fs,
			dir: workspace.dir,
			oid: input.commit,
			ancestor: input.expectedDefaultBranchCommit,
		}))
	) {
		throw new Error('Codemod branch is not based on the published commit.')
	}
	let mainMoved = false
	try {
		await withDeadline(
			{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.push({
					fs: workspace.fs,
					http,
					dir: workspace.dir,
					remote: 'origin',
					ref: sourceRef,
					remoteRef: mainRef,
					onPrePush({ remoteRef }) {
						if (remoteRef.oid === input.expectedDefaultBranchCommit) return true
						mainMoved = true
						return false
					},
					onAuth: () => auth,
				}),
		)
	} catch (error) {
		const latestRefs = await listArtifactServerRefs({
			remote: access.remote,
			token: access.token,
			prefix: mainRef,
		})
		const latestMain =
			latestRefs.find((ref) => ref.ref === mainRef)?.oid ?? null
		if (latestMain === input.commit) return 'fast_forwarded'
		if (mainMoved || latestMain !== input.expectedDefaultBranchCommit) {
			return 'main_moved'
		}
		throw error
	}
	const latestRefs = await listArtifactServerRefs({
		remote: access.remote,
		token: access.token,
		prefix: mainRef,
	})
	const latestMain = latestRefs.find((ref) => ref.ref === mainRef)?.oid ?? null
	if (latestMain === input.commit) return 'fast_forwarded'
	if (latestMain !== input.expectedDefaultBranchCommit) return 'main_moved'
	throw new Error(
		'Codemod branch fast-forward did not update the default branch.',
	)
}

async function commitPublishedOnlyTree(input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	message: string
	parentCommit: string
	allowEmpty?: boolean
	author?: typeof packageCodemodCommitAuthor & {
		timestamp: number
		timezoneOffset: number
	}
}): Promise<string> {
	const statusEntries = await input.git.statusMatrix({
		fs: input.fs,
		dir: input.dir,
	})
	const hasChanges = statusEntries.some(
		([, headStatus, workdirStatus, stageStatus]) =>
			!(headStatus === 1 && workdirStatus === 1 && stageStatus === 1),
	)
	if (!hasChanges && !input.allowEmpty) {
		return input.parentCommit
	}
	return await input.git.commit({
		fs: input.fs,
		dir: input.dir,
		message: input.message,
		author: input.author ?? packageCodemodCommitAuthor,
		committer: input.author ?? packageCodemodCommitAuthor,
	})
}
