/** @jsxImportSource @emotion/react */
import { stackCss } from './layout.tsx'
import { Button } from './button.tsx'
import {
	createContext,
	useContext,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from 'react'
import { useResourceLifetime } from '../lib/primitives.ts'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { invalidatePageResources } from '../page-invalidation-cache.ts'
import {
	discardManagedUpload,
	uploadManagedFile,
	UploadError,
} from './managed-file-upload.ts'
import { managedUploadLimit } from '#universal/file-uploads.ts'
import {
	fileStorageQuotaError,
	fileStorageQuotaNotice,
} from '#universal/file-storage.ts'
import { saveFile } from '#start/server/files'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { detectFileMediaType } from '#universal/file-viewers.ts'
import { fileMediaTypeSchema, textFileByteLimit } from '#universal/files.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { uploadFetch } from './upload-fetch.ts'
import { renderIcon } from './icon.tsx'
import { LoadingIndicator } from './loading-indicator.tsx'

import { FileStorageSettings } from '../pages/lazy-file-storage-settings.tsx'

type Status =
	| 'queued'
	| 'preparing'
	| 'uploading'
	| 'saving'
	| 'complete'
	| 'failed'
	| 'canceled'
export type UploadJob = {
	canManageStorage?: boolean
	id: string
	writeId: string
	actorKey: string | null
	org: string
	parentId?: string
	destination: string
	embed: boolean
	file?: File
	name: string
	size: number
	status: Status
	progress: number
	error?: string
}
type Destination = {
	canManageStorage?: boolean
	actorKey: string | null
	org: string
	parentId?: string
	destination: string
	embed?: boolean
}
const Context = createContext<{
	jobs: Array<UploadJob>
	enqueue: (files: Array<File>, destination: Destination) => void
	consumeEmbeds: (ids: Array<string>) => void
} | null>(null)
export function useWorkspaceUploads() {
	const value = useContext(Context)
	if (!value) throw new Error('Upload provider missing')
	return value
}
const activeStatus = (status: Status) =>
	['queued', 'preparing', 'uploading', 'saving'].includes(status)
export function WorkspaceUploads({
	children,
	previewJobs,
}: {
	children?: ReactNode
	previewJobs?: Array<UploadJob>
}) {
	const [open, setOpen] = useState(true)
	const [storageOrg, setStorageOrg] = useState<string>()
	const router = useRouter()
	const query = useQueryClient()
	const [queue] = useState(() =>
		createUploadQueue(({ actorKey, org }) => {
			void invalidatePageResources(
				query,
				actorKey,
				['loadFilesPage', 'readFilesBatch'],
				'active',
				{ orgSlug: org },
			)
		}),
	)
	const queuedJobs = useSyncExternalStore(
		queue.subscribe,
		queue.read,
		queue.read,
	)
	const [preview, setPreview] = useState(previewJobs)
	const jobs = preview ?? queuedJobs
	const setJobs = preview ? setPreviewJobs : queue.update
	function setPreviewJobs(
		change: (jobs: Array<UploadJob>) => Array<UploadJob>,
	) {
		setPreview((previous) => previous && change(previous))
	}
	const patch = preview ? patchPreview : queue.patch
	function patchPreview(id: string, changes: Partial<UploadJob>) {
		setPreviewJobs((items) =>
			items.map((job) => (job.id === id ? { ...job, ...changes } : job)),
		)
	}
	useResourceLifetime(() => {
		queue.resume()
		return queue.stop
	}, [queue])
	const running = jobs.filter((job) => activeStatus(job.status)).length
	const failed = jobs.filter((job) => job.status === 'failed').length
	const complete = jobs.filter((job) => job.status === 'complete').length
	const canClear = jobs.some(
		(job) =>
			job.status === 'canceled' ||
			job.status === 'failed' ||
			(job.status === 'complete' && !job.embed),
	)
	const title = running
		? `${running} uploading`
		: failed
			? `${failed} upload${failed === 1 ? '' : 's'} failed`
			: complete
				? 'Uploads complete'
				: 'Uploads canceled'
	function clearFinished() {
		for (const job of jobs)
			if (
				job.status === 'failed' &&
				job.file &&
				!preview &&
				job.size > textFileByteLimit &&
				job.size <= managedUploadLimit
			)
				void discardManagedUpload(
					job.org,
					uploadSpec(job, detectUploadType(job)),
				)
		setJobs((items) =>
			items.filter(
				(job) =>
					activeStatus(job.status) || (job.status === 'complete' && job.embed),
			),
		)
	}

	const cancel = (id: string) => {
		queue.abort(id)
		patch(id, { status: 'canceled' })
	}
	return (
		<Context
			value={{
				jobs,
				enqueue: (files, destination) => {
					setOpen(true)
					setJobs((items) => [
						...items,
						...files.map((file) => ({
							id: crypto.randomUUID(),
							writeId: crypto.randomUUID(),
							actorKey: destination.actorKey,
							org: destination.org,
							canManageStorage: destination.canManageStorage,
							parentId: destination.parentId,
							destination: destination.destination,
							embed: !!destination.embed,
							file,
							name: file.name,
							size: file.size,
							status: 'queued' as const,
							progress: 0,
						})),
					])
				},
				consumeEmbeds: (ids) =>
					setJobs((items) =>
						items.map((job) =>
							ids.includes(job.id) ? { ...job, embed: false } : job,
						),
					),
			}}
		>
			{children}
			{storageOrg && (
				<FileStorageSettings
					orgSlug={storageOrg}
					onClose={() => setStorageOrg(undefined)}
				/>
			)}
			{!!jobs.length && (
				<section
					aria-label="Uploads"
					css={{
						position: preview ? 'relative' : 'fixed',
						right: preview ? undefined : 16,
						bottom: preview
							? undefined
							: 'max(16px, env(safe-area-inset-bottom))',
						width: 'min(360px, calc(100vw - 32px))',
						zIndex: 80,
						background: colors.surface,
						border: `1px solid ${colors.border}`,
						borderRadius: 10,
						boxShadow: '0 4px 24px #00000012',
						overflow: 'hidden',
						fontSize: 12,
						color: colors.text,
					}}
				>
					<div
						css={{
							display: 'flex',
							alignItems: 'center',
							gap: spacing.sm,
							padding: `${spacing.sm} ${spacing.sm}`,
						}}
					>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							css={{ flex: 1, justifyContent: 'space-between' }}
							aria-label={open ? 'Minimize uploads' : 'Show uploads'}
							aria-expanded={open}
							onClick={() => setOpen(!open)}
						>
							<span role="status">{title}</span>
							{renderIcon(open ? 'chevron-down' : 'chevron-up', {
								size: '16px',
							})}
						</Button>
						{!running && canClear && (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								onClick={clearFinished}
							>
								Clear
							</Button>
						)}
					</div>
					{open && (
						<div
							css={{
								maxHeight: 'min(320px, 50dvh)',
								overflow: 'auto',
								borderTop: `1px solid ${colors.borderSubtle}`,
							}}
						>
							{jobs.map((job) => (
								<div
									key={job.id}
									css={{
										...stackCss('xs'),
										padding: `${spacing.sm} ${spacing.md}`,
										'& + &': { borderTop: `1px solid ${colors.borderSubtle}` },
									}}
								>
									<div
										css={{
											display: 'flex',
											gap: spacing.sm,
											alignItems: 'center',
										}}
									>
										<div css={{ minWidth: 0, flex: 1 }}>
											<div
												css={{
													overflow: 'hidden',
													textOverflow: 'ellipsis',
													whiteSpace: 'nowrap',
													fontWeight: 550,
												}}
												title={job.name}
											>
												{job.name}
											</div>
											<div css={{ fontSize: 11, color: colors.textMuted }}>
												{job.destination} ·{' '}
												{job.status === 'uploading'
													? `${Math.round(job.progress * 100)}%`
													: job.status === 'failed'
														? 'Failed'
														: job.status === 'complete'
															? 'Uploaded'
															: job.status === 'preparing'
																? 'Preparing'
																: job.status === 'saving'
																	? 'Saving'
																	: job.status === 'canceled'
																		? 'Canceled'
																		: 'Queued'}
											</div>
										</div>
										{['preparing', 'saving'].includes(job.status) && (
											<LoadingIndicator
												inline
												label={
													job.status === 'saving'
														? 'Saving upload'
														: 'Preparing upload'
												}
											/>
										)}
										{activeStatus(job.status) && (
											<Button
												variant="ghost"
												size="sm"
												iconOnly
												aria-label={`Cancel ${job.name}`}
												title="Cancel"
												onClick={() => cancel(job.id)}
											>
												{renderIcon('close', { size: '14px' })}
											</Button>
										)}
										{job.status === 'failed' &&
											job.file &&
											job.size <= managedUploadLimit && (
												<Button
													variant="ghost"
													size="xs"
													onClick={() =>
														patch(job.id, {
															status: 'queued',
															progress: 0,
															error: undefined,
														})
													}
												>
													Retry
												</Button>
											)}
										{job.status === 'complete' && (
											<Button
												reloadDocument
												variant="ghost"
												size="xs"

												href={`/@${job.org}/-/files?file=${job.id}`}
												onClick={(event) => {
													if (
														event.button === 0 &&
														!event.metaKey &&
														!event.ctrlKey &&
														!event.shiftKey &&
														!event.altKey
													) {
														event.preventDefault()
														void router.navigate({
															href: `/@${job.org}/-/files?file=${job.id}`,
														})
													}
												}}
											>
												Open
											</Button>
										)}
									</div>
									{job.status === 'failed' && job.error && (
										<p
											css={{
												margin: 0,
												color: colors.danger,
												overflowWrap: 'anywhere',
											}}
										>
											{job.error === fileStorageQuotaError
												? fileStorageQuotaNotice
												: job.error}
											{job.error === fileStorageQuotaError &&
												(job.canManageStorage ? (
													<>
														{' '}
														<Button
															type="button"
															size="xs"
															variant="ghost"
															onClick={() => setStorageOrg(job.org)}
														>
															Manage storage
														</Button>
													</>
												) : (
													' Ask a workspace owner for more space.'
												))}
										</p>
									)}
									{job.status === 'uploading' && (
										<progress
											aria-label={`Uploading ${job.name}`}
											value={job.progress}
											max={1}
											css={{
												width: '100%',
												height: 4,
												accentColor: colors.primary,
											}}
										/>
									)}
								</div>
							))}
						</div>
					)}
				</section>
			)}
		</Context>
	)
}

function detectUploadType(job: UploadJob) {
	const mime = fileMediaTypeSchema.safeParse(job.file?.type)
	return detectFileMediaType(
		job.name,
		mime.success ? mime.data : 'application/octet-stream',
	)
}

function uploadSpec(job: UploadJob, type: ReturnType<typeof detectUploadType>) {
	return {
		fileId: job.id,
		writeId: job.writeId,
		bytes: job.size,
		target: {
			kind: 'create' as const,
			name: job.name,
			parentId: job.parentId,
			mediaType: type,
		},
	}
}

/** Runs at most two uploads at a time and starts the next as each settles. */
function createUploadQueue(onUploaded: (job: UploadJob) => void) {
	let jobs: Array<UploadJob> = []
	let scheduled = false
	let stopped = false
	const listeners = new Set<() => void>()
	const active = new Map<string, AbortController>()
	let warning = false
	const warn = (event: BeforeUnloadEvent) => event.preventDefault()
	function set(next: Array<UploadJob>) {
		jobs = next
		const running = !stopped && jobs.some((job) => activeStatus(job.status))
		if (running !== warning) {
			warning = running
			if (running) window.addEventListener('beforeunload', warn)
			else window.removeEventListener('beforeunload', warn)
		}
		for (const listener of listeners) listener()
		if (scheduled) return
		scheduled = true
		queueMicrotask(() => {
			scheduled = false
			pump()
		})
	}
	function patch(id: string, changes: Partial<UploadJob>) {
		set(jobs.map((job) => (job.id === id ? { ...job, ...changes } : job)))
	}
	function pump() {
		if (stopped) return
		for (const job of jobs) {
			if (active.size >= 2) break
			if (job.status !== 'queued' || active.has(job.id)) continue
			const controller = new AbortController()
			active.set(job.id, controller)
			patch(job.id, { status: 'preparing', error: undefined })
			void (async () => {
				try {
					if (!job.file) throw new UploadError('Choose this file again.')
					if (job.size > managedUploadLimit)
						throw new UploadError('Choose a file up to 5 GB.')
					const type = detectUploadType(job)
					if (job.size > textFileByteLimit) {
						patch(job.id, { status: 'uploading' })
						const uploaded = await uploadManagedFile(
							job.org,
							uploadSpec(job, type),
							job.file,
							(fraction) => {
								if (!controller.signal.aborted)
									patch(job.id, {
										progress: fraction,
										status: fraction >= 1 ? 'saving' : 'uploading',
									})
							},
							controller.signal,
						)
						if (uploaded) {
							patch(job.id, {
								status: 'complete',
								progress: 1,
								file: undefined,
							})
							onUploaded(job)
							return
						}
					}
					const bytes = new Uint8Array(await job.file.arrayBuffer())
					controller.signal.throwIfAborted()
					let content: string | undefined
					if (
						bytes.byteLength <= textFileByteLimit &&
						(type.startsWith('text/') ||
							/\.(json|ya?ml|xml|[cm]?[jt]sx?|css)$/i.test(job.name))
					) {
						try {
							content = new TextDecoder('utf-8', {
								fatal: true,
								ignoreBOM: true,
							}).decode(bytes)
						} catch {
							/* Preserve original bytes. */
						}
					}
					patch(job.id, { status: 'uploading', progress: 0 })
					const result = await saveFile({
						data: {
							orgSlug: job.org,
							input: {
								file_id: job.id,
								write_id: job.writeId,
								name: job.name,
								parent_id: job.parentId,
								media_type: type,
								encoding: content === undefined ? 'base64' : 'utf8',
								content: content ?? bytesToBase64(bytes),
							},
						},
						signal: controller.signal,
						fetch: uploadFetch(
							(fraction) =>
								!controller.signal.aborted &&
								patch(job.id, {
									progress: fraction,
									status: fraction >= 1 ? 'saving' : 'uploading',
								}),
						),
					})
					if (!result.ok)
						throw new UploadError(
							'message' in result
								? result.message
								: 'Could not upload this file. Try again.',
						)
					patch(job.id, { status: 'complete', progress: 1, file: undefined })
					onUploaded(job)
				} catch (error) {
					patch(job.id, {
						status: controller.signal.aborted ? 'canceled' : 'failed',
						// Anything else is a network or browser error, whose own
						// message ("Failed to fetch") says nothing to the reader.
						error:
							error instanceof UploadError
								? error.message
								: 'Could not upload. Check your connection and try again.',
					})
				} finally {
					active.delete(job.id)
					set([...jobs])
				}
			})()
		}
	}
	return {
		subscribe(listener: () => void) {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
		read: () => jobs,
		update: (change: (items: Array<UploadJob>) => Array<UploadJob>) =>
			set(change(jobs)),
		patch,
		abort: (id: string) => active.get(id)?.abort(),
		resume() {
			stopped = false
			set(jobs)
		},
		stop() {
			stopped = true
			for (const controller of active.values()) controller.abort()
			set(jobs)
		},
	}
}
