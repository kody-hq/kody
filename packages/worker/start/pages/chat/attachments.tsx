/** @jsxImportSource @emotion/react */
import {
	useCallback,
	useRef,
	useState,
	useImperativeHandle,
	type Ref,
} from 'react'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { detectFileMediaType } from '#universal/file-viewers.ts'
import { chatChunkBytes, chatUploadInput } from '#universal/chat-protocol.ts'
import type { ChatAttachment, ChatRoomSummary } from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { Dialog, DialogActions } from '../../components/dialog.tsx'
import { FileGlyph } from '../../components/file-glyph.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { useResourceLifetime } from '../../lib/primitives.ts'
import { performChatAction } from './session.ts'
import { clipped, muted } from './shared.tsx'

export type LocalFile = { file: File; id: string }

function mediaType(file: File) {
	const type = detectFileMediaType(file.name, file.type.split(';')[0] ?? '')
	return (
		chatUploadInput.shape.media_type.safeParse(type).data ??
		'application/octet-stream'
	)
}

export async function uploadChatFile(
	orgSlug: string,
	roomId: string,
	{ file, id }: LocalFile,
	progress: (bytes: number) => void,
	signal: AbortSignal,
	start = 0,
) {
	const media_type = mediaType(file)
	// A zero-byte file still has one final, empty chunk.
	for (let offset = start; offset <= file.size; offset += chatChunkBytes) {
		signal.throwIfAborted()
		const end = Math.min(offset + chatChunkBytes, file.size)
		const bytes = await file.slice(offset, end).arrayBuffer()
		signal.throwIfAborted()
		const final = end === file.size
		const result = await performChatAction(orgSlug, {
			type: 'upload',
			room_id: roomId,
			upload_id: id,
			name: file.name,
			media_type,
			content: bytesToBase64(new Uint8Array(bytes)),
			offset,
			final,
		})
		if (
			!('id' in result) ||
			result.id !== id ||
			result.nextOffset !== end ||
			result.complete !== final
		)
			throw new Error('The upload was interrupted. Try sending the file again.')
		progress(end)
		if (final) return result.id
	}
	throw new Error(
		'The upload could not resume. Remove the file and attach it again.',
	)
}

function formatSize(bytes: number) {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// Removing a player after access changes must also stop its network activity.
export function bindChatPlayer(node: HTMLMediaElement | null) {
	if (!node) return
	return () => {
		node.pause()
		// React can reattach the same element during a Strict Mode check.
		queueMicrotask(() => {
			if (node.isConnected) return
			node.removeAttribute('src')
			node.load()
		})
	}
}

const previewImage = /^image\/(png|jpeg|gif|webp|avif)$/i

function Preview({
	src,
	type,
	name,
}: {
	src: string
	type: string
	name: string
}) {
	const [failed, setFailed] = useState(false)
	if (failed) return <span css={muted}>Preview unavailable</span>
	const layout = {
		display: 'block',
		maxHeight: 'min(40dvh, 360px)',
		maxWidth: '100%',
		borderRadius: radius.md,
	}
	if (previewImage.test(type))
		return (
			<img
				src={src}
				alt={name}
				loading="lazy"
				decoding="async"
				css={layout}
				onError={() => setFailed(true)}
			/>
		)
	if (type.startsWith('video/')) {
		return (
			// oxlint-disable-next-line jsx-a11y/media-has-caption -- User clips have no sidecar caption file.
			<video
				ref={bindChatPlayer}
				aria-label={name}
				src={src}
				preload="metadata"
				playsInline
				controls
				css={layout}
				onError={() => setFailed(true)}
			/>
		)
	}
	if (type.startsWith('audio/')) {
		return (
			// oxlint-disable-next-line jsx-a11y/media-has-caption -- User clips have no sidecar caption file.
			<audio
				ref={bindChatPlayer}
				aria-label={name}
				src={src}
				preload="none"
				controls
				css={{ maxWidth: '100%' }}
				onError={() => setFailed(true)}
			/>
		)
	}
	return null
}

export function Attachment({
	room,
	file,
}: {
	room: ChatRoomSummary
	file: ChatAttachment
}) {
	if (!room.actions.includes('download'))
		return (
			<Inline gap="xs" css={{ ...muted, overflowWrap: 'anywhere' }}>
				<FileGlyph name={file.name} mediaType={file.mediaType} />
				<bdi>{file.name}</bdi> · {formatSize(file.bytes)} · Download restricted
			</Inline>
		)
	const href = `/chat-assets/${encodeURIComponent(room.orgSlug)}/${encodeURIComponent(room.id)}/${encodeURIComponent(file.id)}`
	return (
		<Stack gap="xs" align="start">
			<Preview src={href} type={file.mediaType} name={file.name} />
			<Button
				href={href}
				download={file.name}
				variant="secondary"
				size="xs"
				title={file.name}
				aria-label={`Download ${file.name}`}
				css={{ maxWidth: '100%', minWidth: 0 }}
			>
				<FileGlyph name={file.name} mediaType={file.mediaType} />
				<bdi css={clipped}>{file.name}</bdi>
				<span css={{ fontWeight: 400, color: colors.textMuted }}>
					{formatSize(file.bytes)}
				</span>
			</Button>
		</Stack>
	)
}

export function DraftFile({
	file,
	remove,
	disabled,
}: {
	file: File
	remove: () => void
	disabled: boolean
}) {
	const [preview, setPreview] = useState(false)
	const type = mediaType(file)
	const image = previewImage.test(type)
	const canPreview =
		image || type.startsWith('audio/') || type.startsWith('video/')
	const [url, setUrl] = useState('')
	useResourceLifetime(() => {
		if (!canPreview) return () => {}
		const src = URL.createObjectURL(file)
		setUrl(src)
		return () => URL.revokeObjectURL(src)
	}, [file, canPreview])
	const close = () => setPreview(false)
	return (
		<Inline
			wrap={false}
			gap="xs"
			css={{
				maxWidth: 'min(100%, 20rem)',
				background: colors.background,
				padding: spacing.xs,
				borderRadius: radius.md,
				fontSize: typography.fontSize.xs,
			}}
		>
			{url ? (
				<Button
					type="button"
					variant="ghost"
					size="xs"
					aria-label={`Preview ${file.name}`}
					title={`Preview ${file.name}`}
					css={{ minWidth: 0 }}
					onClick={() => setPreview(true)}
				>
					{image ? (
						<img
							src={url}
							alt=""
							css={{
								width: 28,
								height: 28,
								objectFit: 'cover',
								borderRadius: radius.sm,
							}}
						/>
					) : (
						renderIcon('play')
					)}
					<bdi css={clipped}>{file.name}</bdi>
				</Button>
			) : (
				<>
					<FileGlyph name={file.name} mediaType={type} />
					<bdi title={file.name} css={clipped}>
						{file.name}
					</bdi>
				</>
			)}
			<span css={{ flexShrink: 0 }}>{formatSize(file.size)}</span>
			<Button
				type="button"
				iconOnly
				size="xs"
				variant="ghost"
				aria-label={`Remove ${file.name}`}
				onClick={remove}
				disabled={disabled}
			>
				{renderIcon('close')}
			</Button>
			{!import.meta.env.SSR && preview && url ? (
				<Dialog
					open
					title={<bdi css={{ overflowWrap: 'anywhere' }}>{file.name}</bdi>}
					onClose={close}
					dismissOnOutsideClick
				>
					<div css={{ display: 'flex', justifyContent: 'center' }}>
						<Preview src={url} type={type} name={file.name} />
					</div>
					<DialogActions>
						<Button type="button" variant="secondary" onClick={close}>
							Close
						</Button>
					</DialogActions>
				</Dialog>
			) : null}
		</Inline>
	)
}

type Capture = {
	stream?: MediaStream
	recorder?: MediaRecorder
	timer?: ReturnType<typeof setInterval>
}

function release(capture: Capture | null) {
	if (!capture) return
	clearInterval(capture.timer)
	const recorder = capture.recorder
	if (recorder && recorder.state !== 'inactive') recorder.stop()
	for (const track of capture.stream?.getTracks() ?? []) track.stop()
}

export function ClipRecorder({
	ref,
	active,
	onActive,
	onClip,
	onError,
}: {
	ref: Ref<(video: boolean) => void>
	active: boolean
	onActive: (active: boolean) => void
	onClip: (file: File) => void
	onError: (message: string) => void
}) {
	const current = useRef<Capture | null>(null)
	const [stream, setStream] = useState<MediaStream | null>(null)
	const [seconds, setSeconds] = useState(0)
	const preview = useCallback(
		(node: HTMLVideoElement | null) => {
			if (!node) return
			node.srcObject = stream
			return () => {
				node.srcObject = null
			}
		},
		[stream],
	)
	useResourceLifetime(
		() => () => {
			const capture = current.current
			current.current = null
			release(capture)
		},
		[],
	)

	function discard() {
		const capture = current.current
		current.current = null
		release(capture)
		setStream(null)
		onActive(false)
	}
	async function record(video: boolean) {
		if (import.meta.env.SSR || current.current) return
		if (
			!navigator.mediaDevices?.getUserMedia ||
			typeof MediaRecorder === 'undefined'
		) {
			onError(
				'Recording is unavailable here. Attach an existing clip or use a browser with recording support.',
			)
			return
		}
		const capture: Capture = {}
		current.current = capture
		onActive(true)
		setSeconds(0)
		try {
			const source = await navigator.mediaDevices.getUserMedia({
				audio: true,
				video: video
					? {
							width: { ideal: 640 },
							height: { ideal: 480 },
							facingMode: 'user',
						}
					: false,
			})
			capture.stream = source
			if (current.current !== capture) {
				release(capture)
				return
			}
			const recorder = new MediaRecorder(
				source,
				video ? { videoBitsPerSecond: 1_000_000 } : undefined,
			)
			capture.recorder = recorder
			const chunks: Array<Blob> = []
			recorder.ondataavailable = (event) => {
				if (event.data.size) chunks.push(event.data)
			}
			recorder.onerror = () => {
				if (current.current !== capture) return
				discard()
				onError('Recording stopped unexpectedly. Try again or attach a file.')
			}
			recorder.onstop = () => {
				if (current.current !== capture) return
				discard()
				if (!chunks.length) {
					onError('Nothing was recorded. Try a longer clip.')
					return
				}
				const type =
					(recorder.mimeType || chunks[0]?.type || '').split(';')[0] ||
					(video ? 'video/webm' : 'audio/webm')
				const extension = type === 'audio/mp4' ? 'm4a' : type.split('/')[1]
				onClip(
					new File(
						chunks,
						`${video ? 'video' : 'audio'}-${Date.now()}.${extension}`,
						{ type },
					),
				)
			}
			recorder.start()
			setStream(source)
			const start = performance.now()
			capture.timer = setInterval(() => {
				const elapsed = Math.floor((performance.now() - start) / 1000)
				setSeconds(elapsed)
				if (elapsed >= 60) release(capture)
			}, 1000)
		} catch {
			if (current.current !== capture) return
			discard()
			onError(
				`Check ${video ? 'camera and microphone' : 'microphone'} access in your browser, then try again.`,
			)
		}
	}

	useImperativeHandle(ref, () => (video) => void record(video))
	if (!active) return null
	return (
		<Inline>
			{stream?.getVideoTracks().length ? (
				<video
					muted
					autoPlay
					playsInline
					aria-label="Camera preview"
					ref={preview}
					css={{ width: 112, maxWidth: '100%', borderRadius: radius.md }}
				/>
			) : null}
			<span css={{ color: colors.danger, fontVariantNumeric: 'tabular-nums' }}>
				{stream ? `Recording ${seconds}s / 60s` : 'Waiting for permission…'}
			</span>
			{stream ? (
				<Button
					type="button"
					size="xs"
					variant="secondary"
					onClick={() => release(current.current)}
				>
					Stop recording
				</Button>
			) : null}
			<Button type="button" size="xs" variant="ghost" onClick={discard}>
				Discard
			</Button>
		</Inline>
	)
}
