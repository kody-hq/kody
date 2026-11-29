// effect-edge: Durable Object storage transaction callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import { allStorageRows } from './storage-pages.ts'
import type {
	FileNotification,
	CommentAnchor,
	CollaborationActor,
	CommentCommand,
	FileThread,
	FileComment,
	CollaborationAccess,
} from '#universal/file-collaboration.ts'

type Storage = Pick<
	DurableObjectStorage,
	'get' | 'put' | 'list' | 'transaction'
>
/** Separate durable rows, never rewrite file bodies to add a discussion. */
export class CommentLedger {
	private indexesReady?: Deferred.Deferred<void, unknown>
	private storage: Storage
	constructor(storage: Storage) {
		this.storage = storage
	}
	private ensureIndexes() {
		return Effect.suspend(() => {
			if (this.indexesReady) return Deferred.await(this.indexesReady)
			const initializing = Deferred.makeUnsafe<void, unknown>()
			this.indexesReady = initializing
			return this.buildIndexes().pipe(
				Effect.onExit((exit) => {
					if (exit._tag === 'Failure') this.indexesReady = undefined
					return Deferred.done(initializing, exit)
				}),
			)
		})
	}
	private buildIndexes() {
		return Effect.gen({ self: this }, function* () {
			if (
				yield* durableObject('files.commentLedger.buildIndexes.get', () =>
					this.storage.get('comment-index-version'),
				).pipe(Effect.mapError(outboundCause))
			)
				return
			let cursor: string | undefined
			do {
				const rows = yield* durableObject(
					'files.commentLedger.buildIndexes.list',
					() =>
						this.storage.list<FileComment>({
							prefix: 'comment:',
							startAfter: cursor,
							limit: 40,
						}),
				).pipe(Effect.mapError(outboundCause))
				const index: Record<string, string | boolean> = {}
				for (const comment of rows.values()) {
					index[
						`comment-order:${comment.threadId}:${comment.createdAt}:${comment.id}`
					] = comment.id
					index[`participant:${comment.threadId}:${comment.author.id}`] = true
				}
				if (Object.keys(index).length)
					yield* durableObject('files.commentLedger.buildIndexes.put', () =>
						this.storage.put(index),
					).pipe(Effect.mapError(outboundCause))
				cursor = rows.size === 40 ? Array.from(rows.keys()).at(-1) : undefined
			} while (cursor)
			yield* durableObject('files.commentLedger.buildIndexes.put', () =>
				this.storage.put('comment-index-version', 1),
			).pipe(Effect.mapError(outboundCause))
		}).pipe(Effect.withSpan('files.commentLedger.buildIndexes'))
	}
	listComments(threadId: string, cursor?: string) {
		return Effect.gen({ self: this }, function* () {
			yield* this.ensureIndexes()
			if (
				!(yield* durableObject('files.commentLedger.listComments.get', () =>
					this.storage.get(`thread:${threadId}`),
				).pipe(Effect.mapError(outboundCause)))
			)
				return yield* Effect.fail(new Error('Discussion not found.'))
			const prefix = `comment-order:${threadId}:`
			if (cursor && !cursor.startsWith(prefix))
				return yield* Effect.fail(new Error('Invalid discussion cursor.'))
			const rows = yield* durableObject(
				'files.commentLedger.listComments.list',
				() =>
					this.storage.list<string>({
						prefix,
						startAfter: cursor,
						limit: 51,
					}),
			).pipe(Effect.mapError(outboundCause))
			const page = Array.from(rows).slice(0, 50)
			const comments = yield* Effect.forEach(
				page,
				([, id]) =>
					durableObject('files.readDiscussionComment', () =>
						this.storage.get<FileComment>(`comment:${threadId}:${id}`),
					).pipe(Effect.mapError(outboundCause)),
				{ concurrency: 'unbounded' },
			)
			return {
				comments: comments.filter(
					(comment): comment is FileComment => !!comment,
				),
				nextCursor: rows.size > 50 ? page.at(-1)![0] : null,
			}
		}).pipe(Effect.withSpan('files.commentLedger.listComments'))
	}

	list(cursor?: string) {
		return Effect.gen({ self: this }, function* () {
			yield* this.ensureIndexes()
			const threads = Array.from(
				(yield* durableObject('files.commentLedger.list.list', () =>
					this.storage.list<FileThread>({
						prefix: 'thread:',
						startAfter: cursor ? `thread:${cursor}` : undefined,
						limit: 51,
					}),
				).pipe(Effect.mapError(outboundCause))).values(),
			)
			const visible = threads.slice(0, 50)
			const pages = yield* Effect.forEach(
				visible,
				(thread) => this.listComments(thread.id),
				{ concurrency: 'unbounded' },
			)
			const comments = pages.flatMap((page) => page.comments)
			const commentCursors = Object.fromEntries(
				visible.map((thread, index) => [thread.id, pages[index]!.nextCursor]),
			)

			return {
				threads: visible,
				comments,
				commentCursors,
				nextCursor: threads.length > 50 ? visible.at(-1)!.id : null,
			}
		}).pipe(Effect.withSpan('files.commentLedger.list'))
	}
	notifications(actorId: string) {
		return Effect.gen({ self: this }, function* () {
			const rows = yield* durableObject(
				'files.commentLedger.notifications.list',
				() =>
					this.storage.list<FileNotification>({
						prefix: `notification:${actorId}:`,
						limit: 100,
					}),
			).pipe(Effect.mapError(outboundCause))
			return yield* Effect.forEach(
				rows.values(),
				(row) =>
					durableObject('files.readDiscussionNotificationSequence', () =>
						this.storage.get<number>(`comment-read:${actorId}:${row.threadId}`),
					).pipe(
						Effect.mapError(outboundCause),
						Effect.map((sequence) => ({
							...row,
							read: (sequence ?? 0) >= row.sequence,
						})),
					),
				{ concurrency: 'unbounded' },
			)
		}).pipe(Effect.withSpan('files.commentLedger.notifications'))
	}
	deliverNotifications(
		resolveMention: (name: string) => Promise<string | null>,
	) {
		return Effect.gen({ self: this }, function* () {
			yield* this.ensureIndexes()
			const outbox = yield* durableObject(
				'files.commentLedger.deliverNotifications.list',
				() =>
					this.storage.list<{
						id: string
						actor: CollaborationActor
						command: CommentCommand
						createdAt: string
						sequence: number
					}>({ prefix: 'notification-outbox:', limit: 100 }),
			).pipe(Effect.mapError(outboundCause))
			for (const [key, event] of outbox) {
				const command = event.command
				const threadId =
					'threadId' in command
						? command.threadId
						: 'commentId' in command
							? yield* durableObject(
									'files.commentLedger.deliverNotifications.get',
									() =>
										this.storage.get<string>(
											`comment-index:${command.commentId}`,
										),
								).pipe(Effect.mapError(outboundCause))
							: null
				if (!threadId) continue
				const thread = yield* durableObject(
					'files.commentLedger.deliverNotifications.get',
					() => this.storage.get<FileThread>(`thread:${threadId}`),
				).pipe(Effect.mapError(outboundCause))
				if (!thread) continue
				const recipients = new Set<string>([thread.createdBy.id])
				const prefix = `participant:${threadId}:`
				const participants = yield* allStorageRows<boolean>(
					this.storage,
					prefix,
				)
				for (const key of participants.keys())
					recipients.add(key.slice(prefix.length))
				if ('body' in command)
					for (const match of command.body.matchAll(
						/(?:^|\s)@([a-zA-Z0-9_-]+)/g,
					)) {
						const recipient = yield* legacy(
							'files.commentLedger.deliverNotifications.resolveMention',
							() => resolveMention(match[1]!),
						)
						if (recipient) recipients.add(recipient)
					}
				recipients.delete(event.actor.id)
				yield* durableObject(
					'files.commentLedger.deliverNotificationsTransaction',
					() =>
						this.storage.transaction((tx) =>
							runEdge(
								Effect.gen(function* () {
									for (const recipient of recipients)
										yield* durableObject(
											'files.commentLedger.deliverNotifications.put',
											() =>
												tx.put(`notification:${recipient}:${event.id}`, {
													id: event.id,
													threadId,
													actor: event.actor,
													createdAt: event.createdAt,
													sequence: event.sequence,
													read: false,
												} satisfies FileNotification),
										).pipe(Effect.mapError(outboundCause))
									yield* durableObject(
										'files.commentLedger.deliverNotifications.delete',
										() => tx.delete(key),
									).pipe(Effect.mapError(outboundCause))
								}),
							),
						),
				).pipe(Effect.mapError(outboundCause))
			}
		}).pipe(Effect.withSpan('files.commentLedger.deliverNotifications'))
	}

	refreshAnchors(exists: (anchor: CommentAnchor) => boolean | undefined) {
		return Effect.gen({ self: this }, function* () {
			const rows = yield* allStorageRows<FileThread>(this.storage, 'thread:')
			const changed: Record<string, FileThread> = {}
			for (const [key, thread] of rows) {
				const present = exists(thread.anchor)
				if (present === undefined) continue
				const outdated = !present
				if (outdated !== thread.outdated) changed[key] = { ...thread, outdated }
			}
			const entries = Object.entries(changed)
			for (let i = 0; i < entries.length; i += 100)
				yield* durableObject('files.commentLedger.refreshAnchors.put', () =>
					this.storage.put(Object.fromEntries(entries.slice(i, i + 100))),
				).pipe(Effect.mapError(outboundCause))
			return Object.keys(changed).length > 0
		}).pipe(Effect.withSpan('files.commentLedger.refreshAnchors'))
	}

	command(input: {
		command: CommentCommand
		actor: CollaborationActor
		access: CollaborationAccess
		fileId: string
		revisionId: string
		sequence: number
		validateAnchor?: () => void
	}) {
		return Effect.gen({ self: this }, function* () {
			yield* this.ensureIndexes()
			const { command: c, actor, access, fileId, revisionId, sequence } = input
			if (!access.read || (!access.comment && c.kind !== 'read'))
				return yield* Effect.fail(new Error('Comment access is required.'))
			const fingerprint = JSON.stringify({ actorId: actor.id, command: c })
			return yield* durableObject(
				'files.commentLedger.commandTransaction',
				() =>
					this.storage.transaction((tx) =>
						runEdge(
							Effect.gen(function* () {
								const receipt = yield* durableObject(
									'files.commentLedger.command.get',
									() =>
										tx.get<{
											fingerprint: string
											sequence: number
											thread?: FileThread
											comment?: FileComment
										}>(`comment-receipt:${c.operationId}`),
								).pipe(Effect.mapError(outboundCause))
								if (receipt) {
									if (receipt.fingerprint !== fingerprint)
										return yield* Effect.fail(
											new Error('Operation id was already used.'),
										)
									const { thread, comment } = receipt
									return {
										sequence: Math.max(sequence, receipt.sequence),
										replayed: true,
										thread: thread
											? yield* durableObject(
													'files.commentLedger.command.get',
													() => tx.get<FileThread>(`thread:${thread.id}`),
												).pipe(Effect.mapError(outboundCause))
											: undefined,
										comment: comment
											? yield* durableObject(
													'files.commentLedger.command.get',
													() =>
														tx.get<FileComment>(
															`comment:${comment.threadId}:${comment.id}`,
														),
												).pipe(Effect.mapError(outboundCause))
											: undefined,
									}
								}
								const nextSequence =
									Math.max(
										sequence,
										(yield* durableObject(
											'files.commentLedger.command.get',
											() => tx.get<number>('sequence'),
										).pipe(Effect.mapError(outboundCause))) ?? 0,
									) + 1
								const now = new Date(
									yield* Clock.currentTimeMillis,
								).toISOString()
								if (c.kind === 'create') {
									yield* Effect.try(() => input.validateAnchor?.())
									if (
										yield* durableObject(
											'files.commentLedger.command.get',
											() => tx.get(`comment-index:${c.commentId}`),
										).pipe(Effect.mapError(outboundCause))
									)
										return yield* Effect.fail(
											new Error('Comment already exists.'),
										)
									if (
										yield* durableObject(
											'files.commentLedger.command.get',
											() => tx.get(`thread:${c.threadId}`),
										).pipe(Effect.mapError(outboundCause))
									)
										return yield* Effect.fail(
											new Error('Thread already exists.'),
										)
									const thread: FileThread = {
										id: c.threadId,
										fileId,
										anchor: c.anchor,
										anchorVersion: 1,
										revisionId,
										createdAt: now,
										createdBy: actor,
										resolvedAt: null,
										resolvedBy: null,
										version: 0,
										outdated: false,
									}
									const comment: FileComment = {
										id: c.commentId,
										threadId: c.threadId,
										body: c.body,
										author: actor,
										createdAt: now,
										editedAt: null,
										deletedAt: null,
										version: 0,
									}
									yield* durableObject('files.commentLedger.command.put', () =>
										tx.put({
											[`thread:${thread.id}`]: thread,
											[`comment:${thread.id}:${comment.id}`]: comment,
											[`comment-index:${comment.id}`]: thread.id,
											[`comment-order:${thread.id}:${comment.createdAt}:${comment.id}`]:
												comment.id,
											[`participant:${thread.id}:${actor.id}`]: true,
											[`pin:${revisionId}`]: true,
										}),
									).pipe(Effect.mapError(outboundCause))
								} else if (
									c.kind === 'reply' ||
									c.kind === 'resolve' ||
									c.kind === 'read'
								) {
									const thread = yield* durableObject(
										'files.commentLedger.command.get',
										() => tx.get<FileThread>(`thread:${c.threadId}`),
									).pipe(Effect.mapError(outboundCause))
									if (!thread)
										return yield* Effect.fail(
											new Error('Discussion not found.'),
										)
									if (c.kind === 'reply') {
										if (
											yield* durableObject(
												'files.commentLedger.command.get',
												() => tx.get(`comment-index:${c.commentId}`),
											).pipe(Effect.mapError(outboundCause))
										)
											return yield* Effect.fail(
												new Error('Comment already exists.'),
											)
										const comment: FileComment = {
											id: c.commentId,
											threadId: c.threadId,
											body: c.body,
											author: actor,
											createdAt: now,
											editedAt: null,
											deletedAt: null,
											version: 0,
										}
										yield* durableObject(
											'files.commentLedger.command.put',
											() =>
												tx.put({
													[`comment:${thread.id}:${comment.id}`]: comment,
													[`comment-index:${comment.id}`]: thread.id,
													[`comment-order:${thread.id}:${comment.createdAt}:${comment.id}`]:
														comment.id,
													[`participant:${thread.id}:${actor.id}`]: true,
												}),
										).pipe(Effect.mapError(outboundCause))
									} else if (c.kind === 'resolve') {
										if (thread.version !== c.expectedVersion)
											return yield* Effect.fail(
												new Error('Discussion changed. Refresh and try again.'),
											)
										yield* durableObject(
											'files.commentLedger.command.put',
											() =>
												tx.put(`thread:${thread.id}`, {
													...thread,
													resolvedAt: c.resolved ? now : null,
													resolvedBy: c.resolved ? actor : null,
													version: thread.version + 1,
												}),
										).pipe(Effect.mapError(outboundCause))
									} else {
										const lastRead =
											(yield* durableObject(
												'files.commentLedger.command.get',
												() =>
													tx.get<number>(
														`comment-read:${actor.id}:${thread.id}`,
													),
											).pipe(Effect.mapError(outboundCause))) ?? 0
										yield* durableObject(
											'files.commentLedger.command.put',
											() =>
												tx.put(
													`comment-read:${actor.id}:${thread.id}`,
													Math.max(
														Math.min(c.sequence, nextSequence - 1),
														lastRead,
													),
												),
										).pipe(Effect.mapError(outboundCause))
									}
								} else {
									const threadId = yield* durableObject(
										'files.commentLedger.command.get',
										() => tx.get<string>(`comment-index:${c.commentId}`),
									).pipe(Effect.mapError(outboundCause))
									const comment = threadId
										? yield* durableObject(
												'files.commentLedger.command.get',
												() =>
													tx.get<FileComment>(
														`comment:${threadId}:${c.commentId}`,
													),
											).pipe(Effect.mapError(outboundCause))
										: undefined
									if (!comment)
										return yield* Effect.fail(new Error('Comment not found.'))
									if (comment.deletedAt)
										return yield* Effect.fail(new Error('Comment was removed.'))
									if (
										comment.author.id !== actor.id &&
										!(c.kind === 'remove' && access.manage)
									)
										return yield* Effect.fail(
											new Error('Only the author can edit this comment.'),
										)
									if (comment.version !== c.expectedVersion)
										return yield* Effect.fail(
											new Error('Comment changed. Refresh and try again.'),
										)
									yield* durableObject('files.commentLedger.command.put', () =>
										tx.put(`comment:${threadId}:${comment.id}`, {
											...comment,
											body: c.kind === 'edit' ? c.body : '',
											editedAt: c.kind === 'edit' ? now : comment.editedAt,
											deletedAt: c.kind === 'remove' ? now : null,
											version: comment.version + 1,
										}),
									).pipe(Effect.mapError(outboundCause))
								}
								const changedThreadId =
									'threadId' in c
										? c.threadId
										: yield* durableObject(
												'files.commentLedger.command.get',
												() => tx.get<string>(`comment-index:${c.commentId}`),
											).pipe(Effect.mapError(outboundCause))
								const changedThread = changedThreadId
									? yield* durableObject(
											'files.commentLedger.command.get',
											() => tx.get<FileThread>(`thread:${changedThreadId}`),
										).pipe(Effect.mapError(outboundCause))
									: undefined
								const changedComment =
									'commentId' in c && changedThreadId
										? yield* durableObject(
												'files.commentLedger.command.get',
												() =>
													tx.get<FileComment>(
														`comment:${changedThreadId}:${c.commentId}`,
													),
											).pipe(Effect.mapError(outboundCause))
										: undefined
								yield* durableObject('files.commentLedger.command.put', () =>
									tx.put({
										[`comment-receipt:${c.operationId}`]: {
											thread: changedThread,
											comment: changedComment,
											fingerprint,
											sequence: nextSequence,
										},
										...(c.kind === 'read'
											? {}
											: {
													[`notification-outbox:${c.operationId}`]: {
														id: c.operationId,
														fileId,
														actor,
														command: c,
														createdAt: now,
														sequence: nextSequence,
													},
												}),
										sequence: nextSequence,
									}),
								).pipe(Effect.mapError(outboundCause))
								return {
									sequence: nextSequence,
									replayed: false,
									thread: changedThread,
									comment: changedComment,
								}
							}),
						),
					),
			).pipe(Effect.mapError(outboundCause))
		}).pipe(Effect.withSpan('files.commentLedger.command'))
	}
}
