import { expect, test } from 'vitest'
import { packageAppReleaseConfigs } from './package-app-release.ts'

test('keeps compute private and forwards existing state ownership from the front', () => {
	const runtime = {
		routes: [{ pattern: '*.example.test' }],
		migrations: [{ tag: 'v1' }],
		services: [{ binding: 'JOBS', service: 'jobs' }],
		kv_namespaces: [
			{ binding: 'BUNDLE_ARTIFACTS_KV', id: 'kv' },
			{ binding: 'OAUTH_KV', id: 'oauth' },
		],
		r2_buckets: [{ binding: 'PACKAGE_WASM', bucket_name: 'wasm' }],
		vars: { SENTRY_ENVIRONMENT: 'test' },
		durable_objects: {
			bindings: [
				{ name: 'STORAGE_RUNNER', class_name: 'StorageRunner' },
				{ name: 'LIMITER', class_name: 'Bucket', script_name: 'state' },
			],
		},
		queues: { producers: [], consumers: [{ queue: 'test' }] },
	}
	const { front, compute } = packageAppReleaseConfigs(
		runtime,
		'runtime',
		'compute',
		false,
	)
	expect(front).not.toHaveProperty('routes')
	expect(front).not.toHaveProperty('migrations')
	expect(front.workers_dev).toBe(false)
	expect(front.services).toEqual([
		...runtime.services,
		{ binding: 'APP_COMPUTE', service: 'compute', entrypoint: 'AppCompute' },
	])
	expect(front.durable_objects.bindings).toEqual([
		{ ...runtime.durable_objects.bindings[0], script_name: 'runtime' },
		runtime.durable_objects.bindings[1],
	])
	expect(front.queues).toEqual({ producers: [] })
	expect(compute).toEqual({
		workers_dev: false,
		preview_urls: false,
		vars: { SENTRY_ENVIRONMENT: 'test' },
		kv_namespaces: [runtime.kv_namespaces[0]],
		r2_buckets: runtime.r2_buckets,
	})
	expect(
		packageAppReleaseConfigs(runtime, 'runtime', 'compute', true).front
			.workers_dev,
	).toBe(true)
})
