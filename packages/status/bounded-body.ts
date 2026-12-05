export async function readBoundedBody(request: Request, limitBytes: number) {
	if (Number(request.headers.get('Content-Length')) > limitBytes) return null
	const reader = request.body?.getReader()
	if (!reader) return new Uint8Array()
	const parts: Array<Uint8Array<ArrayBuffer>> = []
	let size = 0
	try {
		while (true) {
			const chunk = await reader.read()
			if (chunk.done) break
			if (size + chunk.value.byteLength > limitBytes) {
				void reader.cancel().catch(() => {})
				return null
			}
			size += chunk.value.byteLength
			parts.push(new Uint8Array(chunk.value))
		}
	} finally {
		reader.releaseLock()
	}
	const bytes = new Uint8Array(size)
	let offset = 0
	for (const part of parts) {
		bytes.set(part, offset)
		offset += part.byteLength
	}
	return bytes
}
