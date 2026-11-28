export type WorkerLoaderModule =
	| string
	| {
			js?: string
			cjs?: string
			text?: string
			data?: ArrayBuffer
			json?: object
			/** Compiled by the loader into a `WebAssembly.Module` import. */
			wasm?: ArrayBuffer
	  }

export type WorkerLoaderModules = Record<string, WorkerLoaderModule>
