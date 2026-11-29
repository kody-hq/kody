import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import * as Sentry from '@sentry/cloudflare'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { z } from 'zod'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	resolveArtifactSourceRepo,
} from './artifacts.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { createIsomorphicGitFs } from './isomorphic-git-fs.ts'
import { loadIsomorphicGit, type IsomorphicGit } from './isomorphic-git-lazy.ts'
import { entityKindValues, type EntityKind } from './types.ts'

export const kodyPublishGitNoteVersion = 1 as const

export type KodyPublishGitNotePublishedBy =
	| 'repo_session'
	| 'source_bootstrap'
	| 'external_push'

export type KodyPublishGitNoteChecks = {
	runId: string
	treeHash: string | null
	checkedAt: string | null
	ok: boolean
	results: Array<{
		kind: string
		ok: boolean
		message: string
	}>
}

export type KodyPublishGitNote = {
	v: typeof kodyPublishGitNoteVersion
	publishedAt: string
	publishedBy: KodyPublishGitNotePublishedBy
	sourceId: string
	entityKind: EntityKind
	entityId: string
	repoId: string
	commit: string
	sessionId?: string | null
	conversationId?: string | null
	previousPublishedCommit?: string | null
	baseCommit?: string | null
	checks?: KodyPublishGitNoteChecks | null
}

export const kodyPublishGitNotesRef = 'refs/notes/commits'

export const kodyPublishGitNoteSchema = z.object({
	v: z.literal(kodyPublishGitNoteVersion),
	publishedAt: z.string(),
	publishedBy: z.enum(['repo_session', 'source_bootstrap', 'external_push']),
	sourceId: z.string(),
	entityKind: z.enum(entityKindValues),
	entityId: z.string(),
	repoId: z.string(),
	commit: z.string(),
	sessionId: z.string().nullable().optional(),
	conversationId: z.string().nullable().optional(),
	previousPublishedCommit: z.string().nullable().optional(),
	baseCommit: z.string().nullable().optional(),
	checks: z
		.object({
			runId: z.string(),
			treeHash: z.string().nullable(),
			checkedAt: z.string().nullable(),
			ok: z.boolean(),
			results: z.array(
				z.object({
					kind: z.string(),
					ok: z.boolean(),
					message: z.string(),
				}),
			),
		})
		.nullable()
		.optional(),
})

const kodyNoteAuthor = {
	name: 'Kody',
	email: 'kody@artifacts.local',
}

export type PublishGitNoteFileSystem = {
	readFile(path: string): Promise<string>
	readFileBytes(path: string): Promise<Uint8Array>
	writeFile(path: string, data: string): Promise<void>
	writeFileBytes(path: string, data: Uint8Array): Promise<void>
	rm(path: string, options?: { recursive?: boolean }): Promise<void>
	mkdir(path: string, options?: { recursive?: boolean }): Promise<void>
	readdir(path: string): Promise<Array<string>>
	stat(path: string): Promise<{
		type: 'file' | 'directory' | 'symlink'
		size: number
		mtime: Date
		mode?: number
	}>
	lstat(path: string): Promise<{
		type: 'file' | 'directory' | 'symlink'
		size: number
		mtime: Date
		mode?: number
	}>
	readlink(path: string): Promise<string>
	symlink(target: string, path: string): Promise<void>
}

export function buildPublishGitNote(input: {
	publishedBy: KodyPublishGitNotePublishedBy
	source: {
		id: string
		entity_kind: EntityKind
		entity_id: string
		repo_id: string
		published_commit: string | null
	}
	commit: string
	publishedAt?: string
	sessionId?: string | null
	conversationId?: string | null
	baseCommit?: string | null
	previousPublishedCommit?: string | null
	checks?: KodyPublishGitNoteChecks | null
}): KodyPublishGitNote {
	return {
		v: kodyPublishGitNoteVersion,
		publishedAt:
			input.publishedAt ??
			new Date(
				Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
			).toISOString(),
		publishedBy: input.publishedBy,
		sourceId: input.source.id,
		entityKind: input.source.entity_kind,
		entityId: input.source.entity_id,
		repoId: input.source.repo_id,
		commit: input.commit,
		sessionId: input.sessionId ?? null,
		conversationId: input.conversationId ?? null,
		previousPublishedCommit:
			input.previousPublishedCommit !== undefined
				? input.previousPublishedCommit
				: input.source.published_commit,
		baseCommit: input.baseCommit ?? null,
		checks: input.checks ?? null,
	}
}

/**
 * The default fetch refspec only maps `refs/heads/*`, so fetching the notes
 * ref downloads its objects without creating a local `refs/notes/commits`.
 * Without this, reads never find a note and `addNote` starts a parentless
 * notes commit whose force push drops every earlier note.
 */
const gitNoteIo = <A>(operation: string, work: () => PromiseLike<A>) =>
	outbound(operation, work, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

const writeFetchedPublishGitNotesRef = Effect.fn(
	'publish-git-notes.writeFetchedPublishGitNotesRef',
)(function* (input: {
	git: IsomorphicGit['git']
	fs: Parameters<IsomorphicGit['git']['writeRef']>[0]['fs']
	dir: string
	fetched: { fetchHead?: string | null } | null | undefined
}) {
	const fetchHead = input.fetched?.fetchHead
	if (!fetchHead) return
	yield* gitNoteIo('Git.writeRef', () =>
		input.git.writeRef({
			fs: input.fs,
			dir: input.dir,
			ref: kodyPublishGitNotesRef,
			value: fetchHead,
			force: true,
		}),
	)
})

export const writeAndPushPublishGitNote = Effect.fn(
	'publish-git-notes.writeAndPushPublishGitNote',
)(function* (input: {
	filesystem: PublishGitNoteFileSystem
	dir: string
	commitOid: string
	remote: string
	token: string
	remoteName?: string
	note: KodyPublishGitNote
}) {
	const fs = createIsomorphicGitFs(input.filesystem)
	const remoteName = input.remoteName ?? 'source'
	const onAuth = () => buildArtifactsGitAuth({ token: input.token })
	const { git, http } = yield* legacy('loadIsomorphicGit', loadIsomorphicGit)
	// External publish may release the ephemeral clone's `.git` before checks
	// to free pack memory. Notes then run on a fresh workspace and must init
	// plus fetch the published commit before addNote can resolve the oid.
	const gitDirExists = yield* gitNoteIo('Workspace.stat', () =>
		input.filesystem.stat(`${input.dir}/.git`),
	).pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }))
	if (!gitDirExists) {
		yield* gitNoteIo('Git.init', () =>
			git.init({
				fs,
				dir: input.dir,
			}),
		)
		yield* gitNoteIo('Git.addRemote', () =>
			git.addRemote({
				fs,
				dir: input.dir,
				remote: remoteName,
				url: input.remote,
			}),
		)
	}
	const hasCommit = yield* gitNoteIo('Git.readCommit', () =>
		git.readCommit({
			fs,
			dir: input.dir,
			oid: input.commitOid,
		}),
	).pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }))
	if (!hasCommit) {
		yield* gitNoteIo('Git.fetch.commit', () =>
			git.fetch({
				fs,
				http,
				dir: input.dir,
				remote: remoteName,
				url: input.remote,
				ref: input.commitOid,
				depth: 1,
				singleBranch: true,
				onAuth,
			}),
		)
	}
	yield* Effect.gen(function* () {
		const fetched = yield* gitNoteIo('Git.fetch.notes', () =>
			git.fetch({
				fs,
				http,
				dir: input.dir,
				remote: remoteName,
				url: input.remote,
				ref: kodyPublishGitNotesRef,
				onAuth,
			}),
		)
		yield* writeFetchedPublishGitNotesRef({
			git,
			fs,
			dir: input.dir,
			fetched,
		})
	}).pipe(
		Effect.catch((error) =>
			isMissingPublishGitNoteError(error) ? Effect.void : Effect.fail(error),
		),
	)
	const noteText = yield* Effect.try({
		try: () => `${JSON.stringify(input.note, null, 2)}\n`,
		catch: (error) => error,
	})
	yield* gitNoteIo('Git.addNote', () =>
		git.addNote({
			fs,
			dir: input.dir,
			ref: kodyPublishGitNotesRef,
			oid: input.commitOid,
			note: noteText,
			force: true,
			author: kodyNoteAuthor,
			committer: kodyNoteAuthor,
		}),
	)
	yield* gitNoteIo('Git.push.notes', () =>
		git.push({
			fs,
			http,
			dir: input.dir,
			remote: remoteName,
			url: input.remote,
			ref: kodyPublishGitNotesRef,
			remoteRef: kodyPublishGitNotesRef,
			force: true,
			onAuth,
		}),
	)
})

export const attachPublishGitNoteBestEffort = Effect.fn(
	'publish-git-notes.attachPublishGitNoteBestEffort',
)(function* (input: {
	filesystem: PublishGitNoteFileSystem
	dir: string
	commitOid: string
	remote: string
	token: string
	remoteName?: string
	note: KodyPublishGitNote
	scope: string
}) {
	yield* writeAndPushPublishGitNote(input).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				Sentry.captureException(error, {
					tags: { scope: input.scope },
					extra: {
						sourceId: input.note.sourceId,
						commit: input.note.commit,
						publishedBy: input.note.publishedBy,
					},
				})
				console.warn('publish_git_note failed', {
					scope: input.scope,
					sourceId: input.note.sourceId,
					commit: input.note.commit,
					publishedBy: input.note.publishedBy,
					error: getErrorMessage(error),
				})
			}),
		),
	)
})

function isMissingPublishGitNoteError(error: unknown) {
	if (
		error instanceof Error &&
		'code' in error &&
		typeof error.code === 'string' &&
		error.code === 'NotFoundError'
	) {
		return true
	}
	const message = getErrorMessage(error)
	return /refs\/notes\/commits|could not find refs\/notes\/commits/i.test(
		message,
	)
}

export function parsePublishGitNote(raw: string): KodyPublishGitNote | null {
	const trimmed = raw.trim()
	if (!trimmed) return null
	return Result.getOrNull(
		Result.try(() => kodyPublishGitNoteSchema.parse(JSON.parse(trimmed))),
	)
}

export const readPublishGitNoteFromArtifactsRepo = Effect.fn(
	'publish-git-notes.readPublishGitNoteFromArtifactsRepo',
)(function* (input: {
	env: Env
	repoId: string
	commitOid: string
}): Effect.fn.Return<
	{
		found: boolean
		commit: string
		rawNote: string | null
		note: KodyPublishGitNote | null
	},
	unknown
> {
	const repo = yield* legacy('resolveArtifactSourceRepo', () =>
		resolveArtifactSourceRepo(input.env, input.repoId),
	)
	const info = yield* gitNoteIo('ArtifactRepo.info', () => repo.info())
	if (!info?.remote) {
		return yield* Effect.fail(
			new Error('Artifact repo remote URL is unavailable.'),
		)
	}
	const token = yield* gitNoteIo('ArtifactRepo.createToken', () =>
		repo.createToken('read', 300),
	)
	const remote = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token: token.plaintext,
	})
	// Notes live only under refs/notes/commits — init + fetch that ref (no
	// working-tree checkout). A full clone/checkout previously crashed the
	// ephemeral FS walker on `lstat('/repo/.')` and pulled an unused branch tip.
	const workspace = createEphemeralGitWorkspace()
	const auth = buildArtifactsGitAuth({ token: token.plaintext })
	const { git, http } = yield* legacy('loadIsomorphicGit', loadIsomorphicGit)
	yield* gitNoteIo('Git.init', () =>
		git.init({
			fs: workspace.fs,
			dir: workspace.dir,
		}),
	)
	yield* gitNoteIo('Git.addRemote', () =>
		git.addRemote({
			fs: workspace.fs,
			dir: workspace.dir,
			remote: 'origin',
			url: remote,
		}),
	)
	return yield* Effect.gen(function* () {
		const fetched = yield* gitNoteIo('Git.fetch.notes', () =>
			git.fetch({
				fs: workspace.fs,
				http,
				dir: workspace.dir,
				remote: 'origin',
				ref: kodyPublishGitNotesRef,
				onAuth() {
					return auth
				},
			}),
		)
		yield* writeFetchedPublishGitNotesRef({
			git,
			fs: workspace.fs,
			dir: workspace.dir,
			fetched,
		})
		const noteBytes = yield* gitNoteIo('Git.readNote', () =>
			git.readNote({
				fs: workspace.fs,
				dir: workspace.dir,
				ref: kodyPublishGitNotesRef,
				oid: input.commitOid,
			}),
		)
		const rawNote = new TextDecoder().decode(noteBytes)
		return {
			found: true,
			commit: input.commitOid,
			rawNote,
			note: parsePublishGitNote(rawNote),
		}
	}).pipe(
		Effect.catch((error) => {
			if (!isMissingPublishGitNoteError(error)) {
				return Effect.fail(error)
			}
			return Effect.succeed({
				found: false,
				commit: input.commitOid,
				rawNote: null,
				note: null,
			})
		}),
	)
})
