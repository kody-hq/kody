import { createHash } from 'node:crypto'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToBase64Url } from '@kody-internal/shared/base64.ts'
import type { StorageContext } from '#worker/storage-context.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'

const dynamicWorkerIdPrefix = 'kody-'

/**
 * Sandbox-contract / cache-key version. Bump only when the sandbox contract
 * or LOADER identity changes. Use the runtime version to evict isolates for
 * a security-relevant runtime change.
 */
export const dynamicWorkerCacheKeyVersion = 7

/**
 * In-worker runtime security version for executor Dynamic Workers.
 * Bump only when a security-relevant change must evict already-loaded
 * isolates; ordinary runtime/harness changes keep warm isolates alive.
 */
export const dynamicWorkerRuntimeVersion = 1

/**
 * In-worker runtime security version for package app Dynamic Workers.
 * Bump only when a security-relevant change must evict already-loaded
 * package app isolates.
 */
export const packageAppRuntimeVersion = 4

/**
 * Billing / cap version for {@link createPackageAppBillingId}. Bump only
 * when the package app billing identity contract itself changes.
 */
const packageAppBillingKeyVersion = 1

export type DynamicWorkerIdOptions = {
	compatibilityDate: string
	compatibilityFlags: Array<string>
	mainModule: string
	modules: WorkerLoaderModules
}

/**
 * Stable LOADER id for a Dynamic Worker isolate.
 *
 * Identity uses caller-supplied module inputs, compatibility settings,
 * contract and optional runtime versions, and the acting-user facets bound on
 * `globalOutbound` (`userId`, `storageContext`). `LOADER.get` reuses the
 * first factory's WorkerCode for a given id, including that gateway stub, so
 * those facets and the CPU tail's budget subject stay in the key.
 * Deploy SHA, email, execute `params`,
 * `packageContext`, live MCP connect/tool metadata, and other request-only
 * fields do not — those arrive on `evaluate` RPC.
 *
 * The executor supplies user modules and a descriptor of the code and
 * harness options, not the generated harness or Kody runtime bytes.
 * Unsupported module values throw rather than minting a one-off isolate id.
 * Permanent: a platform compatibility setting, not a legacy path.
 */
export async function createStableDynamicWorkerId(input: {
	userId: string | null
	storageContext: StorageContext | null
	/** The tail is cached with WorkerCode. Never add this to the day billing id. */
	cpuBudget?: { actorUserId: string } | { automationSource: string }
	workerOptions: DynamicWorkerIdOptions
	cacheKeyVersion?: number
	runtimeVersion?: number
}) {
	const hash = sha256CanonicalJsonBase64Url({
		version: input.cacheKeyVersion ?? dynamicWorkerCacheKeyVersion,
		...(input.runtimeVersion !== undefined
			? { runtimeVersion: input.runtimeVersion }
			: {}),
		binding: 'LOADER',
		userId: input.userId,
		storageContext: input.storageContext,
		...(input.cpuBudget ? { cpuBudget: input.cpuBudget } : {}),
		compatibilityDate: input.workerOptions.compatibilityDate,
		compatibilityFlags: input.workerOptions.compatibilityFlags,
		mainModule: input.workerOptions.mainModule,
		modules: input.workerOptions.modules,
	})
	return `${dynamicWorkerIdPrefix}${hash.slice(0, 43)}`
}

/**
 * Billing / cap version for {@link createDynamicWorkerBillingId}. Bump only
 * when the billing identity contract itself changes.
 */
const dynamicWorkerBillingKeyVersion = 1

/**
 * Key for unique-worker-day billing and caps (`claimDynamicWorkerDay`).
 *
 * Built only from what the user controls: their code, their own modules
 * (saved and published package sources, so the published commit), and the
 * acting user plus storage context. Kody-owned inputs are left out on
 * purpose: the executor harness, the `kody:runtime` modules, compatibility
 * date/flags, and `dynamicWorkerCacheKeyVersion`. A Kody deploy that changes
 * an input to {@link createStableDynamicWorkerId} loads a fresh isolate, but
 * does not start a new billable worker for unchanged billing inputs on the
 * same UTC day.
 * Permanent: a platform compatibility setting, not a legacy path.
 */
export async function createDynamicWorkerBillingId(input: {
	userId: string | null
	storageContext: StorageContext | null
	code: string
	userModules: WorkerLoaderModules
}) {
	const hash = sha256CanonicalJsonBase64Url({
		version: dynamicWorkerBillingKeyVersion,
		binding: 'LOADER:billing',
		userId: input.userId,
		storageContext: input.storageContext,
		code: input.code,
		modules: input.userModules,
	})
	return `${dynamicWorkerIdPrefix}${hash.slice(0, 43)}`
}

/**
 * Key for unique-worker-day billing on package apps.
 *
 * Built only from what the package owner controls: owner, storage context,
 * package id, published commit, and the user's own modules. Mount, origin,
 * org slug, app_fetch vs browser surface, compat settings, and Kody runtime
 * or harness modules are excluded so deploys and multi-mount traffic do not
 * mint extra billed units for unchanged user code.
 * Permanent: a platform billing identity contract, not a legacy path.
 */
export async function createPackageAppBillingId(input: {
	userId: string
	storageContext: StorageContext | null
	packageId: string
	publishedCommit: string
	userModules: WorkerLoaderModules
}) {
	const hash = createHash('sha256')
	writeJson(
		(text) => hash.update(text),
		canonicalizeForHash(
			{
				version: packageAppBillingKeyVersion,
				binding: 'APP_LOADER:billing',
				userId: input.userId,
				storageContext: input.storageContext,
				packageId: input.packageId,
				publishedCommit: input.publishedCommit,
				modules: input.userModules,
			},
			'$',
		),
	)
	return `package-app-${hash.digest('base64url')}`
}

/**
 * SHA-256 of `JSON.stringify` of the canonical form, fed to the hash a piece
 * at a time. Execute mints these ids in the shared API isolate, and building
 * the whole JSON string and its UTF-8 bytes cost about three copies of the
 * module graph per id, enough to reset that isolate on a multi-megabyte
 * import.
 */
function sha256CanonicalJsonBase64Url(value: unknown) {
	const hash = sha256.create()
	writeJson(
		(text) => {
			let rest = text
			while (rest.length > 0) {
				const { read, written } = utf8Encoder.encodeInto(rest, utf8Scratch)
				hash.update(utf8Scratch.subarray(0, written))
				rest = rest.slice(read)
			}
		},
		canonicalizeForHash(value, '$'),
	)
	return bytesToBase64Url(hash.digest())
}

const utf8Encoder = new TextEncoder()
// Hashing is synchronous, so one scratch buffer serves every call.
const utf8Scratch = new Uint8Array(256 * 1024)

const jsonStringChunkChars = 64 * 1024

type JsonWriter = (text: string) => void

/** Writes exactly the bytes `JSON.stringify` would for a canonical value. */
function writeJson(write: JsonWriter, value: unknown) {
	if (typeof value === 'string') {
		writeJsonString(write, value)
		return
	}
	if (Array.isArray(value)) {
		write('[')
		for (let index = 0; index < value.length; index++) {
			if (index > 0) write(',')
			// Like JSON.stringify, a hole in a sparse array is written as null.
			writeJson(write, value[index] ?? null)
		}
		write(']')
		return
	}
	if (value !== null && typeof value === 'object') {
		const record = value as Record<string, unknown>
		write('{')
		Object.keys(record).forEach((key, index) => {
			if (index > 0) write(',')
			writeJsonString(write, key)
			write(':')
			writeJson(write, record[key])
		})
		write('}')
		return
	}
	write(JSON.stringify(value))
}

function writeJsonString(write: JsonWriter, value: string) {
	if (value.length <= jsonStringChunkChars) {
		write(JSON.stringify(value))
		return
	}
	write('"')
	let start = 0
	while (start < value.length) {
		let end = Math.min(start + jsonStringChunkChars, value.length)
		// A pair split across chunks would be escaped as two lone surrogates.
		if (end < value.length && isHighSurrogate(value.charCodeAt(end - 1))) {
			end -= 1
		}
		write(JSON.stringify(value.slice(start, end)).slice(1, -1))
		start = end
	}
	write('"')
}

function isHighSurrogate(charCode: number) {
	return charCode >= 0xd800 && charCode <= 0xdbff
}

const hashTagKey = '__kodyType'

/**
 * JSON-shaped canonical form; bytes, `undefined`, and bigint become
 * `{ __kodyType, value }` records. A plain object that carries its own
 * `__kodyType` key is escaped as `{ __kodyType: 'object', value }` so module
 * JSON can never spell another value's tag. Every other value keeps the
 * encoding ids have always used, so live ids do not change. Only plain
 * objects are walked: anything else (a compiled `WebAssembly.Module`, Map,
 * class instance) exposes no hashable contents and would collide with every
 * other value of its kind.
 */
function canonicalizeForHash(value: unknown, path: string): unknown {
	if (value === undefined) return { [hashTagKey]: 'undefined' }
	if (value === null) return null
	if (typeof value === 'bigint') {
		return { [hashTagKey]: 'bigint', value: String(value) }
	}
	if (typeof value === 'function' || typeof value === 'symbol') {
		throw unhashableModuleValue(path, `a ${typeof value}`)
	}
	if (typeof value !== 'object') return value
	if (value instanceof ArrayBuffer) {
		return {
			[hashTagKey]: 'arrayBuffer',
			value: bytesToBase64Url(new Uint8Array(value)),
		}
	}
	if (ArrayBuffer.isView(value)) {
		return {
			[hashTagKey]: 'arrayBuffer',
			value: bytesToBase64Url(
				new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
			),
		}
	}
	if (Array.isArray(value)) {
		return value.map((entry, index) =>
			canonicalizeForHash(entry, `${path}[${index}]`),
		)
	}
	const prototype: unknown = Object.getPrototypeOf(value)
	if (prototype !== Object.prototype && prototype !== null) {
		throw unhashableModuleValue(
			path,
			`a ${value.constructor?.name ?? 'non-plain'} object`,
		)
	}
	const record = value as Record<string, unknown>
	const entries = Object.fromEntries(
		Object.keys(record)
			.sort((left, right) => left.localeCompare(right))
			.map((key) => [key, canonicalizeForHash(record[key], `${path}.${key}`)]),
	)
	return Object.hasOwn(record, hashTagKey)
		? { [hashTagKey]: 'object', value: entries }
		: entries
}

function unhashableModuleValue(path: string, kind: string) {
	return new TypeError(
		`Dynamic Worker id input ${path} is ${kind}; worker modules must be strings, byte buffers, or JSON values.`,
	)
}
