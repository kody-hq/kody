import { readFile, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { loadPackageManifest } from '../package-manifest.js'
import { resolveExecuteInvokeCode } from '../invoke-passthrough.js'
import { runRemoteExecuteWithToken } from '../remote-execute.js'
import { withLocalRanOn } from '../local-ran-on.js'
import type { CredentialCallMapInput } from '../credential-call-map.js'
import { resolveLocalKodySession } from './local-kody-session.js'
import { defaultMockSessionId } from '../mock/mock-storage.js'
import { resetMockStorage } from '../mock/reset-mock-storage.js'

export async function findLocalPackageExport(input: {
	cwd?: string
	modulePath?: string
	exportKey?: string
}) {
	let manifest
	try {
		manifest = await loadPackageManifest(input.cwd)
	} catch {
		return null
	}
	if (!input.modulePath) return null
	const raw = JSON.parse(await readFile(manifest.packageJsonPath, 'utf8'))
	const exports =
		typeof raw.exports === 'string' ? { '.': raw.exports } : (raw.exports ?? {})
	const modulePath = await realpath(
		resolve(input.cwd ?? process.cwd(), input.modulePath),
	)
	const exportKey = input.exportKey?.trim().replace(/^\.\//, '')
	for (const [key, target] of Object.entries(exports)) {
		const conditional = target as { import?: unknown; default?: unknown } | null
		const path =
			typeof target === 'string'
				? target
				: (conditional?.import ?? conditional?.default)
		if (typeof path !== 'string') continue
		if (exportKey !== undefined) {
			if (key.replace(/^\.\//, '') === exportKey) return { manifest, key }
			continue
		}
		const exportedPath = await realpath(resolve(manifest.root, path)).catch(
			() => null,
		)
		if (exportedPath === modulePath) return { manifest, key }
	}
	return null
}

export async function executeLocalPackageExport(input: {
	export: NonNullable<Awaited<ReturnType<typeof findLocalPackageExport>>>
	params?: unknown
	conversationId?: string
	credentials?: CredentialCallMapInput
	onStatus?: (message: string) => void
	passthroughHosts?: ReadonlyArray<string>
	allowPrivateNetwork?: boolean
	resetStorage?: boolean
}) {
	if (input.resetStorage) {
		await resetMockStorage({
			sessionId: defaultMockSessionId(),
			cwd: input.export.manifest.root,
			onStatus: input.onStatus,
		})
	}
	const session = await resolveLocalKodySession({
		manifest: input.export.manifest,
		onStatus: input.onStatus,
		passthroughHosts: input.passthroughHosts,
		allowPrivateNetwork: input.allowPrivateNetwork,
	})
	if (!session) {
		throw new Error('Local Kody is unavailable for package export execution.')
	}
	try {
		if (!session.api) {
			throw new Error(
				'Restart kody dev to register a private local Kody API session. On Windows, use the default per-user cache under LOCALAPPDATA, without a KODY_CACHE_DIR override pointing elsewhere.',
			)
		}
		await session.sync()
		const suffix =
			input.export.key === '.'
				? ''
				: `/${input.export.key.replace(/^\.\//, '')}`
		const code = resolveExecuteInvokeCode(
			`kody:${input.export.manifest.name}${suffix}`,
		)
		const result = await runRemoteExecuteWithToken({
			code,
			params: input.params,
			conversationId: input.conversationId,
			credentials: input.credentials,
			apiUrl: session.api.origin,
			token: session.api.apiToken,
		})
		const structured = result.structuredContent as
			| Record<string, unknown>
			| undefined
		if (
			result.isError &&
			structured &&
			typeof structured.error === 'string' &&
			typeof structured.errorCode === 'string'
		) {
			const { error: message, errorCode: code, ...rest } = structured
			result.structuredContent = { ...rest, error: { code, message } }
		}
		return withLocalRanOn(result, session.ranOn)
	} finally {
		await session.close()
	}
}
