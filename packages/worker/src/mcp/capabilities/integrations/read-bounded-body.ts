export class BoundedBodyTooLargeError extends Error {
	constructor(maxBytes: number) {
		super(`response exceeds ${maxBytes} bytes`)
		this.name = 'BoundedBodyTooLargeError'
	}
}

function parseContentLength(response: Response): number | null {
	const header = response.headers.get('Content-Length')
	if (header == null) {
		return null
	}
	const length = Number(header)
	if (!Number.isFinite(length) || length < 0) {
		return null
	}
	return length
}

export async function readBoundedBodyBytes(
	response: Response,
	maxBytes: number,
	signal?: AbortSignal,
): Promise<Uint8Array> {
	if (signal?.aborted) {
		// Cancellation is cleanup; the read throws the abort reason.
		void response.body?.cancel(signal.reason).catch(() => {})
		signal.throwIfAborted()
	}
	const contentLength = parseContentLength(response)
	if (contentLength != null && contentLength > maxBytes) {
		throw new BoundedBodyTooLargeError(maxBytes)
	}

	if (response.body == null) {
		const bytes = new Uint8Array(await response.arrayBuffer())
		if (bytes.byteLength > maxBytes) {
			throw new BoundedBodyTooLargeError(maxBytes)
		}
		return bytes
	}

	const reader = response.body.getReader()
	const cancelOnAbort = () => {
		// Cancellation is cleanup; the read throws the abort reason.
		void reader.cancel(signal?.reason).catch(() => {})
	}
	signal?.addEventListener('abort', cancelOnAbort, { once: true })
	const chunks: Array<Uint8Array> = []
	let totalBytes = 0
	try {
		for (;;) {
			const { done, value } = await reader.read()
			signal?.throwIfAborted()
			if (done) break
			totalBytes += value.byteLength
			if (totalBytes > maxBytes) throw new BoundedBodyTooLargeError(maxBytes)
			if (value.byteLength > 0) chunks.push(value)
		}
	} catch (error) {
		// A failed cancel only means the upstream is already gone.
		if (!signal?.aborted) void reader.cancel().catch(() => {})
		throw error
	} finally {
		signal?.removeEventListener('abort', cancelOnAbort)
		reader.releaseLock()
	}

	if (chunks.length === 1) return chunks[0]!
	const bytes = new Uint8Array(totalBytes)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return bytes
}

export async function readBoundedBody(
	response: Response,
	maxBytes: number,
	signal?: AbortSignal,
): Promise<string> {
	return new TextDecoder().decode(
		await readBoundedBodyBytes(response, maxBytes, signal),
	)
}
