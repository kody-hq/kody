import { readFile, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { loadPackageManifest } from '../package-manifest.js'
import { resolveExecuteInvokeCode } from '../invoke-passthrough.js'
import { runRemoteExecuteWithToken } from '../remote-execute.js'
import type { CredentialCallMapInput } from '../credential-call-map.js'
import type { ToolCallResult } from '../tool-result.js'
import {
	describeLocalKodyRun,
	resolveLocalKodySession,
} from './local-kody-session.js'
import { localKodyStateDir } from './local-kody.js'
import { StructuredCliError } from '../structured-error.js'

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
		const stateDir = localKodyStateDir(input.export.manifest.root)
		throw new StructuredCliError({
			code: 'local_package_storage_reset_requires_stop',
			message: `--reset-storage cannot reset the shared local package store. It lives in the package dev-state directory: ${stateDir}`,
			fix: `Stop kody dev, then delete that directory: ${stateDir}`,
			target: 'mock',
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
		return asLocalKodyRun(
			await runRemoteExecuteWithToken({
				code,
				params: input.params,
				conversationId: input.conversationId,
				credentials: input.credentials,
				apiUrl: session.api.origin,
				token: session.api.apiToken,
			}),
			session.ranOn,
		)
	} finally {
		await session.close()
	}
}

/**
 * Local Kody runs the hosted workers, so its execute response says the run
 * was on Kody cloud and carries the local account's execute allowance. Say
 * where it ran instead, and drop the allowance: it is not hosted quota.
 */
function asLocalKodyRun(result: ToolCallResult, via: string): ToolCallResult {
	const structured =
		result.structuredContent !== null &&
		typeof result.structuredContent === 'object' &&
		!Array.isArray(result.structuredContent)
			? (result.structuredContent as Record<string, unknown>)
			: null
	if (!structured) return result
	const { usage: _usage, ranOn, ...rest } = structured
	const content = [...result.content]
	const hostedName =
		ranOn !== null &&
		typeof ranOn === 'object' &&
		typeof (ranOn as { name?: unknown }).name === 'string'
			? (ranOn as { name: string }).name
			: null
	for (let index = content.length - 1; hostedName && index >= 0; index--) {
		const text = content[index]?.type === 'text' ? content[index]?.text : null
		if (
			text?.startsWith(`Ran on ${hostedName}`) ||
			text?.startsWith(`Running on ${hostedName}`)
		) {
			content.splice(index, 1)
			break
		}
	}
	return {
		...result,
		content: [
			...content,
			{ type: 'text', text: `${describeLocalKodyRun(via)}.` },
		],
		structuredContent: {
			...rest,
			ranOn: { kind: 'local', id: 'local', name: 'local Kody', via },
		},
	}
}
