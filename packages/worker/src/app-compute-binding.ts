import { env } from 'cloudflare:workers'
import type { AppCompute } from './app-compute-worker.ts'

// Only the standalone front build defines this. Keep the check at the call
// sites so esbuild can drop the entire local implementation before linking.
declare global {
	const __KODY_APP_FRONT__: boolean
}
export function appCompute(): Service<AppCompute> {
	const { APP_COMPUTE } = env as unknown as {
		APP_COMPUTE?: Service<AppCompute>
	}
	if (!APP_COMPUTE)
		throw new Error('Missing private APP_COMPUTE service binding')
	return APP_COMPUTE
}
