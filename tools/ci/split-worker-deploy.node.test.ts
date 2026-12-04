import { expect, test, vi } from 'vitest'
import {
	deploymentServesVersionFully,
	findVersionIdByTag,
	isMissingWorkerUploadError,
	isPendingDurableObjectMigrationUploadError,
	parseUploadedVersionId,
	runSplitWorkerDeploy,
	shouldUseSplitDeploy,
	splitDeployArgs,
} from './split-worker-deploy.ts'
import type { WranglerDeployRunResult } from './retry-classifiers.ts'
import { runUnifiedPermissions } from '../unified-permissions.ts'

const versionId = '3a6da96b-6da8-4393-b906-8ede58c99374'
const tag = 'gh-123-1'
const deployArgs = [
	'deploy',
	'--config',
	'dist/server/wrangler.json',
	'--var',
	'APP_COMMIT_SHA:abc',
	'--outdir',
	'.wrangler/sentry-bundle',
	'--upload-source-maps',
	'--name',
	'kody-production',
]
const unknownError10013 =
	'✘ [ERROR] A request to the Cloudflare API (/accounts/a/workers/scripts/kody-production/deployments) failed.\n  An unknown error has occurred. [code: 10013]'

function ok(output = ''): WranglerDeployRunResult {
	return { status: 0, output, errorMessage: '' }
}
function failed(output: string): WranglerDeployRunResult {
	return { status: 1, output, errorMessage: '' }
}

function harness(responses: {
	upload?: Array<WranglerDeployRunResult>
	deploy?: Array<WranglerDeployRunResult>
	triggers?: Array<WranglerDeployRunResult>
	classic?: Array<WranglerDeployRunResult>
	list?: Array<string>
	status?: Array<string>
}) {
	const calls: Array<Array<string>> = []
	const take = (queue: Array<WranglerDeployRunResult> | undefined) =>
		queue?.shift() ?? ok()
	const run = (_command: string, args: ReadonlyArray<string>) => {
		calls.push([...args])
		if (args[0] === 'versions' && args[1] === 'upload')
			return take(responses.upload)
		if (args[0] === 'versions' && args[1] === 'deploy')
			return take(responses.deploy)
		if (args[0] === 'triggers') return take(responses.triggers)
		if (args[0] === 'deploy') return take(responses.classic)
		throw new Error(`unexpected ${args.join(' ')}`)
	}
	const readRun = (_command: string, args: ReadonlyArray<string>) => {
		calls.push([...args])
		if (args[0] === 'versions' && args[1] === 'list') {
			return ok(responses.list?.shift() ?? '[]')
		}
		return ok(responses.status?.shift() ?? '{"versions":[]}')
	}
	return { calls, run, readRun }
}

const baseInput = {
	command: 'wrangler',
	args: deployArgs,
	env: {},
	tag,
	message: 'f5effa8dc3',
	sleep: async () => {},
	log: () => {},
	readOutputFile: async () => '',
}

test('logs grants written per apply page and verifies orgs with bounded concurrency', async () => {
	const orgIds = ['org-a', 'org-b', 'org-c', 'org-d', 'org-e']
	const pages = ['org-a', ...orgIds]
	const verified: Array<string> = []
	let pageIndex = 0
	let activeVerifications = 0
	let peakVerifications = 0
	const log = vi.spyOn(console, 'log').mockImplementation(() => {})
	const fetchMock = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(async (_url, init) => {
			const body = JSON.parse(String(init?.body))
			if (body.verify) {
				expect(pageIndex).toBe(pages.length)
				verified.push(body.orgId)
				activeVerifications += 1
				peakVerifications = Math.max(peakVerifications, activeVerifications)
				await Promise.resolve()
				activeVerifications -= 1
				return Response.json({ failures: [], enablements: [] })
			}
			expect(body.apply).toBe(true)
			const orgId = pages[pageIndex++]
			return Response.json({
				orgId,
				nextCursor:
					pageIndex < pages.length ? { orgId, afterGrant: null } : null,
				applied: pageIndex === 1 ? 2 : 0,
				written: 5,
			})
		})
	try {
		await runUnifiedPermissions({
			url: 'https://example.test',
			cookieSecret: 'fixture',
			mode: 'apply',
		})
		expect(verified).toEqual(orgIds)
		expect(peakVerifications).toBe(4)
		expect(
			log.mock.calls.slice(0, pages.length).map(([line]) => {
				const { orgId, grantsWritten } = JSON.parse(line)
				return [orgId, grantsWritten]
			}),
		).toEqual(pages.map((orgId, index) => [orgId, index === 0 ? 2 : 0]))
	} finally {
		fetchMock.mockRestore()
		log.mockRestore()
	}
})

test.each([
	{ failures: ['unexpected delta'], enablements: [] },
	{ failures: [], enablements: [{ id: 'cron', change: 'lost' }] },
])(
	'a parity failure on the uploaded version prevents promotion (%j)',
	async (parity) => {
		const { calls, readRun, run } = harness({
			upload: [ok(`Worker Version ID: ${versionId}`)],
		})
		const fetched: string[] = []
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (url, init) => {
				fetched.push(String(url))
				if (String(url).startsWith('https://api.cloudflare.com/')) {
					return Response.json({
						result: {
							subdomain: {
								previews_enabled: true,
								preview_url_suffix: '-kody-production.example.workers.dev',
							},
						},
					})
				}
				const body = JSON.parse(String(init?.body))
				return Response.json(
					body.verify ? parity : { orgId: 'org-a', nextCursor: null },
				)
			})
		try {
			const result = await runSplitWorkerDeploy({
				...baseInput,
				run,
				readRun,
				env: {
					KODY_UNIFIED_PERMISSIONS_WORKER: 'kody-production',
					COOKIE_SECRET: 'fixture',
					CLOUDFLARE_ACCOUNT_ID: 'fixture',
					CLOUDFLARE_API_TOKEN: 'fixture',
				},
			})
			expect(result.errorMessage).toMatch(/Unified permissions parity failed/)
			expect(fetched.slice(1)).toEqual(
				Array(2).fill(
					'https://3a6da96b-kody-production.example.workers.dev/__maintenance/unified-permissions',
				),
			)
			expect(calls.some((args) => args[1] === 'deploy')).toBe(false)
		} finally {
			fetchMock.mockRestore()
		}
	},
)

test('promotes without a version URL so the workflow can gate the deployed origin', async () => {
	const { calls, readRun, run } = harness({
		upload: [ok(`Worker Version ID: ${versionId}`)],
		deploy: [ok('Deployed')],
	})
	const fetchMock = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(
			Response.json({ result: { subdomain: { previews_enabled: false } } }),
		)
	try {
		const result = await runSplitWorkerDeploy({
			...baseInput,
			run,
			readRun,
			env: {
				KODY_UNIFIED_PERMISSIONS_WORKER: 'kody-production',
				COOKIE_SECRET: 'fixture',
				CLOUDFLARE_ACCOUNT_ID: 'fixture',
				CLOUDFLARE_API_TOKEN: 'fixture',
			},
		})
		expect(result.status).toBe(0)
		expect(calls.some((args) => args[1] === 'deploy')).toBe(true)
		expect(fetchMock).toHaveBeenCalledTimes(1)
	} finally {
		fetchMock.mockRestore()
	}
})

test('splitDeployArgs keeps every flag for upload and only target flags for deploy', () => {
	const split = splitDeployArgs([...deployArgs, '--env', 'production'])
	expect(split.uploadArgs.slice(0, 2)).toEqual(['versions', 'upload'])
	expect(split.uploadArgs).toContain('--upload-source-maps')
	expect(split.targetArgs).toEqual([
		'--config',
		'dist/server/wrangler.json',
		'--name',
		'kody-production',
		'--env',
		'production',
	])
	expect(splitDeployArgs(['deploy', '--config=a.json']).targetArgs).toEqual([
		'--config=a.json',
	])
})

test('shouldUseSplitDeploy needs the tag env, a deploy command, and no dry run', () => {
	expect(shouldUseSplitDeploy(deployArgs, { KODY_SPLIT_DEPLOY_TAG: tag })).toBe(
		true,
	)
	expect(shouldUseSplitDeploy(deployArgs, {})).toBe(false)
	expect(
		shouldUseSplitDeploy([...deployArgs, '--dry-run'], {
			KODY_SPLIT_DEPLOY_TAG: tag,
		}),
	).toBe(false)
	expect(
		shouldUseSplitDeploy(['versions', 'upload'], {
			KODY_SPLIT_DEPLOY_TAG: tag,
		}),
	).toBe(false)
})

test('parseUploadedVersionId prefers the wrangler output file, then the console line', () => {
	const file = `${JSON.stringify({ type: 'wrangler-session' })}\n${JSON.stringify({ type: 'version-upload', version_id: versionId })}\n`
	expect(parseUploadedVersionId(file, '')).toBe(versionId)
	expect(
		parseUploadedVersionId(
			'',
			`Uploaded kody-production\nWorker Version ID: ${versionId}\n`,
		),
	).toBe(versionId)
	expect(parseUploadedVersionId('', 'nothing')).toBeNull()
})

test('findVersionIdByTag and deploymentServesVersionFully read wrangler JSON', () => {
	const versions = [
		{
			id: 'old',
			annotations: { 'workers/tag': tag },
			metadata: { created_on: '2026-10-23T15:00:00Z' },
		},
		{
			id: versionId,
			annotations: { 'workers/tag': tag },
			metadata: { created_on: '2026-10-23T15:25:24Z' },
		},
		{
			id: 'other',
			annotations: { 'workers/tag': 'gh-1-1' },
			metadata: { created_on: '2026-10-23T16:00:00Z' },
		},
	]
	expect(findVersionIdByTag(versions, tag)).toBe(versionId)
	expect(findVersionIdByTag(versions, 'missing')).toBeNull()
	expect(
		deploymentServesVersionFully(
			{ versions: [{ version_id: versionId, percentage: 100 }] },
			versionId,
		),
	).toBe(true)
	expect(
		deploymentServesVersionFully(
			{ versions: [{ version_id: versionId, percentage: 10 }] },
			versionId,
		),
	).toBe(false)
})

test('a 10013 on versions deploy retries the same version without re-uploading', async () => {
	const h = harness({
		upload: [ok(`Worker Version ID: ${versionId}`)],
		deploy: [failed(unknownError10013), ok('Deployed')],
	})
	const result = await runSplitWorkerDeploy({
		...baseInput,
		run: h.run,
		readRun: h.readRun,
	})
	expect(result.status).toBe(0)
	expect(result.versionId).toBe(versionId)
	const uploads = h.calls.filter((args) => args[1] === 'upload')
	expect(uploads).toHaveLength(1)
	expect(uploads[0]).toEqual(
		expect.arrayContaining(['--tag', tag, '--message', 'f5effa8dc3']),
	)
	const deploys = h.calls.filter(
		(args) => args[0] === 'versions' && args[1] === 'deploy',
	)
	expect(deploys).toHaveLength(2)
	for (const args of deploys) {
		expect(args[2]).toBe(`${versionId}@100%`)
		expect(args).toContain('--yes')
	}
	expect(h.calls.at(-1)?.slice(0, 2)).toEqual(['triggers', 'deploy'])
})

test('a version already uploaded with this tag is reused instead of uploading again', async () => {
	const h = harness({
		list: [
			`▲ [WARNING] Multiple environments are defined [code: 1]\n${JSON.stringify([{ id: versionId, annotations: { 'workers/tag': tag } }], null, 2)}\n▲ [WARNING] trailing [note]`,
		],
	})
	const result = await runSplitWorkerDeploy({
		...baseInput,
		run: h.run,
		readRun: h.readRun,
	})
	expect(result.status).toBe(0)
	expect(h.calls.some((args) => args[1] === 'upload')).toBe(false)
	expect(h.calls.find((args) => args[1] === 'deploy')?.[2]).toBe(
		`${versionId}@100%`,
	)
})

test('a deploy error whose deployment actually landed is treated as success', async () => {
	const h = harness({
		upload: [ok(`Worker Version ID: ${versionId}`)],
		deploy: [failed('fetch failed')],
		status: [
			JSON.stringify({
				versions: [{ version_id: versionId, percentage: 100 }],
			}),
		],
	})
	const result = await runSplitWorkerDeploy({
		...baseInput,
		run: h.run,
		readRun: h.readRun,
	})
	expect(result.status).toBe(0)
	expect(
		h.calls.filter((args) => args[1] === 'deploy' && args[0] === 'versions'),
	).toHaveLength(1)
})

test('non-retryable deploy failures stop and report the undeployed version', async () => {
	const lines: Array<string> = []
	const h = harness({
		upload: [ok(`Worker Version ID: ${versionId}`)],
		deploy: [failed('Authentication error [code: 10000]')],
	})
	const result = await runSplitWorkerDeploy({
		...baseInput,
		run: h.run,
		readRun: h.readRun,
		log: (line) => lines.push(line),
	})
	expect(result.status).toBe(1)
	expect(result.versionId).toBe(versionId)
	expect(lines.join('\n')).toContain(
		`${versionId} (tag ${tag}) was uploaded but is NOT deployed`,
	)
	expect(h.calls.some((args) => args[0] === 'triggers')).toBe(false)
})

test('a failed upload that still created the tagged version deploys that version', async () => {
	const h = harness({
		upload: [failed('Received a malformed response from the API')],
		list: [
			'[]',
			JSON.stringify([{ id: versionId, annotations: { 'workers/tag': tag } }]),
		],
	})
	const result = await runSplitWorkerDeploy({
		...baseInput,
		run: h.run,
		readRun: h.readRun,
	})
	expect(result.status).toBe(0)
	expect(h.calls.filter((args) => args[1] === 'upload')).toHaveLength(1)
})

test('pending Durable Object migrations fall back to the atomic wrangler deploy', async () => {
	const h = harness({
		upload: [
			failed(
				'This Worker has a pending Durable Object migration, which cannot be applied by `wrangler versions upload`.',
			),
		],
		classic: [ok('Current Version ID: x')],
	})
	const result = await runSplitWorkerDeploy({
		...baseInput,
		run: h.run,
		readRun: h.readRun,
	})
	expect(result.status).toBe(0)
	expect(result.mode).toBe('classic-migration')
	expect(h.calls.at(-1)).toEqual(deployArgs)
	expect(isPendingDurableObjectMigrationUploadError('nope')).toBe(false)
	expect(
		isMissingWorkerUploadError(
			'This Worker does not exist on your account. [code: 10007]',
		),
	).toBe(true)
})
