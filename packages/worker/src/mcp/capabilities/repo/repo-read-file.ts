// effect-edge: MCP capability handler must return a Promise
import * as Cause from 'effect/Cause'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getErrorCauseChain } from '@kody-internal/shared/error-message.ts'
import { recordSkillFileRead } from '#worker/package-registry/skill-read-events.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { authorizeRepoSessionPackageRead } from './authorize-repo-session-package.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import {
	FileAnchorError,
	readAnchoredText,
	splitFileAnchor,
} from '#worker/guides/file-anchor.ts'
import {
	buildRepoSessionDirectoryTargetMessage,
	externalPathFromRawWorkspaceEisdirMessage,
	isRawWorkspaceEisdirMessage,
	isRepoSessionDirectoryTargetCallerMessage,
} from '#worker/repo/repo-session-caller-error.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { canonicalRepoPath } from '#worker/repo/repo-session-tree.ts'
import {
	repoReadFileInputSchema,
	repoReadFileOutputSchema,
} from './repo-shared.ts'

const repoReadFileEffect = Effect.fn('repo-read-file.repoReadFile')(function* (
	args: InferCapabilitySchema<typeof repoReadFileInputSchema>,
	ctx: CapabilityContext,
) {
	yield* Effect.try({
		try: () => requireMcpUser(ctx.callerContext),
		catch: (error) => error,
	})
	const ownerId = ownerIdFromCaller(ctx.callerContext)
	const source = yield* authorizeRepoSessionPackageRead({
		env: ctx.env,
		request: ctx.callerContext.request,
		userId: ownerId,
		sessionId: args.session_id,
	})
	const requested = yield* Effect.try({
		try: () => splitFileAnchor(args.path),
		catch: mapFileAnchorError,
	})
	const file = yield* outbound(
		'repo-read-file.session.readFile',
		() =>
			repoSessionRpc(ctx.env, args.session_id).readFile({
				sessionId: args.session_id,
				userId: ownerId,
				path: requested.path,
			}),
		{ timeout: Duration.infinity },
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(
			Effect.catch((error: unknown) =>
				Effect.fail(directoryTargetError(error, requested.path)),
			),
		)
	const recordRead = () =>
		recordReadEvent().pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					// Analytics only: never fail a read the caller is authorized for.
					console.warn('skill-read-record-failed', Cause.squash(cause))
				}),
			),
		)
	const recordReadEvent = Effect.fn('repo-read-file.recordReadEvent')(
		function* () {
			const path = canonicalRepoPath(file.path)
			const skillName = /^skills\/([^/]+)\//.exec(path)?.[1]
			const { content } = file
			if (!source || !skillName || content == null) return
			const manifest =
				path === `skills/${skillName}/SKILL.md`
					? file
					: yield* outbound(
							'repo-read-file.session.readFile',
							() =>
								repoSessionRpc(ctx.env, args.session_id).readFile({
									sessionId: args.session_id,
									userId: ownerId,
									path: `skills/${skillName}/SKILL.md`,
								}),
							{ timeout: Duration.infinity },
						).pipe(Effect.mapError(outboundCause))
			if (manifest.content == null) return
			const pkg = yield* legacy('getSavedPackageById', () =>
				getSavedPackageById(ctx.env.APP_DB, {
					userId: ownerId,
					packageId: source.entity_id,
				}),
			)
			if (!pkg) return
			yield* legacy('recordSkillFileRead', () =>
				recordSkillFileRead({
					env: ctx.env,
					callerContext: ctx.callerContext,
					channel: 'package-api',
					packageId: pkg.id,
					packageName: pkg.name,
					packageOwnerId: pkg.userId,
					// A session reads a mutable overlay. Its file digest is authoritative.
					publishedCommit: null,
					path,
					content,
					hasManifest: true,
				}),
			)
		},
	)

	if (!requested.fragment || file.content == null) {
		yield* recordRead()
		return {
			path: file.path,
			content: file.content,
		}
	}
	const content = file.content
	const fragment = requested.fragment
	const anchored = yield* Effect.try({
		try: () =>
			readAnchoredText({
				path: file.path,
				content,
				fragment,
			}),
		catch: mapFileAnchorError,
	})
	yield* recordRead()
	return {
		path: file.path,
		content: anchored.content,
		anchor: {
			kind: anchored.anchor.kind,
			requested: anchored.anchor.requested,
			start_line: anchored.anchor.startLine,
			end_line: anchored.anchor.endLine,
			requested_start_line: anchored.anchor.requestedStartLine,
			requested_end_line: anchored.anchor.requestedEndLine,
			total_lines: anchored.anchor.totalLines,
			heading: anchored.anchor.heading,
		},
	}
})

export const repoReadFileCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoReadFile',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'Read a file from the active repo session workspace. Reads the live session overlay, not just the published base commit. Append #L165, #L165-L180, or a Markdown heading slug (#export-jsdoc) to path to return that region instead of the whole file. A missing or invalid anchor fails instead of ignoring the fragment.',
		keywords: ['repo', 'session', 'read', 'file', 'workspace'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: repoReadFileInputSchema,
		outputSchema: repoReadFileOutputSchema,
		handler: (args, ctx) => runEdge(repoReadFileEffect(args, ctx)),
	},
)

function mapFileAnchorError(error: unknown) {
	return error instanceof FileAnchorError
		? new McpCallerError(error.message, { cause: error })
		: error
}

/**
 * A folder path (`src`) is caller-correctable. DO RPC loses Error subclass
 * identity, so match the stable phrase. KODY-CA.
 */
function directoryTargetError(error: unknown, requestedPath: string) {
	const match = getErrorCauseChain(error).find(
		(entry) =>
			entry instanceof Error &&
			isRepoSessionDirectoryTargetCallerMessage(entry.message),
	)
	if (match instanceof Error) {
		return new McpCallerError(match.message, { cause: error })
	}
	// Older session Durable Objects still surface the raw shell EISDIR.
	const raw = getErrorCauseChain(error).find(
		(entry) =>
			entry instanceof Error && isRawWorkspaceEisdirMessage(entry.message),
	)
	if (raw instanceof Error) {
		const path =
			externalPathFromRawWorkspaceEisdirMessage(raw.message, '/session') ??
			requestedPath
		return new McpCallerError(
			buildRepoSessionDirectoryTargetMessage('read', path),
			{ cause: error },
		)
	}
	return error
}
