import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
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
	yes?: boolean
	confirm?: (question: string, defaultYes: boolean) => Promise<boolean>
	apiUrl: string
	org?: string
	token: () => Promise<string>
}) {
	const [action, id, ...rest] = input.args
	const valid =
		(action === 'list' && !id) ||
		((action === 'create' || action === 'delete') && id && rest.length === 0)
	if (!valid)
		throw new Error(
			'Use kody preview create <package-id>, list, or delete <preview-id>.',
		)
	if (input.target && action !== 'create')
		throw new Error('--target is only used with kody preview create.')
	if (input.yes && action !== 'delete')
		throw new Error('--yes is only used with kody preview delete.')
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
	) =>
		openApiRequest({
			method,
			path,
			body,
			apiUrl: input.apiUrl,
			org: input.org,
			token: await input.token(),
		})
	if (action === 'list') return request('GET', collection)
	if (action === 'delete') {
		if (!id || !/^[a-f0-9]{32}$/.test(id))
			throw new Error('Invalid preview ID.')
		if (!input.yes) {
			if (!input.confirm)
				throw new Error(
					'Use --yes to confirm preview deletion without a prompt.',
				)
			if (!(await input.confirm(`Delete preview ${id}?`, false)))
				return { id, revoked: false }
		}
		return request('DELETE', `${collection}/${id}`)
	}
	const { root } = await loadPackageManifest()
	const [{ stdout }, { files, binaryContents }, mockModule] = await Promise.all(
		[
			execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root }),
			collectPackageCheckFiles(root),
			bundleMocks(root),
		],
	)
	return request('POST', collection, {
		packageId: id,
		sourceCommit: stdout.trim(),
		target: 'mock',
		sourceFiles: files,
		binaryContents,
		mockModule,
	})
}
