import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	durableObject,
	outbound,
	outboundCause,
	r2,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { AwsClient } from 'aws4fetch'
import { z } from 'zod'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import { getOrgCredential } from '#worker/credentials/credential-ids.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import {
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { FileStorageConfig } from '#universal/file-storage.ts'
import { fileStoreRpc } from './client.ts'

export type FileBlobObject = Pick<
	R2ObjectBody,
	'body' | 'arrayBuffer' | 'size' | 'httpEtag' | 'httpMetadata'
>
type ReadOptions = { range?: { offset: number; length: number } }
type WriteOptions = { httpMetadata?: { contentType?: string } }
export type FileObjectStore = {
	get(
		key: string,
		options?: ReadOptions,
	): Effect.Effect<FileBlobObject | null, unknown>
	head(
		key: string,
	): Effect.Effect<Pick<FileBlobObject, 'size' | 'httpEtag'> | null, unknown>
	put(
		key: string,
		bytes: Uint8Array,
		options?: WriteOptions,
	): Effect.Effect<unknown, unknown>
	delete(key: string | string[]): Effect.Effect<void, unknown>
}
/** Accept R2 and AWS S3 endpoints. Arbitrary hosts never receive storage credentials. */
export function storageEndpoint(value: string) {
	const url = new URL(value)
	if (
		url.protocol !== 'https:' ||
		url.port ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== '/' ||
		!(
			/^[a-f0-9]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com$/.test(
				url.hostname,
			) || /^s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(url.hostname)
		)
	)
		throw new Error('Use an R2 or Amazon S3 HTTPS endpoint without a path.')
	return url
}
function r2ObjectStore(bucket: R2Bucket): FileObjectStore {
	return {
		get: (key, options) =>
			r2('files.objectStorage.r2.get', () => bucket.get(key, options)).pipe(
				Effect.mapError(outboundCause),
			),
		head: (key) =>
			r2('files.objectStorage.r2.head', () => bucket.head(key)).pipe(
				Effect.mapError(outboundCause),
			),
		put: (key, bytes, options) =>
			r2('files.objectStorage.r2.put', () =>
				bucket.put(key, bytes, options),
			).pipe(Effect.mapError(outboundCause)),
		delete: (keys) =>
			r2('files.objectStorage.r2.delete', () => bucket.delete(keys)).pipe(
				Effect.mapError(outboundCause),
			),
	}
}

export const providerObjectStore = Effect.fn('files.providerObjectStore')(
	function* (
		env: Env,
		ownerId: OwnerId,
		config?: FileStorageConfig | null,
	): Effect.fn.Return<FileObjectStore, unknown> {
		if (!config) {
			if (!env.FILE_BLOBS)
				return yield* Effect.fail(
					new Error('File blob storage is not configured.'),
				)
			return r2ObjectStore(env.FILE_BLOBS)
		}
		const endpoint = yield* Effect.try({
			try: () => storageEndpoint(config.endpoint),
			catch: (error) => error,
		})
		const { credentialId, authorizedBy, bucket } = config
		const credential = credentialId
			? yield* legacy('files.objectStorage.getOrgCredential', () =>
					getOrgCredential(env.APP_DB, ownerId, credentialId),
				)
			: null
		const person = authorizedBy
			? yield* d1('files.objectStorage.authorizingUser', () =>
					env.APP_DB.prepare(
						'SELECT stable_user_id,username,personal_org_id FROM users WHERE stable_user_id=? AND deleted_at IS NULL AND suspended_at IS NULL',
					)
						.bind(authorizedBy)
						.first<{
							stable_user_id: string
							username: string
							personal_org_id: string
						}>(),
				).pipe(Effect.mapError(outboundCause))
			: null
		const binding = person
			? yield* legacy('files.objectStorage.loadLiveOrgBindingForOrg', () =>
					loadLiveOrgBindingForOrg(env.APP_DB, person.stable_user_id, ownerId),
				)
			: null
		if (
			!person ||
			binding?.role !== 'owner' ||
			!credential?.live ||
			credential.kind !== 'secret'
		)
			return yield* Effect.fail(
				new Error(
					'The storage credential or authorizing owner is unavailable. A workspace owner must reconnect it.',
				),
			)
		const actor = deriveRequestContext({
			user: {
				userId: personIdFromStored(person.stable_user_id),
				username: person.username,
				personalOrgId: ownerId,
			},
			orgBinding: binding,
			source: { kind: 'file-storage', connectionId: config.id },
			scopes: ['secret:use'],
		})
		const resolved = yield* legacy(
			'files.objectStorage.resolveCredential',
			() =>
				resolveCredential({
					env,
					orgId: ownerId,
					actor,
					baseUrl: 'https://kody.codes',
					auditDetails: { storageConnectionId: config.id },
					credential: {
						use: 'secret',
						orgOnly: true,
						name: credential.name,
						scope: 'user',
						storageContext: { sessionId: null, appId: null },
						requestHost: endpoint.host,
					},
				}),
		)
		if (
			!resolved.found ||
			resolved.credentialId !== config.credentialId ||
			resolved.allowedPackages.length
		)
			return yield* Effect.fail(
				new Error(
					'The storage credential is unavailable or restricted to a package.',
				),
			)

		const keys = z
			.object({
				accessKeyId: z.string().min(1),
				secretAccessKey: z.string().min(1),
			})
			.parse(JSON.parse(resolved.value ?? ''))
		const client = new AwsClient({
			...keys,
			region: config.region,
			service: 's3',
			retries: 1,
		})
		const request = Effect.fn('files.objectStorage.s3.request')(function* (
			key: string,
			method: string,
			bytes?: Uint8Array,
			headers?: HeadersInit,
		) {
			const url = new URL(endpoint)
			url.pathname = `/${encodeURIComponent(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`
			const response = yield* outbound(
				'files.objectStorage.s3.fetch',
				(signal) =>
					client.fetch(url, {
						method,
						body: bytes ? new Uint8Array(bytes).buffer : undefined,
						headers,
						redirect: 'manual',
						signal,
					}),
				{ timeout: 30_000 },
			).pipe(Effect.mapError(outboundCause))
			if ((method === 'GET' || method === 'HEAD') && response.status === 404)
				return null
			if (!response.ok)
				return yield* Effect.fail(
					new Error(
						'External storage is unavailable. Check its connection and retry.',
					),
				)
			return response
		})
		return {
			get: Effect.fn('files.objectStorage.s3.get')(function* (
				key: string,
				options?: ReadOptions,
			) {
				const range = options?.range
				const response = yield* request(
					key,
					'GET',
					undefined,
					range
						? {
								Range: `bytes=${range.offset}-${range.offset + range.length - 1}`,
							}
						: {},
				)
				if (!response) return null
				const total = response.headers.get('content-range')?.split('/').at(-1)
				const size = Number(total ?? response.headers.get('content-length'))
				if (
					!Number.isSafeInteger(size) ||
					size < 0 ||
					!response.headers.get('etag') ||
					!response.body
				)
					return yield* Effect.fail(
						new Error('Storage returned invalid object metadata.'),
					)
				if (range && response.status !== 206)
					return yield* Effect.fail(
						new Error('Storage did not honor the requested range.'),
					)
				return {
					body: response.body,
					arrayBuffer: () => response.arrayBuffer(),
					size,
					httpEtag: response.headers.get('etag')!,
					httpMetadata: {
						contentType: response.headers.get('content-type') ?? undefined,
					},
				}
			}),
			head: Effect.fn('files.objectStorage.s3.head')(function* (key: string) {
				const response = yield* request(key, 'HEAD')
				return response
					? {
							size: Number(response.headers.get('content-length')),
							httpEtag: response.headers.get('etag') ?? '',
						}
					: null
			}),
			put: (key, bytes, options) =>
				request(key, 'PUT', bytes, {
					'Content-Type':
						options?.httpMetadata?.contentType ?? 'application/octet-stream',
				}),
			delete: Effect.fn('files.objectStorage.s3.delete')(function* (
				keys: string | string[],
			) {
				for (const key of typeof keys === 'string' ? [keys] : keys)
					yield* request(key, 'DELETE')
			}),
		}
	},
)
/** Asset routes and account exports use the same server-only locator as FileStore. */
export function fileObjectReader(env: Env, ownerId: OwnerId) {
	const store = Effect.fn('files.objectStorage.locateProvider')(function* (
		key: string,
	) {
		const config = yield* durableObject(
			'files.objectStorage.objectProvider',
			() => fileStoreRpc(env, ownerId).objectProvider(ownerId, key),
		).pipe(Effect.mapError(outboundCause))
		return yield* providerObjectStore(env, ownerId, config)
	})
	return {
		get: Effect.fn('files.objectStorage.get')(function* (
			key: string,
			options?: ReadOptions,
		) {
			return yield* (yield* store(key)).get(key, options)
		}),
		head: Effect.fn('files.objectStorage.head')(function* (key: string) {
			return yield* (yield* store(key)).head(key)
		}),
	}
}
