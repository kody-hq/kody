import { z } from 'zod'
import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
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
import { resolveArtifactSourceBranchTip } from '#worker/repo/artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	persistPackagePreviewArtifact,
	replacePackagePreviewArtifact,
} from './artifact.ts'
import { packagePreviewOpenUrl } from './origin.ts'
import { fetchPackagePreview, previewFetchSchema } from './fetch.ts'
import {
	previewServerSource,
	previewDispatchInputSchema,
} from './dispatch-plan.ts'
import { dispatchPackagePreview } from './dispatch.ts'
import { previewLogsSchema, readPreviewLogs } from './logs.ts'
import {
	decideProdPreviewReview,
	prodPreviewReviewDecisionSchema,
	readProdPreviewGrantReview,
} from './prod-review.ts'
import { computeProdPreviewGrantNeeds } from './prod-grant-needs.ts'
import { promotePackagePreview, previewPromoteSchema } from './promote.ts'
import {
	getActivePackagePreview,
	getLatestPreviewRun,
	listActivePackagePreviews,
	reservePackagePreview,
	revokePackagePreview,
} from './repo.ts'
import {
	managePackagePreviewShare,
	previewShareCreateSchema,
} from './shares.ts'
import {
	inspectPreviewStorage,
	previewStorageInspectSchema,
} from './storage-inspect.ts'

const collection = '/v1/package-previews'
function previewBuildStatus(
	row: NonNullable<Awaited<ReturnType<typeof getActivePackagePreview>>>,
) {
	if (!row.artifact_digest) return 'building'
	return row.target === 'prod'
		? (row.grant_review_status ?? 'building')
		: 'ready'
}

function previewResult(
	env: Env,
	row: NonNullable<Awaited<ReturnType<typeof getActivePackagePreview>>>,
) {
	const { grant_review_json, preview_profile_id: _profileId, ...metadata } = row
	return {
		...metadata,
		url: packagePreviewOpenUrl(env, row.id),
		build_status: previewBuildStatus(row),
		promotion_status: row.promotion_completed_at
			? 'published'
			: row.promotion_commit
				? 'finish_publishing'
				: null,
		...(row.target === 'prod' && {
			grant_review: readProdPreviewGrantReview(grant_review_json),
		}),
	}
}

const item =
	/^\/v1\/package-previews\/([a-f0-9]{32})(?:\/(storage|fetch|logs|dispatch|approval|shares|promote)(?:\/([a-f0-9]{32}))?)?$/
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
		preservesSourceBytes: z.literal(true).optional(),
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
	const [, id, action, shareId] = item.exec(url.pathname) ?? []
	if (url.pathname !== collection && !id) return null
	if (shareId && action !== 'shares') return null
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
	if (id && action === 'promote' && request.method === 'POST') {
		const body = await readJsonBody(request)
		const parsed =
			body.kind === 'ok' &&
			previewPromoteSchema.omit({ id: true }).safeParse(body.body)
		if (!parsed || !parsed.success)
			throw invalidRequest('Invalid preview promotion request.')
		return write('packagePreviewPromote', async () =>
			json(
				await promotePackagePreview(
					{ env, request: caller },
					{ ...parsed.data, id },
				),
			),
		)
	}
	if (id && action === 'shares') {
		const ctx = { env, request: caller }
		if (!shareId && request.method === 'GET') {
			return json(
				await managePackagePreviewShare(ctx, { id, operation: 'list' }),
			)
		}
		if (!shareId && request.method === 'POST') {
			const body = await readJsonBody(request)
			const parsed =
				body.kind === 'ok' && previewShareCreateSchema.safeParse(body.body)
			if (!parsed || !parsed.success)
				throw invalidRequest('Invalid preview share request.')
			return write('packagePreviewShareCreate', async () => {
				return json(
					await managePackagePreviewShare(ctx, {
						id,
						operation: 'create',
						...parsed.data,
					}),
					201,
				)
			})
		}
		if (shareId && request.method === 'DELETE') {
			return write('packagePreviewShareRevoke', async () => {
				return json(
					await managePackagePreviewShare(ctx, {
						id,
						operation: 'revoke',
						shareId,
					}),
				)
			})
		}
	}
	if (id && action === 'approval' && request.method === 'POST') {
		const body = await readJsonBody(request)
		const parsed =
			body.kind === 'ok' && prodPreviewReviewDecisionSchema.safeParse(body.body)
		if (!parsed || !parsed.success)
			throw invalidRequest('Invalid preview approval request.')
		return write('packagePreviewGrantReview', async () => {
			const row = await decideProdPreviewReview({
				env,
				caller,
				id,
				decision: parsed.data,
			})
			return json(previewResult(env, row))
		})
	}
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
	const existing = id
		? await getActivePackagePreview({
				db,
				id,
				includeFinishing: request.method === 'GET',
			})
		: null
	if (id && existing?.org_id !== orgId) throw notFound('Preview not found.')
	if (existing && request.method === 'GET') {
		await authorizePackageRead(
			{ env, request: caller },
			{ id: existing.source_package_id, userId: orgId },
		)
		return json({
			...previewResult(env, existing),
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
		for (const row of await listActivePackagePreviews({
			db,
			orgId,
			includeFinishing: true,
		})) {
			try {
				await authorizePackageRead(
					{ env, request: caller },
					{ id: row.source_package_id, userId: orgId },
				)
			} catch (error) {
				if (!(error instanceof AuthorizationError)) throw error
				continue
			}
			if (row.artifact_digest) previews.push(previewResult(env, row))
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
	const target = existing?.target ?? create?.target ?? 'mock'
	if (target === 'prod' && mockModule)
		throw invalidRequest('Mock modules are only supported for mock previews.')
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
	const exactSourceBytes = { ...binaryContents }
	const encoder = new TextEncoder()
	for (const [path, content] of Object.entries(sourceFiles)) {
		if (!content.startsWith('\uFEFF')) continue
		exactSourceBytes[path] = bytesToBase64(encoder.encode(content))
		files[path] = content.slice(1)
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
			const source = existing
				? null
				: await getEntitySourceById(db, pkg.sourceId)
			const promotionBaseCommit = source
				? await resolveArtifactSourceBranchTip(env, source.repo_id, 'main')
				: null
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
					promotionBaseCommit,
					target,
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
				const serverSource = previewServerSource(manifest, files, entryPoint)
				const [bundle, client, mockIntegrationApiBaseUrls] = await Promise.all([
					buildKodyAppBundle({
						env,
						baseUrl: appOrigin,
						userId: orgId,
						rootPackageId: pkg.id,
						rootManifest: manifest,
						...serverSource,
					}),
					clientEntry
						? buildKodyAppClientBundle({
								env,
								rootManifest: manifest,
								sourceFiles: files,
								entryPoint: clientEntry,
							})
						: null,
					target === 'mock' ? listOrgIntegrationApiBaseUrls({ db, orgId }) : {},
				])
				const hydrated = await hydrateKodyRuntimeModules({
					env,
					baseUrl: appOrigin,
					userId: orgId,
					modules: bundle.modules,
				})
				const prod =
					target === 'prod'
						? await computeProdPreviewGrantNeeds({
								env,
								orgId,
								packageId: pkg.id,
								packageKodyId: pkg.kodyId,
								sourceId: pkg.sourceId,
								sourceCommit,
								publisherId: creatorUserId,
								baseUrl: appOrigin,
								manifest,
								...serverSource,
								dependencies: bundle.dependencies,
							})
						: null
				const artifactInput = {
					env,
					id: previewId,
					orgId,
					creatorUserId,
					sourceCommit,
					grantReviewJson: prod ? JSON.stringify(prod.review) : undefined,
					artifact: {
						manifest,
						bundle: { ...bundle, hydrated },
						client,
						mockIntegrationApiBaseUrls,
						sourceFiles: files,
						...(parsed.data.preservesSourceBytes && { exactSourceBytes }),
						...(prod && { credentialNeeds: prod.credentialNeeds }),
						...(serverSource.entryPoint !== entryPoint && { dispatch: true }),
						...(target === 'mock' &&
							mockModule && {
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
				return json(previewResult(env, row), update ? 200 : 201)
			} catch (error) {
				if (!update) await revokePackagePreview({ db, id: previewId, orgId })
				throw error
			}
		},
	)
}
