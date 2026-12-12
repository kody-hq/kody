import { z } from 'zod'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	AuthorizationError,
	authorizePackageRead,
	authorizePackageWrite,
} from '#worker/authorization/authorize.ts'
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
import {
	persistPackagePreviewArtifact,
	replacePackagePreviewArtifact,
} from './artifact.ts'
import { packagePreviewOpenUrl } from './origin.ts'
import { fetchPackagePreview, previewFetchSchema } from './fetch.ts'
import {
	previewDispatchEntry,
	previewDispatchInputSchema,
} from './dispatch-plan.ts'
import { dispatchPackagePreview } from './dispatch.ts'
import { previewLogsSchema, readPreviewLogs } from './logs.ts'
import {
	getActivePackagePreview,
	getLatestPreviewRun,
	listActivePackagePreviews,
	reservePackagePreview,
	revokePackagePreview,
} from './repo.ts'
import {
	inspectPreviewStorage,
	previewStorageInspectSchema,
} from './storage-inspect.ts'

const collection = '/v1/package-previews'
const item =
	/^\/v1\/package-previews\/([a-f0-9]{32})(?:\/(storage|fetch|logs|dispatch))?$/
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
const updateSchema = createSchema
	.omit({ packageId: true, ttlSeconds: true, target: true })
	.extend({
		expectedArtifactDigest: z.string().regex(/^[a-f0-9]{64}$/),
		resetStorage: z.boolean().default(false),
		confirm: z.literal(true).optional(),
	})

export async function handlePackagePreviewApi(
	input: Parameters<typeof authenticateApiRequest>[0] & { url: URL },
) {
	const { env, request, url, appOrigin } = input
	const [, id, action] = item.exec(url.pathname) ?? []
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
	if (id && action === 'logs' && request.method === 'GET') {
		const after = url.searchParams.get('after')
		const parsed = previewLogsSchema.safeParse({
			id,
			after:
				after === null ? undefined : /^\d+$/.test(after) ? Number(after) : NaN,
		})
		if (!parsed.success)
			throw invalidRequest('Invalid preview log cursor.', parsed.error.issues)
		return json(await readPreviewLogs({ env, request: caller }, parsed.data))
	}
	if (id && action === 'storage' && request.method === 'GET') {
		const parsed = previewStorageInspectSchema.safeParse({
			id,
			bucket: url.searchParams.get('bucket') ?? undefined,
			after: url.searchParams.get('after') ?? undefined,
		})
		if (!parsed.success)
			throw invalidRequest(
				'Invalid preview storage query.',
				parsed.error.issues,
			)
		return json(
			await inspectPreviewStorage({ env, request: caller }, parsed.data),
		)
	}
	if (id && action === 'fetch' && request.method === 'POST') {
		const body = await readJsonBody(request)
		if (body.kind !== 'ok')
			throw invalidRequest(
				'Expected a JSON preview fetch request under the API limit.',
			)
		const parsed = previewFetchSchema.omit({ id: true }).safeParse(body.body)
		if (!parsed.success)
			throw invalidRequest(
				'Invalid preview fetch request.',
				parsed.error.issues,
			)
		return write('packagePreviewFetch', async () =>
			json(await fetchPackagePreview(env, caller, { ...parsed.data, id })),
		)
	}
	if (id && action === 'dispatch' && request.method === 'POST') {
		const body = await readJsonBody(request)
		if (body.kind !== 'ok')
			throw invalidRequest(
				'Expected a JSON preview dispatch request under the API limit.',
			)
		const parsed = previewDispatchInputSchema
			.omit({ id: true })
			.safeParse(body.body)
		if (!parsed.success)
			throw invalidRequest(
				'Invalid preview dispatch request.',
				parsed.error.issues,
			)
		const dispatch = async () => {
			const result = await dispatchPackagePreview(env, caller, {
				...parsed.data,
				id,
			})
			return json(result, result.status === 'accepted' ? 202 : 200)
		}
		return parsed.data.dryRun
			? dispatch()
			: write('packagePreviewDispatch', dispatch)
	}
	if (action)
		throw new ApiError({
			status: 405,
			code: 'method_not_allowed',
			message: 'Method not allowed.',
		})
	const existing = id ? await getActivePackagePreview({ db, id }) : null
	if (id && existing?.org_id !== orgId) throw notFound('Preview not found.')
	if (existing && request.method === 'GET') {
		await authorizePackageRead(
			{ env, request: caller },
			{ id: existing.source_package_id, userId: orgId },
		)
		return json({
			...existing,
			url: packagePreviewOpenUrl(env, existing.id),
			build_status: existing.artifact_digest ? 'ready' : 'building',
			latest_run: existing.artifact_digest
				? await getLatestPreviewRun({
						db,
						id: existing.id,
						artifactDigest: existing.artifact_digest,
					})
				: null,
		})
	}
	if (existing && request.method === 'DELETE') {
		await authorizePackageWrite(
			{ env, request: caller },
			{ id: existing.source_package_id, userId: orgId },
		)
		return write('packagePreviewDelete', async () => {
			if (!(await revokePackagePreview({ db, id: existing.id, orgId })))
				throw notFound('Preview not found.')
			return json({ id: existing.id, revoked: true })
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
	if (request.method !== (existing ? 'PUT' : 'POST')) {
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
	const parsed = existing
		? updateSchema.safeParse(body.body)
		: createSchema.safeParse(body.body)
	if (!parsed.success)
		throw invalidRequest('Invalid preview build.', parsed.error.issues)
	const { sourceCommit, sourceFiles, binaryContents, mockModule } = parsed.data
	const update = 'expectedArtifactDigest' in parsed.data ? parsed.data : null
	const create = 'packageId' in parsed.data ? parsed.data : null
	if (update?.resetStorage && !update.confirm)
		throw invalidRequest(
			'Preview storage reset requires explicit confirmation.',
		)
	const target = existing?.target ?? create?.target
	if (target !== 'mock')
		throw invalidRequest(
			'Prod previews require explicit owner grant approval and are not available yet.',
		)
	const packageId = existing?.source_package_id ?? create?.packageId
	if (!packageId) throw notFound('Source package not found.')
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
	return write(
		update ? 'packagePreviewUpdate' : 'packagePreviewCreate',
		async () => {
			const previewId = existing?.id ?? crypto.randomUUID().replaceAll('-', '')
			const reservation =
				existing ??
				(await reservePackagePreview({
					db,
					id: previewId,
					orgId,
					creatorUserId,
					sourcePackageId: pkg.id,
					sourceId: pkg.sourceId,
					sourceCommit,
					ttlSeconds: create?.ttlSeconds,
				}))
			if (!reservation)
				throw new ApiError({
					status: 409,
					code: 'conflict',
					message: 'No preview slot is available.',
				})
			try {
				const clientEntry = getPackageAppClientEntryPath(manifest)
				const dispatchEntry = previewDispatchEntry(manifest, files, entryPoint)
				const [bundle, client] = await Promise.all([
					buildKodyAppBundle({
						env,
						baseUrl: appOrigin,
						userId: orgId,
						rootPackageId: pkg.id,
						rootManifest: manifest,
						sourceFiles: dispatchEntry
							? { ...files, [dispatchEntry.entry]: dispatchEntry.source }
							: files,
						entryPoint: dispatchEntry?.entry ?? entryPoint,
					}),
					clientEntry
						? buildKodyAppClientBundle({
								env,
								rootManifest: manifest,
								sourceFiles: files,
								entryPoint: clientEntry,
							})
						: null,
				])
				const hydrated = await hydrateKodyRuntimeModules({
					env,
					baseUrl: appOrigin,
					userId: orgId,
					modules: bundle.modules,
				})
				const artifactInput = {
					env,
					id: previewId,
					orgId,
					creatorUserId,
					sourceCommit,
					artifact: {
						manifest,
						bundle: { ...bundle, hydrated },
						client,
						sourceFiles: files,
						...(dispatchEntry && { dispatch: true }),
						...(mockModule && {
							mocks: {
								mainModule: 'mock.js',
								modules: { 'mock.js': mockModule },
							},
						}),
					},
				}
				const row = update
					? await replacePackagePreviewArtifact({ ...artifactInput, ...update })
					: await persistPackagePreviewArtifact(artifactInput)
				if (!row) {
					if (update)
						throw new ApiError({
							status: 409,
							code: 'conflict',
							message:
								'Preview revision changed, expired, or reached its revision limit.',
						})
					throw notFound('Preview reservation expired or was revoked.')
				}
				return json(
					{ ...row, url: packagePreviewOpenUrl(env, previewId) },
					update ? 200 : 201,
				)
			} catch (error) {
				if (!update) await revokePackagePreview({ db, id: previewId, orgId })
				throw error
			}
		},
	)
}
