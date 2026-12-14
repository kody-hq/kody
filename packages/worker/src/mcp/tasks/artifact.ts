import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type { PreparedExecuteTaskModule } from '#mcp/run-kody-registry.ts'
import {
	decryptMcpTaskArtifact,
	encryptMcpTaskArtifact,
} from '#worker/secrets/crypto.ts'
import type { WorkerLoaderModule } from '#worker/worker-loader-types.ts'

const maxArtifactBytes = 16 * 1024 * 1024
const artifactPrefix = 'mcp-task-artifacts/'

type EncodedModule =
	| string
	| (Omit<Exclude<WorkerLoaderModule, string>, 'data' | 'wasm'> & {
			data?: string
			wasm?: string
	  })

type EncodedArtifact<T> = {
	module: Omit<PreparedExecuteTaskModule, 'bundle'> & {
		bundle: Omit<PreparedExecuteTaskModule['bundle'], 'modules'> & {
			modules: Record<string, EncodedModule>
		}
	}
	invocation: T
}

export type McpTaskArtifactRef = {
	taskId: string
	workerDayId: string
	expiresAt: number
}

type ArtifactEnv = Pick<Env, 'REPO_SESSION_BLOBS' | 'SECRET_STORE_KEY'>

function artifactKey(ref: McpTaskArtifactRef) {
	return `${artifactPrefix}${String(ref.expiresAt).padStart(16, '0')}/${ref.workerDayId}/${ref.taskId}`
}

export async function pruneExpiredMcpTaskArtifacts(
	bucket: R2Bucket,
	now: Date,
	limit: number,
) {
	const { objects } = await withDeadline(
		{ label: 'mcp_task_artifacts.list', timeoutMs: outboundTimeoutMs.r2 },
		() => bucket.list({ prefix: artifactPrefix, limit }),
	)
	const cutoff = `${artifactPrefix}${String(now.getTime() + 1).padStart(16, '0')}/`
	const keys = objects.map(({ key }) => key).filter((key) => key < cutoff)
	if (keys.length > 0)
		await withDeadline(
			{ label: 'mcp_task_artifacts.delete', timeoutMs: outboundTimeoutMs.r2 },
			() => bucket.delete(keys),
		)
	return keys.length
}

function encodeModule(module: WorkerLoaderModule): EncodedModule {
	if (typeof module === 'string') return module
	const { data, wasm, ...source } = module
	return {
		...source,
		...(data === undefined
			? {}
			: { data: bytesToBase64(new Uint8Array(data)) }),
		...(wasm === undefined
			? {}
			: { wasm: bytesToBase64(new Uint8Array(wasm)) }),
	}
}

function decodeModule(module: EncodedModule): WorkerLoaderModule {
	if (typeof module === 'string') return module
	const { data, wasm, ...source } = module
	return {
		...source,
		...(data === undefined ? {} : { data: base64ToBytes(data).buffer }),
		...(wasm === undefined ? {} : { wasm: base64ToBytes(wasm).buffer }),
	}
}

export async function writeMcpTaskArtifact<T>(
	env: ArtifactEnv,
	ref: McpTaskArtifactRef,
	module: PreparedExecuteTaskModule,
	invocation: T,
) {
	if (
		module.billingWorkerId !== ref.workerDayId ||
		ref.expiresAt <= Date.now()
	) {
		throw new Error('Invalid prepared execute artifact.')
	}
	const key = artifactKey(ref)
	const plaintext = JSON.stringify({
		module: {
			...module,
			bundle: {
				...module.bundle,
				modules: Object.fromEntries(
					Object.entries(module.bundle.modules).map(([path, value]) => [
						path,
						encodeModule(value),
					]),
				),
			},
		},
		invocation,
	} satisfies EncodedArtifact<T>)
	if (new TextEncoder().encode(plaintext).byteLength > maxArtifactBytes) {
		throw new Error(
			'The prepared execute artifact exceeds the task storage limit.',
		)
	}
	const digest = await sha256Hex(plaintext)
	const context = `${key}:${ref.expiresAt}:${digest}`
	const ciphertext = await encryptMcpTaskArtifact(env, plaintext, context)
	const written = await withDeadline(
		{ label: 'mcp_task_artifacts.put', timeoutMs: outboundTimeoutMs.r2 },
		() =>
			env.REPO_SESSION_BLOBS.put(key, ciphertext, {
				onlyIf: { etagDoesNotMatch: '*' },
				customMetadata: { digest },
			}),
	)
	if (!written) throw new Error('The prepared execute artifact already exists.')
}

export async function readMcpTaskArtifact<T>(
	env: ArtifactEnv,
	ref: McpTaskArtifactRef,
): Promise<{ module: PreparedExecuteTaskModule; invocation: T }> {
	if (ref.expiresAt <= Date.now())
		throw new Error('The prepared execute artifact expired.')
	const key = artifactKey(ref)
	const object = await withDeadline(
		{ label: 'mcp_task_artifacts.get', timeoutMs: outboundTimeoutMs.r2 },
		() => env.REPO_SESSION_BLOBS.get(key),
	)
	const digest = object?.customMetadata?.digest
	if (!object || !digest)
		throw new Error('The prepared execute artifact is missing.')
	const plaintext = await decryptMcpTaskArtifact(
		env,
		await object.text(),
		`${key}:${ref.expiresAt}:${digest}`,
	)
	const decoded = JSON.parse(plaintext) as EncodedArtifact<T>
	if (
		ref.expiresAt <= Date.now() ||
		decoded.module.billingWorkerId !== ref.workerDayId ||
		(await sha256Hex(plaintext)) !== digest
	)
		throw new Error('The prepared execute artifact is invalid.')
	return {
		module: {
			...decoded.module,
			bundle: {
				...decoded.module.bundle,
				modules: Object.fromEntries(
					Object.entries(decoded.module.bundle.modules).map(([path, value]) => [
						path,
						decodeModule(value),
					]),
				),
			},
		},
		invocation: decoded.invocation,
	}
}

export async function deleteMcpTaskArtifact(
	env: Pick<Env, 'REPO_SESSION_BLOBS'>,
	ref: McpTaskArtifactRef,
) {
	await withDeadline(
		{ label: 'mcp_task_artifacts.delete', timeoutMs: outboundTimeoutMs.r2 },
		() => env.REPO_SESSION_BLOBS.delete(artifactKey(ref)),
	)
}
