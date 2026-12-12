import { z } from 'zod'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	AuthorizationError,
	authorizePackageRead,
	authorizePackageWrite,
} from '#worker/authorization/authorize.ts'
import { listOrgIntegrationApiBaseUrls } from '#worker/integrations/repo.ts'
import { maxPackagePreviewUploadBytes } from '#worker/open-api/api-body-limits.ts'
import { authenticateApiRequest } from '#worker/open-api/authenticate.ts'
import { ApiError, invalidRequest, notFound } from '#worker/open-api/errors.ts'
import { readJsonBody } from '#worker/open-api/request-params.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	getPackageAppClientEntryPath,
	getPackageAppEntryPath,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { buildKodyAppBundle } from '#worker/package-runtime/module-graph-bundle-builders.ts'
import { buildKodyAppClientBundle } from '#worker/package-runtime/module-graph-client-bundle.ts'
import { hydrateKodyRuntimeModules } from '#worker/package-runtime/module-graph-hydration.ts'
import { persistPackagePreviewArtifact } from './artifact.ts'
import { packagePreviewOpenUrl } from './origin.ts'
import {
	getActivePackagePreview,
	listActivePackagePreviews,
	reservePackagePreview,
	revokePackagePreview,
} from './repo.ts'

const collection = '/v1/package-previews'
const item = /^\/v1\/package-previews\/([a-f0-9]{32})$/
const createSchema = z
	.object({
		packageId: z.string().min(1),
		sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
		target: z.enum(['mock', 'prod']).default('mock'),
		ttlSeconds: z
			.number()
			.int()
			.min(1)
			.max(30 * 86_400)
			.optional(),
		sourceFiles: z.record(z.string(), z.string()),
		binaryContents: z.record(z.string(), z.string()).default({}),
		mockModule: z.string().min(1).optional(),
	})
	.strict()

export async function handlePackagePreviewApi(
	input: Parameters<typeof authenticateApiRequest>[0] & { url: URL },
) {
	const { env, request, url, appOrigin } = input
	const id = item.exec(url.pathname)?.[1]
	if (url.pathname !== collection && !id) return null
	const ctx = await authenticateApiRequest(input)
	const caller = ctx.callerContext.request
	const orgId = caller?.org.id
	const creatorUserId = ctx.callerContext.user.userId
	if (!orgId || !caller.membership)
		throw notFound('Preview organization not found.')
	const db = env.APP_DB
	const write = <T>(operation: string, run: () => Promise<T>) =>
		withAccountWriteLease({
			db,
			env,
			stableUserId: personalOrgIdForPerson(ctx.callerContext.user),
			holder: `api:${operation}`,
			write: run,
		})
	const json = (value: unknown, status = 200) =>
		Response.json(value, {
			status,
			headers: { 'Cache-Control': 'private, no-store' },
		})
	if (id && request.method === 'DELETE') {
		const row = await getActivePackagePreview({ db, id })
		if (!row || row.org_id !== orgId) throw notFound('Preview not found.')
		await authorizePackageWrite(
			{ env, request: caller },
			{ id: row.source_package_id, userId: orgId },
		)
		return write('packagePreviewDelete', async () => {
			if (!(await revokePackagePreview({ db, id, orgId })))
				throw notFound('Preview not found.')
			return json({ id, revoked: true })
		})
	}
	if (!id && request.method === 'GET') {
		const previews = []
		for (const row of await listActivePackagePreviews({ db, orgId })) {
			try {
				await authorizePackageRead(
					{ env, request: caller },
					{ id: row.source_package_id, userId: orgId },
				)
			} catch (error) {
				if (!(error instanceof AuthorizationError)) throw error
				continue
			}
			if (row.artifact_digest)
				previews.push({ ...row, url: packagePreviewOpenUrl(env, row.id) })
		}
		return json({ previews })
	}
	if (id || request.method !== 'POST') {
		throw new ApiError({
			status: 405,
			code: 'method_not_allowed',
			message: 'Method not allowed.',
		})
	}
	const body = await readJsonBody(request, maxPackagePreviewUploadBytes)
	if (body.kind === 'too_large') {
		throw new ApiError({
			status: 413,
			code: 'payload_too_large',
			message: `Preview upload exceeds ${maxPackagePreviewUploadBytes} bytes.`,
		})
	}
	if (body.kind !== 'ok')
		throw invalidRequest('Expected a JSON preview under the API upload limit.')
	const parsed = createSchema.safeParse(body.body)
	if (!parsed.success)
		throw invalidRequest('Invalid preview build.', parsed.error.issues)
	const {
		packageId,
		target,
		sourceCommit,
		sourceFiles,
		binaryContents,
		mockModule,
		ttlSeconds,
	} = parsed.data
	if (target !== 'mock')
		throw invalidRequest(
			'Prod previews require explicit owner grant approval and are not available yet.',
		)
	const pkg = await getSavedPackageById(db, { userId: orgId, packageId })
	if (!pkg) throw notFound('Source package not found.')
	await authorizePackageWrite({ env, request: caller }, pkg)
	const files: Record<string, string> = Object.assign(
		Object.create(null),
		sourceFiles,
	)
	for (const path of [...Object.keys(files), ...Object.keys(binaryContents)]) {
		if (
			path.includes('\\') ||
			path
				.split('/')
				.some(
					(part) => !part || part === '.' || part === '..' || part === '.git',
				)
		)
			throw invalidRequest('Invalid source file path.')
	}
	for (const [path, base64] of Object.entries(binaryContents)) {
		if (path in files) throw invalidRequest('Source file appears twice.')
		try {
			files[path] = bytesToSnapshotString(base64ToBytes(base64), path)
		} catch {
			throw invalidRequest('Invalid binary source file.')
		}
	}
	const manifest = parseAuthoredPackageJson({
		content: files['package.json'] ?? '',
	})
	const entryPoint = getPackageAppEntryPath(manifest)
	if (!entryPoint)
		throw invalidRequest('Preview source must declare kody.app.entry.')
	if (manifest.kody.id !== pkg.kodyId)
		throw invalidRequest('Preview source does not match the saved package.')
	return write('packagePreviewCreate', async () => {
		const previewId = crypto.randomUUID().replaceAll('-', '')
		const reservation = await reservePackagePreview({
			db,
			id: previewId,
			orgId,
			creatorUserId,
			sourcePackageId: pkg.id,
			sourceId: pkg.sourceId,
			sourceCommit,
			ttlSeconds,
		})
		if (!reservation)
			throw new ApiError({
				status: 409,
				code: 'conflict',
				message: 'No preview slot is available.',
			})
		try {
			const clientEntry = getPackageAppClientEntryPath(manifest)
			const [bundle, client, mockIntegrationApiBaseUrls] = await Promise.all([
				buildKodyAppBundle({
					env,
					baseUrl: appOrigin,
					userId: orgId,
					rootPackageId: pkg.id,
					rootManifest: manifest,
					sourceFiles: files,
					entryPoint,
				}),
				clientEntry
					? buildKodyAppClientBundle({
							env,
							rootManifest: manifest,
							sourceFiles: files,
							entryPoint: clientEntry,
						})
					: null,
				listOrgIntegrationApiBaseUrls({ db, orgId }),
			])
			const hydrated = await hydrateKodyRuntimeModules({
				env,
				baseUrl: appOrigin,
				userId: orgId,
				modules: bundle.modules,
			})
			const row = await persistPackagePreviewArtifact({
				env,
				id: previewId,
				orgId,
				creatorUserId,
				sourceCommit,
				artifact: {
					manifest,
					bundle: { ...bundle, hydrated },
					client,
					mockIntegrationApiBaseUrls,
					sourceFiles: files,
					...(mockModule && {
						mocks: {
							mainModule: 'mock.js',
							modules: { 'mock.js': mockModule },
						},
					}),
				},
			})
			if (!row) throw notFound('Preview reservation expired or was revoked.')
			return json({ ...row, url: packagePreviewOpenUrl(env, previewId) }, 201)
		} catch (error) {
			await revokePackagePreview({ db, id: previewId, orgId })
			throw error
		}
	})
}
