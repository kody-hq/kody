import {
	bytesToLatin1String,
	latin1StringToBytes,
} from '#universal/package-file-media.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'

function bundleJsonStream(value: object) {
	return new Response(JSON.stringify(value)).body!
}

export async function readBundleJson<T>(stream: ReadableStream<Uint8Array>) {
	return (await new Response(stream).json()) as T
}

type BundleSnapshot = Record<string, Record<string, string> | undefined>

export function streamBundleSnapshot(snapshot: BundleSnapshot) {
	const binary: Array<ReadableStream<Uint8Array>> = []
	const refs = new Map<string, number>()
	const files = Object.fromEntries(
		Object.entries(snapshot).map(([name, files]) => [
			name,
			files &&
				Object.fromEntries(
					Object.entries(files).map(([path, content]) => {
						if (!path.toLowerCase().endsWith('.wasm')) return [path, content]
						let index = refs.get(content)
						if (index === undefined) {
							index = binary.length
							refs.set(content, index)
							let offset = 0
							binary.push(
								new ReadableStream<Uint8Array>({
									pull(controller) {
										const end = Math.min(offset + 65536, content.length)
										if (end > offset)
											controller.enqueue(
												latin1StringToBytes(content.slice(offset, end)),
											)
										offset = end
										if (offset === content.length) controller.close()
									},
								}),
							)
						}
						return [path, index]
					}),
				),
		]),
	)
	return { metadata: bundleJsonStream(files), binary }
}

export async function readBundleSnapshot<T extends BundleSnapshot>(
	payload: ReturnType<typeof streamBundleSnapshot>,
): Promise<T> {
	const files = await readBundleJson<
		Record<string, Record<string, string | number>>
	>(payload.metadata)
	const binary: Array<string> = []
	for (const stream of payload.binary) {
		let content = ''
		for await (const bytes of stream) content += bytesToLatin1String(bytes)
		binary.push(content)
	}
	return Object.fromEntries(
		Object.entries(files).map(([name, files]) => [
			name,
			Object.fromEntries(
				Object.entries(files).map(([path, value]) => {
					if (typeof value === 'string') return [path, value]
					const content = binary[value]
					if (content === undefined)
						throw new Error('Missing binary stream in compute snapshot.')
					return [path, content]
				}),
			),
		]),
	) as T
}

export function streamWorkerBundle<T extends { modules: WorkerLoaderModules }>(
	bundle: T,
) {
	const binary: Array<ReadableStream<Uint8Array>> = []
	function stream(bytes: ArrayBuffer | undefined) {
		if (!bytes) return undefined
		const index = binary.length
		binary.push(new Response(bytes).body!)
		return index
	}
	const modules = Object.fromEntries(
		Object.entries(bundle.modules).map(([path, module]) => {
			if (typeof module === 'string') return [path, module] as const
			const { wasm, data, ...rest } = module
			return [
				path,
				{ ...rest, wasm: stream(wasm), data: stream(data) },
			] as const
		}),
	)
	return { metadata: bundleJsonStream({ ...bundle, modules }), binary }
}

export async function readWorkerBundle<
	T extends { modules: WorkerLoaderModules },
>(payload: ReturnType<typeof streamWorkerBundle>): Promise<T> {
	type BinaryRefs = Record<
		string,
		| string
		| (Omit<Exclude<WorkerLoaderModules[string], string>, 'wasm' | 'data'> & {
				wasm?: number
				data?: number
		  })
	>
	const { modules, ...bundle } = await readBundleJson<
		Omit<T, 'modules'> & { modules: BinaryRefs }
	>(payload.metadata)
	async function read(index: number | undefined) {
		if (index === undefined) return undefined
		const stream = payload.binary[index]
		if (!stream) throw new Error('Missing binary stream in compute bundle.')
		return new Response(stream).arrayBuffer()
	}
	const hydratedModules = await Promise.all(
		Object.entries(modules).map(async ([path, module]) => {
			if (typeof module === 'string') return [path, module] as const
			const { wasm, data, ...rest } = module
			return [
				path,
				{
					...rest,
					...(wasm === undefined ? {} : { wasm: await read(wasm) }),
					...(data === undefined ? {} : { data: await read(data) }),
				},
			] as const
		}),
	)
	return { ...bundle, modules: Object.fromEntries(hydratedModules) } as T
}
