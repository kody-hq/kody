import type { V4WorkerOptions } from 'miniflare'
import { expect, test } from 'vitest'
import {
	addedPlatformClasses,
	callerForPreviousPlatform,
	checkWorkerSkew,
	skewBindings,
} from './worker-skew.ts'

test('uses the originating bundle configuration for cross-worker references', () => {
	expect(
		skewBindings(
			{
				services: [
					{
						binding: 'RUNTIME_WORKER',
						service: 'kody-runtime',
						entrypoint: 'RuntimeWorkerService',
					},
					{ binding: 'JOBS', service: 'kody-jobs' },
				],
				durable_objects: {
					bindings: [
						{
							name: 'FILE_ROOM',
							class_name: 'FileRoom',
							script_name: 'kody-platform',
						},
					],
				},
			},
			'origin',
		),
	).toMatchObject({
		serviceBindings: {
			RUNTIME_WORKER: {
				name: 'kody-runtime',
				entrypoint: 'RuntimeWorkerService',
			},
		},
		durableObjects: {
			FILE_ROOM: { className: 'FileRoom', scriptName: 'kody-platform' },
		},
	})
	expect(
		skewBindings(
			{ services: [{ binding: 'JOBS', service: 'kody-jobs' }] },
			'origin',
		).serviceBindings,
	).toEqual({})
})

test('keeps skew checks strict for rewrites, mixed changes, and already migrated bases', () => {
	const base = { tag: 'files', new_sqlite_classes: ['FileRoom'] }
	const chat = { tag: 'chat', new_sqlite_classes: ['ChatRoom'] }
	for (const current of [
		[{ ...base, tag: 'renamed' }, chat],
		[base, { ...chat, deleted_classes: ['FileRoom'] }],
		[base, chat, { tag: 'transfer', transferred_classes: [{ from: 'Other' }] }],
		[base],
	]) {
		expect(addedPlatformClasses([base], current).size).toBe(0)
	}
})

test('checks both chat callers on the migrated platform and keeps earlier bindings on the old platform', async () => {
	const worker = (name: string, contents: string): V4WorkerOptions => ({
		name,
		compatibilityDate: '2026-10-01',
		modules: [{ type: 'ESModule', path: name + '.js', contents }],
	})
	const file = { className: 'FileRoom', useSQLite: true }
	const chat = { className: 'ChatRoom', useSQLite: true }
	const remoteChat = { ...chat, scriptName: 'kody-platform' }
	const fileModule = `import { DurableObject } from 'cloudflare:workers'
		export class FileRoom extends DurableObject {
			fetch() { return new Response('Not found', { status: 404 }) }
		}`
	const oldPlatform = {
		...worker('kody-platform', fileModule),
		durableObjects: { FILE_ROOM: file },
	}
	const platform = {
		...worker(
			'kody-platform',
			`${fileModule}
			export class ChatRoom extends FileRoom {
				fetch() {
					this.ctx.storage.sql.exec('SELECT 1').one()
					return super.fetch()
				}
			}`,
		),
		durableObjects: { FILE_ROOM: file, CHAT_ROOM: chat },
	}
	const origin = {
		...worker(
			'kody-production',
			`export default {
			fetch(request, env) { return env.RUNTIME_WORKER.fetch(request) }
		}`,
		),
		serviceBindings: { RUNTIME_WORKER: { name: 'kody-runtime' } },
		durableObjects: {
			FILE_ROOM: { ...file, scriptName: 'kody-platform' },
			CHAT_ROOM: remoteChat,
		},
	}
	const runtime = {
		...worker(
			'kody-runtime',
			`export default {
			fetch() { return Response.json({ status: 'ok', commitSha: 'runtime' }) }
		}`,
		),
		durableObjects: { CHAT_ROOM: remoteChat },
	}
	const history = [{ tag: 'file-rooms-v1', new_sqlite_classes: ['FileRoom'] }]
	const added = addedPlatformClasses(history, [
		...history,
		{ tag: 'chat-rooms-v1', new_sqlite_classes: ['ChatRoom'] },
	])
	await checkWorkerSkew([
		callerForPreviousPlatform(origin, added),
		oldPlatform,
		callerForPreviousPlatform(runtime, added),
	])
	await checkWorkerSkew([origin, platform, runtime])
	const wrongNamespace = {
		...runtime,
		durableObjects: { CHAT_ROOM: origin.durableObjects.FILE_ROOM },
	}
	await expect(
		checkWorkerSkew([origin, platform, wrongNamespace]),
	).rejects.toThrow('different ChatRoom namespaces')
	const brokenPlatform = {
		...worker(
			'kody-platform',
			`${fileModule}
			export class ChatRoom extends DurableObject {
				fetch() { return new Response('Unavailable', { status: 503 }) }
			}`,
		),
		durableObjects: platform.durableObjects,
	}
	await expect(
		checkWorkerSkew([origin, brokenPlatform, runtime]),
	).rejects.toThrow('could not reach the platform CHAT_ROOM binding')
})
