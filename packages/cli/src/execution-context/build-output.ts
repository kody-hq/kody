import { stripVTControlCharacters } from 'node:util'
import { redactKodyCredentials } from '@kody-internal/shared/api-token-format.ts'
import {
	ecpBuildLogLineLimit,
	ecpBuildLogMaxChars,
	ecpBuildLogMaxLines,
	type EcpPublishBuildSource,
	type BuildUploadProgress,
} from '@kody-internal/shared/execution-context-protocol/index.ts'

export type BuilderLine = (line: string, upload?: BuildUploadProgress) => void
export function uploadedMessage({ done, total, unit }: BuildUploadProgress) {
	const name = unit ?? 'chunk'
	return total
		? 'Uploaded ' +
				done +
				' of ' +
				total +
				' ' +
				name +
				(total === 1 ? '.' : 's.')
		: 'Reusing all uploaded ' + name + 's.'
}

export type SendBuildLog = (
	runId: string,
	offset: number,
	lines: Array<string>,
	upload?: BuildUploadProgress,
) => void

/** Keep only the bounded, redacted transcript until Kody acks the result.
 * A replacement socket replays it from zero. The session knows its offset. */
export function contextBuildOutput(
	runId: string,
	source: EcpPublishBuildSource,
	send: SendBuildLog,
) {
	const password = source.clone.token.split('?expires=')[0] ?? ''
	return builderTranscript(
		[
			source.clone.token,
			password,
			source.upload.ticket,
			Buffer.from('x:' + password).toString('base64'),
		],
		(offset, lines, upload) => send(runId, offset, lines, upload),
	)
}

export function builderTranscript(
	credentials: Array<string>,
	send: (
		offset: number,
		lines: Array<string>,
		upload?: BuildUploadProgress,
	) => void,
) {
	const secrets = [
		...new Set(
			credentials
				.filter(Boolean)
				.flatMap((value) => [
					value,
					encodeURIComponent(value),
					Buffer.from(value).toString('base64'),
				]),
		),
	]
	const lines: Array<string> = []
	let lastUpload: { at: number; progress: BuildUploadProgress } | undefined
	let offset = 0
	let chars = 0
	let timer: ReturnType<typeof setTimeout> | undefined
	let closed = false
	let limited = false
	// A noisy install must leave room for both transfers and the last
	// diagnostics on failure. Keep at most one update per 5% per transfer.
	const steps = 20
	const reserved = 2 * (steps + 1)
	const lastStep = { asset: -1, chunk: -1 }
	const tail: Array<string> = []
	const tailLimit = 24
	const tailChars = 16 * 1024
	let tailSize = 0
	const flush = () => {
		clearTimeout(timer)
		timer = undefined
		if (offset === lines.length) return
		// Replay all lines but only the latest progress count. Reconnecting
		// during a long upload takes at most three signed frames.
		if (lastUpload && lastUpload.at >= offset) {
			const { at, progress } = lastUpload
			if (offset < at) send(offset, lines.slice(offset, at))
			send(at, [lines[at]!], progress)
			offset = at + 1
		}
		if (offset < lines.length) send(offset, lines.slice(offset))
		offset = lines.length
	}
	const limit =
		'[warn] Builder output limit reached. Some console lines were omitted.'
	return {
		line(value: string, upload?: BuildUploadProgress) {
			if (closed) return
			let text = stripVTControlCharacters(value)
			for (const secret of secrets) text = text.replaceAll(secret, '[redacted]')
			text = redactKodyCredentials(text)
			if (text.length > ecpBuildLogLineLimit)
				text = '[warn] Oversized builder log entry omitted.'
			if (
				!limited &&
				(lines.length >= ecpBuildLogMaxLines - reserved - tailLimit - 2 ||
					chars + text.length + limit.length + reserved * 80 + tailChars + 80 >
						ecpBuildLogMaxChars)
			) {
				limited = true
				lines.push(limit)
				flush()
			}
			if (limited && !upload) {
				tail.push(text)
				tailSize += text.length
				while (tail.length > tailLimit || tailSize > tailChars)
					tailSize -= tail.shift()!.length
				return
			}
			if (upload) {
				if (limited) {
					const step = upload.total
						? Math.floor((steps * upload.done) / upload.total)
						: steps
					const unit = upload.unit ?? 'chunk'
					if (step <= lastStep[unit]) return
					lastStep[unit] = step
					text = uploadedMessage(upload)
					// An upload supersedes output from the previous, successful step.
					tail.length = 0
					tailSize = 0
				}
				lastUpload = { at: lines.length, progress: upload }
			}
			lines.push(text)
			chars += text.length
			if (upload) return flush()
			// Coalesce compiler bursts well below the context frame budget.
			timer ??= setTimeout(flush, 200)
		},
		finish(failed = false) {
			if (closed) return
			closed = true
			if (failed && tail.length)
				lines.push('[error] Builder failed. Final output follows.', ...tail)
			tail.length = 0
			flush()
		},
		replay() {
			offset = 0
			flush()
		},
	}
}
