import { z } from 'zod'
import { invalidRequest, notFound } from '#worker/open-api/errors.ts'
import {
	listPackageSubscriptions,
	listPackageWebhooks,
	normalizePackageExportKey,
	normalizePackageWorkspacePath,
	resolvePackageExportPath,
} from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { resolveWorkspaceSourceFilePath } from '#worker/package-runtime/module-graph-paths.ts'

export const previewDispatchInputSchema = z
	.object({
		id: z.string().regex(/^[a-f0-9]{32}$/),
		surface: z.enum(['invoke', 'job', 'webhook', 'emit']),
		name: z.string().trim().min(1).max(512),
		body: z.string().max(102_400).optional(),
		dryRun: z.boolean().optional(),
		noWait: z.boolean().optional(),
	})
	.strict()

export type PreviewDispatchInput = z.infer<typeof previewDispatchInputSchema>

function previewDispatchTargets(
	manifest: AuthoredPackageJson,
	files: Record<string, string>,
) {
	const resolve = (path: string) =>
		resolveWorkspaceSourceFilePath({ files, path })
	const exports = new Map<string, string>()
	for (const key of Object.keys(manifest.exports)) {
		let path: string
		try {
			path = resolvePackageExportPath({ manifest, exportName: key })
		} catch {
			continue
		}
		const resolved = resolve(path)
		if (resolved) exports.set(key, resolved)
	}
	const jobs = new Map(
		Object.entries(manifest.kody.jobs ?? {}).map(([name, job]) => [
			name,
			resolve(normalizePackageWorkspacePath(job.entry)),
		]),
	)
	const webhooks = new Map(
		listPackageWebhooks(manifest).map((webhook) => [
			webhook.name,
			{ path: exports.get(webhook.exportName), inputMode: webhook.inputMode },
		]),
	)
	const subscriptions = new Map(
		listPackageSubscriptions(manifest).map(({ topic, handler }) => [
			topic,
			resolve(handler),
		]),
	)
	const paths = [
		...new Set([
			...exports.values(),
			...jobs.values(),
			...subscriptions.values(),
		]),
	].filter((path) => path !== null)
	return { exports, jobs, webhooks, subscriptions, paths }
}

export function planPreviewDispatch(
	input: PreviewDispatchInput,
	manifest: AuthoredPackageJson,
	files: Record<string, string>,
) {
	const targets = previewDispatchTargets(manifest, files)
	const webhook =
		input.surface === 'webhook' ? targets.webhooks.get(input.name) : undefined
	const path =
		input.surface === 'invoke'
			? targets.exports.get(normalizePackageExportKey(input.name))
			: input.surface === 'job'
				? targets.jobs.get(input.name)
				: input.surface === 'emit'
					? targets.subscriptions.get(input.name)
					: webhook?.path
	if (!path || !targets.paths.includes(path))
		throw notFound('No matching handler in the sealed preview.')
	if (
		(input.surface === 'webhook' || input.surface === 'emit') &&
		input.body === undefined
	)
		throw invalidRequest('This preview dispatch requires a body.')
	let params: unknown
	if (input.body !== undefined) {
		if (new TextEncoder().encode(input.body).length > 102_400)
			throw invalidRequest('Preview dispatch body exceeds the size limit.')
		try {
			params = JSON.parse(input.body)
		} catch {
			if (webhook?.inputMode !== 'request')
				throw invalidRequest('Preview dispatch body must be valid JSON.')
			params = null
		}
	}
	if (webhook?.inputMode === 'request') {
		params = {
			webhook: {
				packageKodyId: manifest.kody.id,
				name: input.name,
				receivedAt: new Date().toISOString(),
			},
			request: {
				method: 'POST',
				contentType: 'application/json',
				headers: { 'content-type': 'application/json' },
				body: input.body,
				json: params,
			},
			synthetic: true,
		}
	} else if (webhook?.inputMode === 'params') {
		params ??= {}
	} else if (input.surface === 'emit') {
		if (!params || typeof params !== 'object' || Array.isArray(params))
			throw invalidRequest('Preview event body must be a JSON object.')
		params = {
			...params,
			event: input.name,
			synthetic: true,
			idempotency_key:
				Reflect.get(params, 'idempotency_key') ??
				`synthetic:preview:${crypto.randomUUID()}`,
		}
	}
	return { path, params }
}

export function previewDispatchEntry(
	manifest: AuthoredPackageJson,
	files: Record<string, string>,
	appEntry: string,
) {
	const { paths } = previewDispatchTargets(manifest, files)
	if (paths.length === 0) return null
	let entry = '__kody_preview_entry__.js'
	while (Object.hasOwn(files, entry)) entry = '_' + entry
	const appModule = JSON.stringify('./' + appEntry)
	return {
		entry,
		source: `
import * as app from ${appModule}
export * from ${appModule}
export default Reflect.get(app, 'default') ?? app

export async function __kodyPreviewDispatch(path, params) {
	let module
	switch (path) {
		${paths.map((path) => `case ${JSON.stringify(path)}: module = await import(${JSON.stringify('./' + path)}); break;`).join('\n')}
		default: throw new Error('Handler not found in preview build.')
	}
	const handler = Reflect.get(module, 'default')
	if (typeof handler !== 'function') throw new Error('Preview handlers must default export a function.')
	return await handler(params)
}
`,
	}
}

export function previewServerSource(
	manifest: AuthoredPackageJson,
	files: Record<string, string>,
	entryPoint: string,
) {
	const dispatch = previewDispatchEntry(manifest, files, entryPoint)
	return dispatch
		? {
				sourceFiles: { ...files, [dispatch.entry]: dispatch.source },
				entryPoint: dispatch.entry,
			}
		: { sourceFiles: files, entryPoint }
}
