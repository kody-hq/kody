import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { buildPublishedPackageArtifactTargetBundle } from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import { getStagedJson, putStagedJson } from './chunked-kv-staging.ts'
import { isolatedArtifactRebuildStagingTtlSeconds } from './isolated-artifact-rebuild.ts'

type Bundle = Awaited<
	ReturnType<typeof buildPublishedPackageArtifactTargetBundle>
>

export async function writeStagedCheckBundle(input: {
	kv: KVNamespace
	stagingKey: string
	stagingTtlSeconds?: number
	bundle: Bundle
	writes: Map<string, Promise<{ key: string; sha256: string }>>
}) {
	const content = JSON.stringify({
		...input.bundle,
		modules: Object.fromEntries(
			Object.entries(input.bundle.modules)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([path, module]) => {
					if (typeof module === 'string') return [path, module]
					const { data, wasm, ...fields } = module
					return [
						path,
						{
							...fields,
							...(data === undefined
								? {}
								: { data: bytesToBase64(new Uint8Array(data)) }),
							...(wasm === undefined
								? {}
								: { wasm: bytesToBase64(new Uint8Array(wasm)) }),
						},
					]
				}),
		),
	})
	const sha256 = await sha256Hex(content)
	const key = `${input.stagingKey}:bundle:${sha256}`
	let write = input.writes.get(key)
	if (!write) {
		write = putStagedJson({
			kv: input.kv,
			key,
			value: content,
			expirationTtl:
				input.stagingTtlSeconds ?? isolatedArtifactRebuildStagingTtlSeconds,
		}).then(() => ({ key, sha256 }))
		input.writes.set(key, write)
	}
	return await write
}

export async function readStagedCheckBundle(input: {
	kv: KVNamespace
	key: string
	sha256: string
}): Promise<Bundle | null> {
	const content = await getStagedJson<string>(input)
	if (
		typeof content !== 'string' ||
		(await sha256Hex(content)) !== input.sha256
	)
		return null
	const bundle = JSON.parse(content) as Omit<Bundle, 'modules'> & {
		modules: Record<string, string | { data?: string; wasm?: string }>
	}
	return {
		...bundle,
		modules: Object.fromEntries(
			Object.entries(bundle.modules).map(([path, module]) => {
				if (typeof module === 'string') return [path, module]
				const { data, wasm, ...fields } = module
				return [
					path,
					{
						...fields,
						...(data === undefined ? {} : { data: base64ToBytes(data).buffer }),
						...(wasm === undefined ? {} : { wasm: base64ToBytes(wasm).buffer }),
					},
				]
			}),
		),
	}
}
