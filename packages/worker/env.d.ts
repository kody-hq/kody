import type { AppEnv } from './src/env-schema.ts'

declare global {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface Env extends AppEnv {}

	// `cloudflare:workers` / `cloudflare:test` type `env` as `Cloudflare.Env`.
	namespace Cloudflare {
		// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
		interface Env extends AppEnv {}
	}

	// The worker projects do not load `vite/client`; these are the Vite
	// constants the Worker-side entry reads.
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface ImportMetaEnv {
		readonly DEV: boolean
		readonly VITE_KODY_PERF_PROBE?: string
	}
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface ImportMeta {
		readonly env: ImportMetaEnv
	}

	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface CustomExportedHandler<Props = {}> {
		fetch: (
			request: Request,
			env: Env,
			ctx: ExecutionContext<Props>,
		) => Response | Promise<Response>
	}
}

export {}
