import { expect, test, vi } from 'vitest'
import {
	packageAppReleaseConfigs,
	waitForPackageAppFront,
} from './package-app-release.ts'

test('waits for a newly deployed front to serve healthy JSON for the tested commit', async () => {
	const fetchImpl = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(new Response('<!DOCTYPE html>', { status: 404 }))
		.mockResolvedValueOnce(new Response('<!DOCTYPE html>'))
		.mockResolvedValueOnce(Response.json({ status: 'ok', commitSha: 'old' }))
		.mockResolvedValueOnce(Response.json({ status: 'ok', commitSha: 'tested' }))
	const pause = vi.fn(async () => {})
	await waitForPackageAppFront('https://front.example.test', 'tested', {
		fetchImpl,
		pause,
	})
	expect(fetchImpl).toHaveBeenCalledTimes(4)
	expect(fetchImpl.mock.calls[0]?.[0].toString()).toBe(
		'https://front.example.test/__runtime/health',
	)
	expect(pause).toHaveBeenCalledTimes(3)
})

test('fails the canary if the front never becomes healthy', async () => {
	const fetchImpl = vi.fn(
		async () => new Response('<!DOCTYPE html>', { status: 500 }),
	)
	await expect(
		waitForPackageAppFront('https://front.example.test', 'tested', {
			fetchImpl,
			pause: async () => {},
		}),
	).rejects.toThrow(
		'Package-app front or private compute RPC failed its canary.',
	)
	expect(fetchImpl).toHaveBeenCalledTimes(20)
})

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
