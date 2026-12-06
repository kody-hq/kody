export const kvValueMaxBytes = 25 * 1024 * 1024
export const kvChunkMaxBytes = 20 * 1024 * 1024

export async function putKvChunks(input: {
	kv: KVNamespace
	bytes: Uint8Array
	chunkKey: (index: number) => string
	options?: KVNamespacePutOptions
}) {
	const count = Math.max(1, Math.ceil(input.bytes.byteLength / kvChunkMaxBytes))
	for (let index = 0; index < count; index += 1) {
		const chunk = input.bytes.slice(
			index * kvChunkMaxBytes,
			(index + 1) * kvChunkMaxBytes,
		)
		await input.kv.put(input.chunkKey(index), chunk.buffer, input.options)
	}
}
