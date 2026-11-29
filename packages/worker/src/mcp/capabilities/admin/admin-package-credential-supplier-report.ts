// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { kv, d1 } from '@kody-internal/shared/effect/outbound.ts'
import { z } from 'zod'
import {
	getNodeName,
	listScannableModulePaths,
	parseModule,
	walkAst,
} from '#worker/credentials/module-placeholder-scan.ts'
import { listSavedPackagesPage } from '#worker/package-registry/repo.ts'
import { loadPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'

const pageSizeMax = 50
const reportTtlSeconds = 24 * 60 * 60
const reportKeyPrefix = 'admin-package-credential-supplier-report:'

const countsSchema = z.object({
	packagesCallingCredentialVisitor: z.number().int().nonnegative(),
	appsWithVisitorNeeds: z.number().int().nonnegative(),
	packagesWithOwnerCredentialForVisitorsNeeds: z.number().int().nonnegative(),
	ownerCredentialForVisitorsNeeds: z.number().int().nonnegative(),
	packagesSkipped: z.number().int().nonnegative(),
	personalMappingsOnOwnerCredentialForVisitorsNeeds: z
		.number()
		.int()
		.nonnegative(),
	enablementMappingsOnOwnerCredentialForVisitorsNeeds: z
		.number()
		.int()
		.nonnegative(),
})

const inputSchema = z.object({
	runId: z.string().min(1).optional(),
	limit: z.number().int().min(1).max(pageSizeMax).default(20),
})

const outputSchema = z.object({
	runId: z.string(),
	complete: z.boolean(),
	counts: countsSchema,
})

type ReportCounts = z.infer<typeof countsSchema>

type ReportState = {
	cursor: string | null
	complete: boolean
	counts: ReportCounts
}

function emptyCounts(): ReportCounts {
	return {
		packagesCallingCredentialVisitor: 0,
		appsWithVisitorNeeds: 0,
		packagesWithOwnerCredentialForVisitorsNeeds: 0,
		ownerCredentialForVisitorsNeeds: 0,
		packagesSkipped: 0,
		personalMappingsOnOwnerCredentialForVisitorsNeeds: 0,
		enablementMappingsOnOwnerCredentialForVisitorsNeeds: 0,
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value)
}

const readsCredentialVisitorCall = Effect.fn(
	'admin-package-credential-supplier-report.readsCredentialVisitorCall',
)(function* (source: string) {
	const parsed = yield* legacy('parseModule', () => parseModule(source))
	if (!parsed) return false
	let found = false
	walkAst(parsed, (node) => {
		if (
			found ||
			(node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression')
		) {
			return
		}
		const callee = node.callee
		if (
			(callee?.type === 'MemberExpression' ||
				callee?.type === 'OptionalMemberExpression') &&
			callee.computed !== true &&
			getNodeName(callee.property) === 'visitor' &&
			callee.object?.type === 'Identifier' &&
			getNodeName(callee.object) === 'credential'
		) {
			found = true
		}
	})
	return found
})

export const analyzePackageCredentialSupplierSource = Effect.fn(
	'admin-package-credential-supplier-report.analyzePackageCredentialSupplierSource',
)(function* (input: { files: Record<string, string>; manifestPath: string }) {
	let callsCredentialVisitor = false
	for (const path of yield* legacy('listScannableModulePaths', () =>
		listScannableModulePaths(input.files),
	)) {
		const source = input.files[path]
		if (source && (yield* readsCredentialVisitorCall(source))) {
			callsCredentialVisitor = true
			break
		}
	}

	let visitorNeeds = false
	const ownerNeedKeys: Array<string> = []
	yield* Effect.sync(() => {
		const manifest: unknown = JSON.parse(input.files[input.manifestPath] ?? '')
		if (isRecord(manifest) && isRecord(manifest.kody)) {
			const kody = manifest.kody
			if (isRecord(kody.app) && isRecord(kody.app.visitorNeeds)) {
				visitorNeeds = Object.hasOwn(kody.app, 'visitorNeeds')
			}
			if (isRecord(kody.credentials)) {
				for (const [key, need] of Object.entries(kody.credentials)) {
					if (isRecord(need) && need.ownerCredentialForVisitors === true) {
						ownerNeedKeys.push(key)
					}
				}
			}
		}
	}).pipe(
		// Invalid manifests are skipped by the package runtime as well.
		catchThrown(() => Effect.void),
	)

	return { callsCredentialVisitor, visitorNeeds, ownerNeedKeys }
})

export function addPackageCredentialSupplierCounts(
	counts: ReportCounts,
	analysis: Effect.Success<
		ReturnType<typeof analyzePackageCredentialSupplierSource>
	>,
	mappingRows: ReadonlyArray<{ target: string; count: number }> = [],
) {
	if (analysis.callsCredentialVisitor) {
		counts.packagesCallingCredentialVisitor += 1
	}
	if (analysis.visitorNeeds) counts.appsWithVisitorNeeds += 1
	if (analysis.ownerNeedKeys.length > 0) {
		counts.packagesWithOwnerCredentialForVisitorsNeeds += 1
		counts.ownerCredentialForVisitorsNeeds += analysis.ownerNeedKeys.length
	}
	addPackageCredentialSupplierMappingCounts(counts, mappingRows)
}

export function addPackageCredentialSupplierMappingCounts(
	counts: ReportCounts,
	mappingRows: ReadonlyArray<{ target: string; count: number }>,
) {
	for (const row of mappingRows) {
		if (row.target === 'mine') {
			counts.personalMappingsOnOwnerCredentialForVisitorsNeeds += row.count
		}
		if (row.target === 'enablement') {
			counts.enablementMappingsOnOwnerCredentialForVisitorsNeeds += row.count
		}
	}
}

const addMappingCounts = Effect.fn(
	'admin-package-credential-supplier-report.addMappingCounts',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
	needKeys: ReadonlyArray<string>
	counts: ReportCounts
}) {
	if (input.needKeys.length === 0) return
	for (let index = 0; index < input.needKeys.length; index += 90) {
		const needKeys = input.needKeys.slice(index, index + 90)
		const result = yield* d1(
			'admin-package-credential-supplier-report.select_credential_mappings',
			() =>
				input.db
					.prepare(
						`SELECT target, COUNT(*) AS count
				FROM credential_mappings
				WHERE org_id = ? AND package_id = ?
					AND target IN ('mine', 'enablement')
					AND need_key IN (${needKeys.map(() => '?').join(', ')})
				GROUP BY target`,
					)
					.bind(input.orgId, input.packageId, ...needKeys)
					.all<{ target: string; count: number }>(),
		)
		addPackageCredentialSupplierMappingCounts(
			input.counts,
			result.results ?? [],
		)
	}
})

function mergeCounts(target: ReportCounts, source: ReportCounts) {
	for (const key of Object.keys(target) as Array<keyof ReportCounts>) {
		target[key] += source[key]
	}
}

export const scanPackageCredentialSupplierReportStep = Effect.fn(
	'admin-package-credential-supplier-report.scanPackageCredentialSupplierReportStep',
)(function* (input: {
	env: Env
	baseUrl: string
	state: ReportState
	limit: number
}) {
	const packages = yield* legacy('listSavedPackagesPage', () =>
		listSavedPackagesPage(input.env.APP_DB, {
			afterId: input.state.cursor,
			limit: input.limit + 1,
		}),
	)
	const page = packages.slice(0, input.limit)
	for (const savedPackage of page) {
		const packageCounts = emptyCounts()
		yield* Effect.gen(function* () {
			const loaded = yield* legacy('loadPackageSourceBySourceId', () =>
				loadPackageSourceBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: savedPackage.userId,
					sourceId: savedPackage.sourceId,
				}),
			)
			const analysis = yield* analyzePackageCredentialSupplierSource({
				files: loaded.files,
				manifestPath: loaded.source.manifest_path,
			})
			addPackageCredentialSupplierCounts(packageCounts, analysis)
			if (analysis.ownerNeedKeys.length > 0) {
				yield* addMappingCounts({
					db: input.env.APP_DB,
					orgId: savedPackage.userId,
					packageId: savedPackage.id,
					needKeys: analysis.ownerNeedKeys,
					counts: packageCounts,
				})
			}
			mergeCounts(input.state.counts, packageCounts)
		}).pipe(
			catchThrown(() =>
				Effect.sync(() => {
					input.state.counts.packagesSkipped += 1
				}),
			),
		)
		input.state.cursor = savedPackage.id
	}
	input.state.complete = packages.length <= input.limit
	return input.state
})

export const adminPackageCredentialSupplierReportCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminPackageCredentialSupplierReport',
		contextRuns: 'deny',
		description:
			'Read-only counts-only report of saved package credential.visitor usage, visitor needs, owner-credential-for-visitors needs, matching live personal and enablement credential mappings, and packages skipped after scan errors. Never returns handles, usernames, package names, emails, need keys, or package identifiers. Admin-only; counts are for internal rollout decisions.',
		keywords: [
			'admin',
			'package',
			'credential',
			'visitor',
			'needs',
			'mappings',
			'counts',
		],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminPackageCredentialSupplierReport',
						Effect.gen(function* () {
							yield* resolveActingAdminPerson(ctx)
							const runId = args.runId ?? crypto.randomUUID()
							const key = `${reportKeyPrefix}${runId}`
							const current = args.runId
								? yield* kv(
										'admin-package-credential-supplier-report.get_report_state',
										() =>
											ctx.env.BUNDLE_ARTIFACTS_KV.get<ReportState>(key, 'json'),
									)
								: null
							if (args.runId && !current) {
								return yield* Effect.fail(
									new Error('Credential supplier report run was not found.'),
								)
							}
							const state: ReportState = current ?? {
								cursor: null,
								complete: false,
								counts: emptyCounts(),
							}
							if (!state.complete) {
								yield* scanPackageCredentialSupplierReportStep({
									env: ctx.env,
									baseUrl: ctx.callerContext.baseUrl,
									state,
									limit: args.limit,
								})
								yield* kv(
									'admin-package-credential-supplier-report.put_report_state',
									() =>
										ctx.env.BUNDLE_ARTIFACTS_KV.put(
											key,
											JSON.stringify(state),
											{
												expirationTtl: reportTtlSeconds,
											},
										),
								)
							}
							return {
								runId,
								complete: state.complete,
								counts: state.counts,
							}
						}),
						{
							successReason: (result) =>
								`complete=${String(result.complete)};visitorCalls=${String(result.counts.packagesCallingCredentialVisitor)};ownerNeeds=${String(result.counts.ownerCredentialForVisitorsNeeds)}`,
						},
					)
				}),
			)
		},
	})
