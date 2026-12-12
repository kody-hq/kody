import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'

export function bundleJsonStream(value: object) {
	return new Response(JSON.stringify(value)).body!
}

export async function readBundleJson<T>(stream: ReadableStream<Uint8Array>) {
	return (await new Response(stream).json()) as T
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
