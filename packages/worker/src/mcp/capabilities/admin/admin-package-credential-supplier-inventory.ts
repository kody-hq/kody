import { isRecord } from '@kody-internal/shared/is-record.ts'
import { z } from 'zod'
import { readStoredCredentialNeeds } from '#worker/credentials/credential-needs.ts'
import {
	getNodeName,
	listScannableModulePaths,
	parseModule,
	unwrapExpression,
	walkAst,
} from '#worker/credentials/module-placeholder-scan.ts'
import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import {
	PublishedPayloadIncompleteError,
	PublishedPayloadLimitError,
} from '#worker/package-runtime/published-payload-kv.ts'
import {
	readPublishedCredentialNeeds,
	readPublishedSourceManifestSnapshot,
	readPublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { adminCapabilityAccess } from './admin-shared.ts'

const maxSourceBytes = 1024 * 1024
const count = z.number().int().nonnegative()
const versionCountsSchema = z.object({
	versions: count,
	versionsWithExplicitSuppliers: count,
	executorNeeds: count,
	publisherNeeds: count,
	versionsWithOwnerAlias: count,
	ownerAliasNeeds: count,
	versionsWithVisitorNeeds: count,
	visitorCredentialNeeds: count,
	visitorCapabilityNeeds: count,
	versionsWithDirectVisitorNeedCalls: count,
	visitorCapabilityCallScanUnchecked: count,
	manifestUnavailable: count,
	closureMissing: count,
	closureInvalid: count,
	closuresWithOwnerAlias: count,
	supplierVersionsWithMissingClosure: count,
	supplierVersionsWithIncompleteClosure: count,
})

type VersionCounts = z.infer<typeof versionCountsSchema>

type PackageRow = {
	package_id: string
	org_id: string
	source_id: string
	published_commit: string
	serving_commit: string | null
}

function emptyVersionCounts(): VersionCounts {
	return Object.fromEntries(
		Object.keys(versionCountsSchema.shape).map((key) => [key, 0]),
	) as VersionCounts
}

function addVersionCounts(total: VersionCounts, counts: VersionCounts) {
	for (const key of Object.keys(total) as Array<keyof VersionCounts>) {
		total[key] += counts[key]
	}
}

function parseManifest(content: string | null | undefined) {
	if (typeof content !== 'string') return null
	try {
		const parsed: unknown = JSON.parse(content)
		return isRecord(parsed) ? parsed : null
	} catch (error) {
		if (error instanceof SyntaxError) return null
		throw error
	}
}

async function readAvailable<T>(read: () => Promise<T>) {
	try {
		return await read()
	} catch (error) {
		if (
			error instanceof PublishedPayloadIncompleteError ||
			error instanceof PublishedPayloadLimitError ||
			error instanceof SyntaxError
		) {
			return undefined
		}
		throw error
	}
}

async function scanDirectVisitorNeedCalls(files: Record<string, string>) {
	let unchecked = false
	for (const path of await listScannableModulePaths(files)) {
		const source = files[path]
		if (!source || !source.includes('visitorNeed')) continue
		const ast = await parseModule(source, path)
		if (!ast) {
			unchecked = true
			continue
		}
		let found = false
		walkAst(ast, (node) => {
			if (
				node.type !== 'CallExpression' &&
				node.type !== 'OptionalCallExpression'
			) {
				return
			}
			const callee = unwrapExpression(node.callee)
			if (
				callee?.type !== 'MemberExpression' &&
				callee?.type !== 'OptionalMemberExpression'
			) {
				return
			}
			const object = unwrapExpression(callee.object)
			if (
				object?.type === 'Identifier' &&
				getNodeName(object) === 'kody' &&
				getNodeName(callee.property) === 'visitorNeed' &&
				(callee.computed !== true || callee.property?.type !== 'Identifier')
			) {
				found = true
			}
		})
		if (found) return true
	}
	return unchecked ? null : false
}

async function inspectVersion(input: {
	env: Env
	sourceId: string
	publishedCommit: string
}) {
	const [manifestSnapshot, rawClosure] = await Promise.all([
		readAvailable(() => readPublishedSourceManifestSnapshot(input)),
		readAvailable(() => readPublishedCredentialNeeds(input)),
	])
	let manifest = parseManifest(manifestSnapshot?.manifestContent)
	let files: Record<string, string> | null = null
	const readFiles = async () => {
		const snapshot = await readAvailable(() =>
			readPublishedSourceSnapshot({ ...input, maxBytes: maxSourceBytes }),
		)
		return snapshot && isRecord(snapshot.files)
			? packageSourceFiles({
					source: {
						manifest_path: snapshot.manifestPath,
						source_root: snapshot.sourceRoot,
					},
					files: snapshot.files,
				})
			: null
	}
	if (!manifest) {
		const source = await readFiles()
		manifest = parseManifest(source?.manifestContent)
		files = source?.files ?? null
	}
	const counts = emptyVersionCounts()
	counts.versions = 1
	counts.manifestUnavailable = Number(!manifest)
	const kody = isRecord(manifest?.kody) ? manifest.kody : null
	const slots = isRecord(kody?.credentials) ? kody.credentials : {}
	const explicitSuppliers = new Map<
		string,
		{ supplier: 'publisher' | 'executor'; required: boolean }
	>()
	const publisherKeys = new Set<string>()
	for (const [key, slot] of Object.entries(slots)) {
		if (!isRecord(slot)) continue
		if (slot.ownerCredentialForVisitors === true) {
			counts.ownerAliasNeeds++
			publisherKeys.add(key)
		}
		if (slot.supplier === 'publisher' || slot.supplier === 'executor') {
			explicitSuppliers.set(key, {
				supplier: slot.supplier,
				required: slot.required !== false,
			})
			if (slot.supplier === 'publisher') {
				counts.publisherNeeds++
				publisherKeys.add(key)
			} else {
				counts.executorNeeds++
			}
		}
	}
	counts.versionsWithExplicitSuppliers = Number(explicitSuppliers.size > 0)
	counts.versionsWithOwnerAlias = Number(counts.ownerAliasNeeds > 0)
	const app = isRecord(kody?.app) ? kody.app : null
	if (isRecord(app?.visitorNeeds)) {
		counts.versionsWithVisitorNeeds = 1
		for (const need of Object.values(app.visitorNeeds)) {
			if (!isRecord(need)) continue
			if (typeof need.credential === 'string') counts.visitorCredentialNeeds++
			if (typeof need.capability === 'string') counts.visitorCapabilityNeeds++
		}
	}
	if (counts.visitorCapabilityNeeds > 0) {
		if (!files) files = (await readFiles())?.files ?? null
		const calls = files ? await scanDirectVisitorNeedCalls(files) : null
		counts.versionsWithDirectVisitorNeedCalls = Number(calls === true)
		counts.visitorCapabilityCallScanUnchecked = Number(calls === null)
	}

	const closure = readStoredCredentialNeeds(rawClosure, {
		supplierSemanticsEnabled: true,
	})
	counts.closureMissing = Number(rawClosure === null)
	counts.closureInvalid = Number(rawClosure !== null && closure === null)
	counts.closuresWithOwnerAlias =
		Number(closure?.some((need) => need.ownerCredentialForVisitors)) || 0
	counts.supplierVersionsWithMissingClosure = Number(
		explicitSuppliers.size > 0 && rawClosure === null,
	)
	for (const need of closure ?? []) {
		if (need.supplier === 'publisher') publisherKeys.add(need.key)
	}
	if (closure && Array.isArray(rawClosure)) {
		const storedNeeds = new Map(
			rawClosure.filter(isRecord).map((need) => [need.key, need]),
		)
		counts.supplierVersionsWithIncompleteClosure = Number(
			[...explicitSuppliers].some(([key, { supplier, required }]) => {
				const stored = storedNeeds.get(key)
				return (
					stored?.supplier !== supplier ||
					(supplier === 'executor' && (stored.required !== false) !== required)
				)
			}),
		)
	}
	return { counts, publisherKeys }
}

async function countPublisherMappings(input: {
	db: D1Database
	pkg: PackageRow
	publisherKeys: ReadonlySet<string>
}) {
	if (input.publisherKeys.size === 0) return []
	const { results } = await input.db
		.prepare(
			`SELECT target, COUNT(*) AS count
			FROM credential_mappings
			WHERE org_id = ? AND package_id = ?
				AND target IN ('mine', 'enablement')
				AND need_key IN (SELECT value FROM json_each(?))
			GROUP BY target`,
		)
		.bind(
			input.pkg.org_id,
			input.pkg.package_id,
			JSON.stringify([...input.publisherKeys]),
		)
		.all<{ target: 'mine' | 'enablement'; count: number }>()
	return results
}

async function scanPackageCredentialSupplierInventoryPage(
	env: Env,
	{ cursor, limit }: { cursor: number; limit: number },
) {
	const { results } = await env.APP_DB.prepare(
		`SELECT p.id AS package_id, p.user_id AS org_id, s.id AS source_id,
				s.published_commit, s.serving_commit
			FROM saved_packages p
			JOIN entity_sources s ON s.id = p.source_id
				AND s.user_id = p.user_id AND s.entity_kind = 'package'
			WHERE s.published_commit IS NOT NULL${andLiveDeletedAtSql('p')}${andLiveDeletedAtSql('s')}
			ORDER BY p.id
			LIMIT ? OFFSET ?`,
	)
		.bind(limit + 1, cursor)
		.all<PackageRow>()
	const page = results.slice(0, limit)
	const counts = {
		packages: page.length,
		uniqueVersions: 0,
		packagesWithServingCommitDifferentFromLatest: 0,
		packagesWithExplicitSuppliers: 0,
		packagesWithOwnerAlias: 0,
		packagesWithVisitorNeeds: 0,
		personalMappingsOnPublisherNeeds: 0,
		triggerMappingsOnPublisherNeeds: 0,
		serving: emptyVersionCounts(),
		latest: emptyVersionCounts(),
	}
	for (const pkg of page) {
		const source = { env, sourceId: pkg.source_id }
		const servingCommit = servingCommitForSource(pkg) ?? pkg.published_commit
		const latest = await inspectVersion({
			...source,
			publishedCommit: pkg.published_commit,
		})
		const differs = servingCommit !== pkg.published_commit
		const serving = differs
			? await inspectVersion({ ...source, publishedCommit: servingCommit })
			: latest
		counts.uniqueVersions += differs ? 2 : 1
		counts.packagesWithServingCommitDifferentFromLatest += Number(differs)
		const eitherHas = (key: keyof VersionCounts) =>
			Number(latest.counts[key] > 0 || serving.counts[key] > 0)
		counts.packagesWithExplicitSuppliers += eitherHas(
			'versionsWithExplicitSuppliers',
		)
		counts.packagesWithOwnerAlias += eitherHas('versionsWithOwnerAlias')
		counts.packagesWithVisitorNeeds += eitherHas('versionsWithVisitorNeeds')
		addVersionCounts(counts.latest, latest.counts)
		addVersionCounts(counts.serving, serving.counts)
		for (const row of await countPublisherMappings({
			db: env.APP_DB,
			pkg,
			publisherKeys: new Set([
				...latest.publisherKeys,
				...serving.publisherKeys,
			]),
		})) {
			if (row.target === 'mine')
				counts.personalMappingsOnPublisherNeeds += row.count
			else counts.triggerMappingsOnPublisherNeeds += row.count
		}
	}
	const complete = results.length <= limit
	return {
		complete,
		nextCursor: complete ? null : cursor + page.length,
		counts,
	}
}

export const adminPackageCredentialSupplierInventoryCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminPackageCredentialSupplierInventory',
		contextRuns: 'deny',
		allowTriggeredSiteAccess: false,
		description:
			'Site-admin, read-only readiness counts for package credential suppliers. Compares serving and latest published manifests and stored closures, inventories legacy visitor needs and publisher mappings, and never recovers or writes snapshots. Sum page counts and pass nextCursor unchanged until complete. No package or credential identifiers are returned.',
		keywords: [
			'admin',
			'package',
			'credential',
			'supplier',
			'visitor',
			'inventory',
		],
		inputSchema: z.object({
			cursor: z.number().int().nonnegative().default(0),
			limit: z.number().int().min(1).max(10).default(5),
		}),
		outputSchema: z.object({
			complete: z.boolean(),
			nextCursor: count.nullable(),
			counts: z.object({
				packages: count,
				uniqueVersions: count,
				packagesWithServingCommitDifferentFromLatest: count,
				packagesWithExplicitSuppliers: count,
				packagesWithOwnerAlias: count,
				packagesWithVisitorNeeds: count,
				personalMappingsOnPublisherNeeds: count,
				triggerMappingsOnPublisherNeeds: count,
				serving: versionCountsSchema,
				latest: versionCountsSchema,
			}),
		}),
		handler: (args, ctx) =>
			scanPackageCredentialSupplierInventoryPage(ctx.env, args),
	})
