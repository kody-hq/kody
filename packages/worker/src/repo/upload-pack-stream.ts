/**
 * Every stateless reply to a depth request starts with the shallow list and
 * its flush. Artifacts omits both when the list is empty (a depth that
 * reaches past the root), and Git fails with "expected shallow/unshallow,
 * got NAK". Restore the flush when the reply opens with NAK or ACK.
 */
export function withShallowListFlush(upstream: Response) {
	// The first payload byte follows the four-byte pkt-line length.
	const payloadOffset = 4
	const held: Array<Uint8Array> = []
	let seen = 0
	const body = upstream.body?.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				if (seen > payloadOffset) {
					controller.enqueue(chunk)
					return
				}
				held.push(chunk)
				if (seen + chunk.byteLength > payloadOffset) {
					const first = String.fromCharCode(chunk[payloadOffset - seen]!)
					if (first === 'N' || first === 'A') {
						controller.enqueue(new TextEncoder().encode('0000'))
					}
					for (const part of held) controller.enqueue(part)
				}
				seen += chunk.byteLength
			},
			flush(controller) {
				if (seen <= payloadOffset) {
					for (const part of held) controller.enqueue(part)
				}
			},
		}),
	)
	const headers = new Headers(upstream.headers)
	headers.delete('content-length')
	return new Response(body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers,
	})
}

/**
 * A stateless depth discovery request expects just shallow/unshallow
 * pkt-lines and a flush. Artifacts can append NAK and the entire pack to
 * this first response. Git would read that NAK as the start of its next
 * RPC. Cut at the framed flush (never at "0000" within an oid), cancelling
 * the extra download. The subsequent have/done replies are independent.
 */
export function shallowDiscoveryResponse(upstream: Response, headers: Headers) {
	let header = ''
	let remaining = 0
	let passthrough = false
	const body = upstream.body?.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				let offset = 0
				while (!passthrough && offset < chunk.byteLength) {
					if (remaining > 0) {
						const take = Math.min(remaining, chunk.byteLength - offset)
						remaining -= take
						offset += take
						continue
					}
					header += String.fromCharCode(chunk[offset++]!)
					if (header.length < 4) continue
					if (header === '0000') {
						controller.enqueue(chunk.subarray(0, offset))
						controller.terminate()
						return
					}
					remaining = Number.parseInt(header, 16) - 4
					// Leave unexpected or invalid upstream responses to the client.
					passthrough = !/^[0-9a-fA-F]{4}$/.test(header) || remaining < 0
					header = ''
				}
				controller.enqueue(chunk)
			},
		}),
	)
	headers.delete('content-length')
	return new Response(body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers,
	})
}

export async function readStreamWithCap(
	stream: ReadableStream<Uint8Array> | null,
	cap: number,
	signal?: AbortSignal,
): Promise<
	| { kind: 'complete'; bytes: Uint8Array }
	| {
			kind: 'overflow'
			prefix: Uint8Array
			reader: ReadableStreamDefaultReader<Uint8Array>
	  }
> {
	signal?.throwIfAborted()
	if (!stream) return { kind: 'complete', bytes: new Uint8Array() }
	const reader = stream.getReader()
	const chunks: Array<Uint8Array> = []
	let size = 0
	const abort = () => {
		// Cancel releases a pending read, even when the producer stalls.
		void reader.cancel(signal?.reason).catch(() => {})
	}
	signal?.addEventListener('abort', abort, { once: true })
	try {
		for (;;) {
			const { done, value } = await reader.read()
			signal?.throwIfAborted()
			if (done) break
			if (!value || value.byteLength === 0) continue
			chunks.push(value)
			size += value.byteLength
			if (size > cap) {
				return { kind: 'overflow', prefix: concatChunks(chunks, size), reader }
			}
		}
		return { kind: 'complete', bytes: concatChunks(chunks, size) }
	} finally {
		signal?.removeEventListener('abort', abort)
	}
}

function concatChunks(chunks: Array<Uint8Array>, size: number) {
	const bytes = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return bytes
}

export function streamPrefixThenReader(
	prefix: Uint8Array,
	reader: ReadableStreamDefaultReader<Uint8Array>,
) {
	let sentPrefix = false
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (!sentPrefix) {
				sentPrefix = true
				if (prefix.byteLength > 0) controller.enqueue(prefix)
				return
			}
			const { done, value } = await reader.read()
			if (done) {
				controller.close()
				return
			}
			if (value && value.byteLength > 0) controller.enqueue(value)
		},
		cancel(reason) {
			return reader.cancel(reason)
		},
	})
}
