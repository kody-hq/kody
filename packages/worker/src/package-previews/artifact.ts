import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { SealedPackageAppPreview } from '#worker/package-runtime/package-app.ts'
import {
	deletePublishedPayload,
	putPublishedPayload,
	readPublishedPayloadText,
} from '#worker/package-runtime/published-payload-kv.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import {
	activatePackagePreviewRevision,
	deletePackagePreviewRevisionKey,
	getActivePackagePreview,
	listPackagePreviewRevisionKeys,
	reservePackagePreviewRevision,
	sealPackagePreview,
} from './repo.ts'
import type { PackagePreviewRuntimeIdentity } from './runtime-identity.ts'
import { isPackagePreviewRunnable } from './prod-review.ts'

type EncodedModule =
	| string
	| {
			js?: string
			cjs?: string
			text?: string
			json?: object
			dataBase64?: string
			wasmBase64?: string
	  }

function encodeModules(modules: WorkerLoaderModules) {
	return Object.fromEntries(
		Object.entries(modules).map(([path, module]): [string, EncodedModule] => {
			if (typeof module === 'string') return [path, module]
			const { data, wasm, ...rest } = module
			return [
				path,
				{
					...rest,
					...(data && { dataBase64: bytesToBase64(new Uint8Array(data)) }),
					...(wasm && { wasmBase64: bytesToBase64(new Uint8Array(wasm)) }),
				},
			]
		}),
	)
}

function decodeModules(
	modules: Record<string, EncodedModule>,
): WorkerLoaderModules {
	return Object.fromEntries(
		Object.entries(modules).map(([path, module]) => {
			if (typeof module === 'string') return [path, module]
			const { dataBase64, wasmBase64, ...rest } = module
			return [
				path,
				{
					...rest,
					...(dataBase64 !== undefined && {
						data: base64ToBytes(dataBase64).buffer,
					}),
					...(wasmBase64 !== undefined && {
						wasm: base64ToBytes(wasmBase64).buffer,
					}),
				},
			]
		}),
	)
}

export type PackagePreviewArtifact = Omit<
	SealedPackageAppPreview,
	keyof PackagePreviewRuntimeIdentity
> & {
	sourceFiles: Record<string, string>
	exactSourceBytes?: Record<string, string>
}

function encodeArtifact({
	bundle,
	client,
	mocks,
	...rest
}: PackagePreviewArtifact) {
	return {
		...rest,
		bundle: {
			...bundle,
			modules: encodeModules(bundle.modules),
			hydrated: {
				...bundle.hydrated,
				modules: encodeModules(bundle.hydrated.modules),
			},
		},
		client: client && { ...client, modules: encodeModules(client.modules) },
		mocks: mocks && { ...mocks, modules: encodeModules(mocks.modules) },
	}
}

function artifactKey(id: string) {
	return `package-preview:artifact:${id}`
}

export async function persistPackagePreviewArtifact(input: {
	env: Env
	id: string
	orgId: string
	creatorUserId: string
	sourceCommit: string
	grantReviewJson?: string
	artifact: PackagePreviewArtifact
}) {
	const db = input.env.APP_DB
	const key = artifactKey(input.id)
	const text = JSON.stringify(encodeArtifact(input.artifact))
	const artifactDigest = await sha256Hex(text)
	const sealed = await sealPackagePreview({ ...input, db, artifactDigest })
	if (!sealed) return null
	await putPublishedPayload(input.env.BUNDLE_ARTIFACTS_KV, key, text)
	return sealed
}

export async function loadPackagePreviewArtifact(input: {
	env: Env
	id: string
}) {
	const row = await getActivePackagePreview({
		db: input.env.APP_DB,
		id: input.id,
	})
	if (
		!row?.artifact_digest ||
		!(await isPackagePreviewRunnable(input.env, row))
	)
		return null
	const text = await readPublishedPayloadText(
		input.env.BUNDLE_ARTIFACTS_KV,
		row.artifact_key ?? artifactKey(row.id),
	)
	if (text === null || (await sha256Hex(text)) !== row.artifact_digest)
		return null
	const {
		bundle,
		client,
		mocks,
		mockIntegrationApiBaseUrls,
		sourceFiles,
		exactSourceBytes,
		manifest,
		dispatch,
		credentialNeeds,
	} = JSON.parse(text) as ReturnType<typeof encodeArtifact>
	const preview: SealedPackageAppPreview = {
		id: row.id,
		artifactDigest: row.artifact_digest,
		...(row.target === 'prod' && { target: row.target }),
		...(row.storage_generation && {
			storageGeneration: row.storage_generation,
		}),
		manifest,
		dispatch,
		credentialNeeds,
		mockIntegrationApiBaseUrls,
		bundle: {
			...bundle,
			modules: decodeModules(bundle.modules),
			hydrated: {
				...bundle.hydrated,
				modules: decodeModules(bundle.hydrated.modules),
			},
		},
		client: client && { ...client, modules: decodeModules(client.modules) },
		mocks: mocks && { ...mocks, modules: decodeModules(mocks.modules) },
	}
	return { row, preview, sourceFiles, exactSourceBytes }
}

export async function replacePackagePreviewArtifact(input: {
	env: Env
	id: string
	orgId: string
	expectedArtifactDigest: string
	sourceCommit: string
	resetStorage: boolean
	grantReviewJson?: string
	artifact: PackagePreviewArtifact
}) {
	const db = input.env.APP_DB
	const revision = crypto.randomUUID()
	const key = `${artifactKey(input.id)}:${revision}`
	const text = JSON.stringify({ ...encodeArtifact(input.artifact), revision })
	const artifactDigest = await sha256Hex(text)
	const reserved = await reservePackagePreviewRevision({
		...input,
		db,
		artifactKey: key,
		target: input.grantReviewJson === undefined ? 'mock' : 'prod',
	})
	if (!reserved) return null
	await putPublishedPayload(input.env.BUNDLE_ARTIFACTS_KV, key, text)
	const activated = await activatePackagePreviewRevision({
		...input,
		db,
		artifactKey: key,
		artifactDigest,
		storageGeneration: input.resetStorage ? revision : null,
	})
	if (!activated) await deletePackagePreviewRevision(input.env, input.id, key)
	return activated
}

async function deletePackagePreviewRevision(env: Env, id: string, key: string) {
	await deletePublishedPayload(env.BUNDLE_ARTIFACTS_KV, key)
	await deletePackagePreviewRevisionKey(env.APP_DB, id, key)
}

export async function deletePackagePreviewArtifact(env: Env, id: string) {
	await deletePublishedPayload(env.BUNDLE_ARTIFACTS_KV, artifactKey(id))
	for (const key of await listPackagePreviewRevisionKeys(env.APP_DB, id)) {
		await deletePackagePreviewRevision(env, id, key)
	}
}
