export type RequestBodyUpTo =
	| { ok: true; bytes: Uint8Array }
	| { ok: false; byteLength: number }

export class RequestBodyClientDisconnectedError extends Error {
	readonly status = 499
	readonly code = 'client_disconnected'

	constructor(cause: TypeError) {
		super('The client disconnected while sending the request body.', { cause })
		this.name = 'RequestBodyClientDisconnectedError'
	}
}

/**
 * Refuses a declared `Content-Length` over `maxBytes` before reading.
 * Otherwise counts each chunk and cancels without retaining the chunk that
 * crosses the cap. The size failure reports the declared or counted length.
 * A client disconnect during a read throws RequestBodyClientDisconnectedError.
 */
export async function readRequestBodyUpTo(
	request: Request,
	maxBytes: number,
): Promise<RequestBodyUpTo> {
	const declaredLength = Number(request.headers.get('Content-Length') ?? '')
	if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
		return { ok: false, byteLength: declaredLength }
	}
	if (!request.body) return { ok: true, bytes: new Uint8Array() }

	const reader = request.body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			if (!value || value.byteLength === 0) continue
			total += value.byteLength
			if (total > maxBytes) {
				// Cancel is best-effort cleanup; the size result is already decided.
				void reader.cancel().catch(() => {})
				return { ok: false, byteLength: total }
			}
			chunks.push(value)
		}
	} catch (error) {
		// Cancel is best-effort cleanup; keep the original failure.
		void reader.cancel().catch(() => {})
		if (
			error instanceof TypeError &&
			error.message ===
				"Can't read from request stream because client disconnected."
		) {
			throw new RequestBodyClientDisconnectedError(error)
		}
		throw error
	}

	if (chunks.length === 1) return { ok: true, bytes: chunks[0]! }
	const bytes = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return { ok: true, bytes }
}
