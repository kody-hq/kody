/**
 * In-memory `KVNamespace` for node tests that exercise `list` pagination.
 * Keys are listed in sorted order like the real binding. A cursor resumes
 * after the last key it returned, so deleting a listed page (the provider's
 * revoke loop) does not skip the next one.
 */
export function createMemoryKvNamespace(initial?: Record<string, string>) {
	const store = new Map<string, string | Uint8Array<ArrayBuffer>>(
		Object.entries(initial ?? {}),
	)
	const defaultListLimit = 1000
	const namespace = {
		async get(
			key: string | Array<string>,
			options?: string | { type?: string },
		): Promise<unknown> {
			// A bulk read: one call, a Map with null for each key not stored.
			if (Array.isArray(key)) {
				return new Map(
					await Promise.all(
						key.map(
							async (one) => [one, await namespace.get(one, options)] as const,
						),
					),
				)
			}
			const raw = store.get(key)
			if (raw === undefined) return null
			const type = typeof options === 'string' ? options : options?.type
			if (type === 'stream') return new Response(raw).body
			if (type === 'arrayBuffer') {
				const bytes =
					typeof raw === 'string' ? new TextEncoder().encode(raw) : raw
				return bytes.slice().buffer
			}
			const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw)
			return type === 'json' ? JSON.parse(text) : text
		},
		async put(
			key: string,
			value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
		) {
			store.set(
				key,
				typeof value === 'string'
					? value
					: value instanceof ReadableStream
						? new Uint8Array(await new Response(value).arrayBuffer())
						: ArrayBuffer.isView(value)
							? new Uint8Array(
									value.buffer,
									value.byteOffset,
									value.byteLength,
								).slice()
							: new Uint8Array(value).slice(),
			)
		},
		async delete(key: string) {
			store.delete(key)
		},
		async list(options?: {
			prefix?: string | null
			cursor?: string | null
			limit?: number
		}) {
			const prefix = options?.prefix ?? ''
			const after = options?.cursor
				? Buffer.from(options.cursor, 'base64url').toString()
				: undefined
			const matching = [...store.keys()]
				.filter((key) => key.startsWith(prefix))
				.filter((key) => after === undefined || key > after)
				.sort()
			const limit = options?.limit ?? defaultListLimit
			const page = matching.slice(0, limit)
			const lastKey = page.at(-1)
			const keys = page.map((name) => ({ name }))
			return lastKey !== undefined && page.length < matching.length
				? {
						keys,
						list_complete: false as const,
						cursor: Buffer.from(lastKey).toString('base64url'),
					}
				: { keys, list_complete: true as const, cacheStatus: null }
		},
	}
	return { kv: namespace as unknown as KVNamespace, store }
}
