import { execFile } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import * as esbuild from 'esbuild'
import { ensureMsw } from './mock/ensure-msw.js'
import { packageMocksRelativePath } from './mock/load-package-mocks.js'
import { openApiRequest } from './open-api-client.js'
import { collectPackageCheckFiles } from './package-check-files.js'
import { loadPackageManifest } from './package-manifest.js'

const collection = '/v1/package-previews'
const execFileAsync = promisify(execFile)

async function bundleMocks(root: string) {
	const path = join(root, packageMocksRelativePath)
	try {
		await access(path)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
		throw error
	}
	const mswDir = await ensureMsw()
	const result = await esbuild.build({
		stdin: {
			resolveDir: root,
			contents: `
				import * as mocks from ${JSON.stringify(path)}
				import { getResponse, isPassthroughResponse } from 'msw'
				const handlers = mocks.handlers ?? mocks.default
				if (!Array.isArray(handlers)) throw new Error('Expected an array of MSW handlers.')
				export default { async fetch(request) {
					const response = await getResponse(handlers, request)
					return response && !isPassthroughResponse(response) ? response : Response.error()
				} }
			`,
		},
		nodePaths: [join(mswDir, '..')],
		bundle: true,
		format: 'esm',
		platform: 'browser',
		target: 'es2022',
		write: false,
	})
	return result.outputFiles[0]?.text
}

export async function runPreview(input: {
	args: Array<string>
	target?: string
	method?: string
	bodyPath?: string
	dryRun?: boolean
	noWait?: boolean
	follow?: boolean
	write?: (line: string) => void
	yes?: boolean
	resetStorage?: boolean
	confirm?: (question: string, defaultYes: boolean) => Promise<boolean>
	apiUrl: string
	org?: string
	token: () => Promise<string>
}) {
	const [action, id, ...rest] = input.args
	const dispatch =
		action === 'seed'
			? 'invoke'
			: action && ['invoke', 'job', 'webhook', 'emit'].includes(action)
				? action
				: null
	const valid =
		(action === 'list' && !id) ||
		(action === 'fetch' && id && rest.length === 1) ||
		(action === 'logs' && id && rest.length === 0) ||
		(dispatch && id && rest.length === 1) ||
		(action === 'storage' && id && rest[0] === 'inspect' && rest.length <= 3) ||
		(['create', 'delete', 'status', 'update'].includes(action ?? '') &&
			id &&
			rest.length === 0)
	if (!valid)
		throw new Error(
			'Use kody preview create, list, status, storage, fetch, logs, invoke, seed, job, webhook, emit, update, or delete.',
		)
	if (input.follow && action !== 'logs')
		throw new Error('--follow is only used with kody preview logs.')
	if (input.method && action !== 'fetch')
		throw new Error('--method is only used with kody preview fetch.')
	if (input.bodyPath && action !== 'fetch' && !dispatch)
		throw new Error('--body is only used with preview fetch or dispatch.')
	if ((input.dryRun || input.noWait) && !dispatch)
		throw new Error(
			'--dry-run and --no-wait are only used with preview dispatch.',
		)
	if ((dispatch === 'webhook' || dispatch === 'emit') && !input.bodyPath)
		throw new Error('Preview webhook and emit require --body.')
	if (input.target && action !== 'create')
		throw new Error('--target is only used with kody preview create.')
	if (input.resetStorage && action !== 'update')
		throw new Error('--reset-storage is only used with kody preview update.')
	if (input.yes && action !== 'delete' && !input.resetStorage)
		throw new Error(
			'--yes is only used with kody preview delete or update --reset-storage.',
		)
	if (
		action === 'create' &&
		input.target !== undefined &&
		input.target !== 'mock'
	) {
		throw new Error(
			input.target === 'prod'
				? 'Prod previews require explicit owner grant approval and are not available yet.'
				: 'Preview target must be mock or prod.',
		)
	}
	const request = async (
		method: string,
		path: string,
		body?: Record<string, unknown>,
		query?: Record<string, unknown>,
	) =>
		openApiRequest({
			method,
			path,
			body,
			query,
			apiUrl: input.apiUrl,
			org: input.org,
			token: await input.token(),
		})
	if (action === 'list') return request('GET', collection)
	if (action !== 'create' && (!id || !/^[a-f0-9]{32}$/.test(id)))
		throw new Error('Invalid preview ID.')
	const item = `${collection}/${id}`
	if (action === 'status') return request('GET', item)
	if (dispatch)
		return request('POST', `${item}/dispatch`, {
			surface: dispatch,
			name: rest[0],
			body: input.bodyPath ? await readFile(input.bodyPath, 'utf8') : undefined,
			dryRun: input.dryRun || undefined,
			noWait: input.noWait || undefined,
		})
	if (action === 'logs') {
		if (!input.follow) return request('GET', `${item}/logs`)
		if (!input.write)
			throw new Error('Preview log following needs an output stream.')
		let after: number | undefined
		for (;;) {
			const page = (await request('GET', `${item}/logs`, undefined, {
				after,
			})) as {
				runs: Array<unknown>
				next_after: number | null
			}
			for (const run of page.runs) input.write(`${JSON.stringify(run)}\n`)
			after = page.next_after ?? after
			await delay(1000)
		}
	}
	if (action === 'fetch')
		return request('POST', `${item}/fetch`, {
			path: rest[0],
			method: input.method?.toUpperCase(),
			body: input.bodyPath ? await readFile(input.bodyPath, 'utf8') : undefined,
		})
	if (action === 'storage')
		return request('GET', `${item}/storage`, undefined, {
			bucket: rest[1],
			after: rest[2],
		})
	if (action === 'delete' || input.resetStorage) {
		if (!input.yes) {
			if (!input.confirm)
				throw new Error(
					'Use --yes to confirm preview deletion or storage reset without a prompt.',
				)
			const question =
				action === 'delete'
					? `Delete preview ${id}?`
					: `Reset storage for preview ${id}?`
			if (!(await input.confirm(question, false)))
				return action === 'delete'
					? { id, revoked: false }
					: { id, updated: false }
		}
		if (action === 'delete') return request('DELETE', item)
	}
	let digest: string | undefined
	if (action === 'update') {
		const status = await request('GET', item)
		digest =
			status &&
			typeof status === 'object' &&
			'artifact_digest' in status &&
			typeof status.artifact_digest === 'string'
				? status.artifact_digest
				: undefined
		if (!digest) throw new Error('Preview does not have an active revision.')
	}
	const { root } = await loadPackageManifest()
	const [{ stdout }, { files, binaryContents }, mockModule] = await Promise.all(
		[
			execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root }),
			collectPackageCheckFiles(root),
			bundleMocks(root),
		],
	)
	const artifact = {
		sourceCommit: stdout.trim(),
		sourceFiles: files,
		binaryContents,
		mockModule,
	}
	return action === 'update'
		? request('PUT', item, {
				...artifact,
				expectedArtifactDigest: digest,
				...(input.resetStorage && { resetStorage: true, confirm: true }),
			})
		: request('POST', collection, {
				...artifact,
				packageId: id,
				target: 'mock',
			})
}
