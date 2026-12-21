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
): Promise<Uint8Array> {
	const contentLength = parseContentLength(response)
	if (contentLength != null && contentLength > maxBytes) {
		throw new BoundedBodyTooLargeError(maxBytes)
	}

	if (response.body == null) {
		const body = new Uint8Array(await response.arrayBuffer())
		if (body.byteLength > maxBytes) {
			throw new BoundedBodyTooLargeError(maxBytes)
		}
		return body
	}

	const reader = response.body.getReader()
	const chunks: Array<Uint8Array> = []
	let totalBytes = 0

	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) {
				break
			}
			if (value.byteLength === 0) {
				continue
			}

			totalBytes += value.byteLength
			if (totalBytes > maxBytes) {
				// A failed cancel only means the upstream is already gone.
				void reader.cancel().catch(() => {})
				throw new BoundedBodyTooLargeError(maxBytes)
			}

			chunks.push(value)
		}
	} catch (error) {
		if (error instanceof BoundedBodyTooLargeError) {
			throw error
		}
		// A failed cancel only means the upstream is already gone.
		void reader.cancel().catch(() => {})
		throw error
	}

	if (chunks.length === 0) {
		return new Uint8Array(0)
	}
	if (chunks.length === 1) {
		return chunks[0]!
	}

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
	const contentLength = parseContentLength(response)
	if (contentLength != null && contentLength > maxBytes) {
		throw new BoundedBodyTooLargeError(maxBytes)
	}

	if (response.body == null) {
		signal?.throwIfAborted()
		const body = await response.text()
		if (new TextEncoder().encode(body).byteLength > maxBytes) {
			throw new BoundedBodyTooLargeError(maxBytes)
		}
		return body
	}

	const reader = response.body.getReader()
	const cancelOnAbort = () => {
		// Cancellation is cleanup; the read throws the abort reason.
		void reader.cancel(signal?.reason).catch(() => {})
	}
	if (signal?.aborted) cancelOnAbort()
	else signal?.addEventListener('abort', cancelOnAbort, { once: true })
	const decoder = new TextDecoder()
	let body = ''
	let totalBytes = 0

	try {
		while (true) {
			const { done, value } = await reader.read()
			signal?.throwIfAborted()
			if (done) {
				break
			}
			if (value.byteLength === 0) {
				continue
			}

			totalBytes += value.byteLength
			if (totalBytes > maxBytes) {
				// A failed cancel only means the upstream is already gone.
				void reader.cancel().catch(() => {})
				throw new BoundedBodyTooLargeError(maxBytes)
			}

			body += decoder.decode(value, { stream: true })
		}

		body += decoder.decode()
		return body
	} catch (error) {
		if (error instanceof BoundedBodyTooLargeError) {
			throw error
		}
		// A failed cancel only means the upstream is already gone.
		void reader.cancel().catch(() => {})
		throw error
	} finally {
		signal?.removeEventListener('abort', cancelOnAbort)
		reader.releaseLock()
	}
}
