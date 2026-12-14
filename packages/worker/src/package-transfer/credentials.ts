/**
 * The credential adapter of the selected-resource transfer: moves chosen
 * user-scope secrets (Keys, URLs, logins, signing keys) from one org to
 * another, alone or with the packages that map them, without the value ever
 * leaving Kody. The shared engine re-seals each value for the target owner
 * (`resealOrgTransferSecrets`) and repoints the entry into the target's
 * user-scope bucket; this file picks the rows, reviews what still uses them,
 * and adds the credential rows the engine does not know about.
 *
 * Apart from re-sealing and changing buckets, moving an entry preserves its
 * id, kind, provider, host approvals, capabilities, allowed packages and fill
 * placement.
 * Local reads and raw signing reset to off. Platform OAuth connections
 * keep their grant and id; BYO OAuth connections and MCP servers stay.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { listOrgReachableCredentials } from '#worker/credentials/credential-candidates.ts'
import { listKnownSecretNameReferences } from '#worker/secrets/secret-name-references.ts'
import { readVaultItemConfig } from '#worker/secrets/vault-item-config.ts'
import type { OrgTransferFinding } from '#worker/org-transfer/findings.ts'
import { isLiveRow, type OrgTransferPlan } from '#worker/org-transfer/plan.ts'
import type {
	OrgTransferRow,
	OrgTransferSnapshot,
} from '#worker/org-transfer/snapshot.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	createCredentialUseOwnerMetadataReader,
	isCallerScopesDeferral,
	scanPackagesCredentialUse,
	workflowCredentialUsePageSize,
} from './credential-use.ts'
import {
	createCallerScopePass,
	type CallerScopePaging,
} from './credential-caller-scopes.ts'
import {
	filterTransferMappings,
	type ScanMappingRow,
} from './credential-needs-for-scan.ts'

const inJson = (column: string, param: string) =>
	`${column} IN (SELECT value FROM json_each(${param}))`

const credentialSourcePackagePageSize = 128

/** Any of a JSON id array column's values is in the bound JSON set. */
const jsonArrayHits = (column: string, param: string) =>
	`EXISTS (SELECT 1 FROM json_each(${column}) c WHERE c.value IN (SELECT value FROM json_each(${param})))`

function text(row: Record<string, unknown>, column: string) {
	return String(row[column] ?? '')
}

function parseJson(value: unknown): unknown {
	if (typeof value !== 'string' || value === '') return null
	try {
		return JSON.parse(value)
	} catch {
		return null
	}
}

function stringList(value: unknown) {
	const parsed = parseJson(value)
	return Array.isArray(parsed)
		? parsed.filter((entry): entry is string => typeof entry === 'string')
		: []
}

async function rows<T = OrgTransferRow>(
	db: D1Database,
	sql: string,
	...bindings: Array<unknown>
): Promise<Array<T>> {
	const { results } = await db
		.prepare(sql)
		.bind(...bindings)
		.all<T>()
	return results ?? []
}

/**
 * The bucket a moved credential lands in when the target has no user-scope
 * bucket yet. Deterministic, so a dry run and its apply plan the same rows;
 * the batch creates it (foreign keys are deferred to commit).
 */
function credentialTransferTargetBucketId(toOrgId: string) {
	return `transfer-user-bucket:${toOrgId}`
}

/** Selected source entries (any bucket of the source) and their buckets. */
export async function loadCredentialTransferSourceRows(input: {
	db: D1Database
	fromOrgId: string
	credentialIds: ReadonlySet<string>
	actorUserId?: string
}) {
	const idsJson = JSON.stringify([...input.credentialIds])
	const canReadSource = await canReadCredentialTransferSource(
		input.db,
		input.fromOrgId,
		input.actorUserId,
	)
	const [integrations, entries] = await Promise.all([
		rows(
			input.db,
			`SELECT i.rowid AS __rowid, i.* FROM user_integrations i
			 WHERE ${inJson('i.id', '?2')} AND (
			   (i.user_id = ?1 AND ?3 = 1) OR (
			     i.app_owner_id = ?1 AND i.user_id <> ?1 AND i.user_id = (
			       SELECT COALESCE(NULLIF(TRIM(personal_org_id), ''), stable_user_id)
			       FROM users WHERE stable_user_id = ?4 AND deleted_at IS NULL
			     )
			   )
			 )`,
			input.fromOrgId,
			idsJson,
			Number(canReadSource),
			input.actorUserId ?? null,
		),
		canReadSource
			? rows(
					input.db,
					`SELECT e.rowid AS __rowid, e.* FROM secret_entries e
					 JOIN secret_buckets b ON b.id = e.bucket_id
					 WHERE b.user_id = ?1 AND ${inJson('e.id', '?2')}`,
					input.fromOrgId,
					idsJson,
				)
			: [],
	])
	const buckets = await rows(
		input.db,
		`SELECT rowid AS __rowid, * FROM secret_buckets
		 WHERE user_id = ?1 AND ${inJson('id', '?2')}`,
		input.fromOrgId,
		JSON.stringify([...new Set(entries.map((row) => text(row, 'bucket_id')))]),
	)
	return { entries, buckets, integrations }
}

/** A row that stands for the bucket the batch creates. */
export function virtualTargetUserBucket(toOrgId: string): OrgTransferRow {
	return {
		__rowid: -1,
		id: credentialTransferTargetBucketId(toOrgId),
		user_id: toOrgId,
		scope: 'user',
		binding_key: '',
		expires_at: null,
		deleted_at: null,
	}
}

function isMovableBucket(row: OrgTransferRow | undefined) {
	return (
		row !== undefined &&
		isLiveRow(row) &&
		text(row, 'scope') === 'user' &&
		text(row, 'binding_key') === '' &&
		row['expires_at'] == null
	)
}

/** Why a selected entry cannot move, or null when it can. */
function notMovableReason(
	entry: OrgTransferRow,
	bucket: OrgTransferRow | undefined,
): string | null {
	if (!isLiveRow(entry)) return 'it is deleted'
	if (!isMovableBucket(bucket)) {
		const scope = bucket ? text(bucket, 'scope') : 'unknown'
		return scope === 'package'
			? 'it is a package-scoped Key; only org-level (user-scope) secrets move'
			: `it lives in a ${scope}-scope bucket; only org-level (user-scope) secrets move`
	}
	if (readVaultItemConfig(text(entry, 'config_json') || null)) {
		return 'it is backed by a vault item whose provider stays in the source; connect it in the target instead'
	}
	if (!text(entry, 'encrypted_value')) return 'it holds no value'
	return null
}

function integrationNotMovableReason(row: OrgTransferRow): string | null {
	if (!isLiveRow(row)) {
		return 'it is deleted or being deleted'
	}
	if (row['app_slug'] != null) {
		const reason =
			row['app_owner_id'] != null && row['app_owner_id'] !== row['user_id']
				? 'it is pinned to an external OAuth app'
				: 'it uses a bring-your-own OAuth app'
		return `${reason}; move the OAuth app via full org transfer or reconnect in the target (full org transfer does not carry pinned member grants)`
	}
	if (!text(row, 'platform_app_slug'))
		return 'it does not use a platform OAuth app'
	if (
		!row['connected_at'] ||
		!text(row, 'access_token_encrypted') ||
		row['auth_failed_at'] != null
	) {
		return 'it does not have a usable grant; reconnect it first'
	}
	return null
}

export function movedCredentialRows(plan: OrgTransferPlan) {
	return [...plan.moves.secret_entries, ...plan.moves.user_integrations]
}

/** Keeps the movable selected entries and their buckets for the planner. */
export function narrowCredentialTransferRows(
	snapshot: OrgTransferSnapshot,
	credentialIds: ReadonlySet<string>,
) {
	const buckets = new Map(
		snapshot.source.secret_buckets.map((row) => [text(row, 'id'), row]),
	)
	const entries = snapshot.source.secret_entries.filter(
		(row) =>
			credentialIds.has(text(row, 'id')) &&
			notMovableReason(row, buckets.get(text(row, 'bucket_id'))) === null,
	)
	const bucketIds = new Set(entries.map((row) => text(row, 'bucket_id')))
	return {
		secret_entries: entries,
		secret_buckets: [...buckets.values()].filter((row) =>
			bucketIds.has(text(row, 'id')),
		),
		user_integrations: snapshot.source.user_integrations.filter(
			(row) =>
				credentialIds.has(text(row, 'id')) &&
				text(row, 'user_id') === snapshot.from.id &&
				integrationNotMovableReason(row) === null,
		),
	}
}

type CredentialTransferOwner = 'personal' | 'org'

type CredentialTransferCredential = {
	id: string
	name: string
	kind: string
	provider: string | null
	from_owner: CredentialTransferOwner
	to_owner: CredentialTransferOwner
	/** Host approvals; they carry over exactly. */
	allowed_hosts: Array<string>
	/** Package restriction (package ids); it carries over exactly. */
	allowed_packages: Array<string>
	/** Fill placement (`placement_json`); it carries over exactly. */
	placement: unknown
	placement_origin: string | null
	fill_placement_opt_in: {
		query: boolean
		path: boolean
		body: boolean
		source: string
	} | null
	/** `reset_off` when the setting was on and the move turns it off. */
	local_reads: 'off' | 'reset_off'
	raw_signing: 'off' | 'reset_off'
	/** The entry's last write, so a change after the dry run is plan drift. */
	updated_at?: string
	platform_app_slug?: string
	account_label?: string | null
	requested_scopes?: Array<string>
	granted_scopes?: Array<string> | null
	grant_revision?: string
}

type CredentialTransferSourceUser = {
	credential: string
	kind:
		| 'mapping'
		| 'grant'
		| 'org_grant'
		| 'app'
		| 'webhook'
		| 'secret_provider'
		| 'code'
	subject: string
}

export type CredentialTransferDetails = {
	credential_ids: Array<string>
	credentials: Array<CredentialTransferCredential>
	/** credential_mappings rows of moved packages repointed to the target. */
	mappings_moved: Array<{
		id: string
		package: string
		need: string
		target: string
	}>
	/** Everything left in the source that still uses a moved credential. */
	source_users: Array<CredentialTransferSourceUser>
	/** Personal grants kept on the row; live again only after a reverse. */
	dormant_org_grants: Array<{ credential: string; org_id: string }>
	paused_enablements: Array<{ credential: string; enablement_id: string }>
	/** Remaining source packages whose use could not be resolved. */
}

/** Owners' personal-org persons: `users.personal_org_id` (or stable id). */
async function personalOrgPersons(db: D1Database, orgIds: Array<string>) {
	const found = await rows<{ person: string; org_id: string }>(
		db,
		`SELECT stable_user_id AS person,
			CASE WHEN personal_org_id IS NOT NULL AND TRIM(personal_org_id) != ''
				THEN personal_org_id ELSE stable_user_id END AS org_id
		 FROM users
		 WHERE deleted_at IS NULL AND (
			${inJson('personal_org_id', '?1')}
			OR ((personal_org_id IS NULL OR TRIM(personal_org_id) = '') AND ${inJson('stable_user_id', '?1')})
		 )`,
		JSON.stringify(orgIds),
	)
	return new Map(found.map((row) => [row.org_id, row.person]))
}

export async function canReadCredentialTransferSource(
	db: D1Database,
	fromOrgId: string,
	actorUserId: string | undefined,
) {
	const fromPerson = (await personalOrgPersons(db, [fromOrgId])).get(fromOrgId)
	return !fromPerson || fromPerson === actorUserId
}

export async function reviewCredentialTransfer(input: {
	env: Env
	plan: OrgTransferPlan
	snapshot: OrgTransferSnapshot
	credentialIds: ReadonlySet<string>
	packageIds: ReadonlySet<string>
	now?: () => number
}): Promise<{
	clashes: Array<OrgTransferFinding>
	blockers: Array<OrgTransferFinding>
	warnings: Array<OrgTransferFinding>
	details: CredentialTransferDetails
}> {
	const { plan, snapshot } = input
	const { from, to } = plan
	const clashes: Array<OrgTransferFinding> = []
	const blockers: Array<OrgTransferFinding> = []
	const ids = [...input.credentialIds].toSorted()

	const buckets = new Map(
		snapshot.source.secret_buckets.map((row) => [text(row, 'id'), row]),
	)
	const entryById = new Map(
		snapshot.source.secret_entries
			.filter((row) => input.credentialIds.has(text(row, 'id')))
			.map((row) => [text(row, 'id'), row]),
	)
	const integrationById = new Map(
		snapshot.source.user_integrations.map((row) => [text(row, 'id'), row]),
	)
	for (const id of ids) {
		const entry = entryById.get(id)
		const integration = integrationById.get(id)
		if (!entry && !integration) {
			blockers.push({
				code: 'credential_not_in_source',
				message: `Credential ${id} is not a selectable secret or OAuth connection of @${from.slug}. Only its owner can select a personal credential; MCP servers must reconnect in @${to.slug}.`,
				subject: id,
			})
			continue
		}
		const reason = integration
			? integrationNotMovableReason(integration)
			: entry && notMovableReason(entry, buckets.get(text(entry, 'bucket_id')))
		if (reason) {
			const name = text((integration ?? entry)!, 'name')
			blockers.push({
				code: 'credential_not_movable',
				message: `Credential ${name} cannot move: ${reason}.`,
				table: integration ? 'user_integrations' : 'secret_entries',
				subject: name,
			})
		}
	}
	for (const row of plan.moves.user_integrations) {
		const name = text(row, 'name')
		if (
			snapshot.target.mcp_server_settings.some(
				(server) => text(server, 'name') === name && isLiveRow(server),
			)
		) {
			clashes.push({
				code: 'target_row_exists',
				message: `@${to.slug} already has an MCP server named ${name}. Rename it or the connection before moving.`,
				table: 'mcp_server_settings',
				subject: name,
			})
		}
	}

	const review = await reviewCredentialTransferRows({
		...input,
		from,
		to,
		moves: plan.moves,
		movedGrantIds: new Set(plan.moves.grants.map((row) => text(row, 'id'))),
	})
	return {
		...review,
		clashes: [...clashes, ...review.clashes],
		blockers: [...blockers, ...review.blockers],
	}
}

export async function reviewCredentialRemoval(input: {
	env: Env
	from: OrgTransferPlan['from']
	to: OrgTransferPlan['to']
	connections: Array<OrgTransferRow>
}) {
	return reviewCredentialTransferRows({
		...input,
		credentialIds: new Set(input.connections.map((row) => text(row, 'id'))),
		packageIds: new Set(),
		moves: {
			user_integrations: input.connections,
			secret_entries: [],
			saved_packages: [],
		},
		movedGrantIds: new Set(),
		removing: true,
	})
}

async function reviewCredentialTransferRows(input: {
	env: Env
	from: OrgTransferPlan['from']
	to: OrgTransferPlan['to']
	moves: Pick<
		OrgTransferPlan['moves'],
		'user_integrations' | 'secret_entries' | 'saved_packages'
	>
	movedGrantIds: ReadonlySet<string>
	credentialIds: ReadonlySet<string>
	packageIds: ReadonlySet<string>
	removing?: boolean
}) {
	const { from, to, moves } = input
	const db = input.env.APP_DB
	const clashes: Array<OrgTransferFinding> = []
	const blockers: Array<OrgTransferFinding> = []
	const warnings: Array<OrgTransferFinding> = []
	const ids = [...input.credentialIds].toSorted()
	const packageIdsJson = JSON.stringify([...input.packageIds])
	const moved = new Map(
		[...moves.secret_entries, ...moves.user_integrations].map((row) => [
			text(row, 'id'),
			row,
		]),
	)
	const movedIds = new Set(moved.keys())
	const idsJson = JSON.stringify([...movedIds])
	const nameOf = (id: string) => text(moved.get(id) ?? {}, 'name') || id
	const persons = await personalOrgPersons(db, [from.id, to.id])
	const fromPerson = persons.get(from.id) ?? null
	const toPerson = persons.get(to.id) ?? null
	const movedPackageNames = new Map(
		moves.saved_packages.map((row) => [text(row, 'id'), text(row, 'name')]),
	)
	const movedKodyIds = new Set(
		moves.saved_packages.map((row) => text(row, 'kody_id').toLowerCase()),
	)

	const [
		mappings,
		targetMappings,
		grants,
		orgGrants,
		appMappings,
		webhooks,
		providerBindings,
		pausedEnablements,
		localReadRows,
		rawSigningRows,
		placementOptIns,
	] = await Promise.all([
		rows<OrgTransferRow & ScanMappingRow>(
			db,
			`SELECT m.id, m.package_id, m.need_key, m.target, m.person_user_id,
				m.enablement_id, m.credential_ids_json,
				p.name AS package_name, s.id AS source_id,
				COALESCE(s.serving_commit, s.published_commit) AS needs_commit
			 FROM credential_mappings m
			 LEFT JOIN saved_packages p ON p.id = m.package_id AND p.user_id = m.org_id
			 LEFT JOIN entity_sources s ON s.id = p.source_id AND s.user_id = m.org_id
			 WHERE m.org_id = ?1 AND ${jsonArrayHits('m.credential_ids_json', '?2')}
			 ORDER BY m.package_id, m.need_key, m.target, m.id`,
			from.id,
			idsJson,
		),
		rows(
			db,
			`SELECT id, package_id, need_key, target, person_user_id, enablement_id
			 FROM credential_mappings
			 WHERE org_id = ?1 AND ${inJson('package_id', '?2')}`,
			to.id,
			packageIdsJson,
		),
		rows(
			db,
			`SELECT id, resource_id, subject_type, subject_id FROM grants
			 WHERE org_id = ?1 AND resource_type = 'credential' AND deleted_at IS NULL
			   AND subject_type != 'package'
			   AND ${inJson('resource_id', '?2')}
			 ORDER BY resource_id, id`,
			from.id,
			idsJson,
		),
		rows(
			db,
			`SELECT credential_id, user_id, org_id FROM credential_org_grants
			 WHERE ${inJson('credential_id', '?1')}
			 ORDER BY credential_id, org_id`,
			idsJson,
		),
		rows(
			db,
			`SELECT g.id, g.org_username, g.kody_id, m.need_key, m.credential_ids_json
			 FROM package_app_grant_credential_mappings m
			 JOIN package_app_oauth_grants g ON g.id = m.grant_id
			 WHERE g.revoked_at IS NULL AND ${jsonArrayHits('m.credential_ids_json', '?1')}
			 ORDER BY g.org_username, g.kody_id, g.id, m.need_key`,
			idsJson,
		),
		rows(
			db,
			`SELECT w.id, w.package_id, w.webhook_name, w.hmac_credential_id,
				w.previous_hmac_credential_id, p.name AS package_name
			 FROM webhook_endpoints w
			 LEFT JOIN saved_packages p ON p.id = w.package_id AND p.user_id = w.user_id
			 WHERE w.user_id = ?1 AND (
				${inJson('w.hmac_credential_id', '?2')}
				OR ${inJson('w.previous_hmac_credential_id', '?2')}
			 )
			 ORDER BY w.id`,
			from.id,
			idsJson,
		),
		rows(
			db,
			`SELECT provider_id, door_credential_id FROM secret_provider_bindings
			 WHERE user_id = ?1 AND ${inJson('door_credential_id', '?2')}
			 ORDER BY provider_id`,
			from.id,
			idsJson,
		),
		rows(
			db,
			`SELECT id, paused_credential_id FROM enablements
			 WHERE org_id = ?1 AND ${inJson('paused_credential_id', '?2')}
			 ORDER BY id`,
			from.id,
			idsJson,
		),
		rows(
			db,
			`SELECT credential_id, enabled FROM credential_local_read_settings
			 WHERE ${inJson('credential_id', '?1')}`,
			idsJson,
		),
		rows(
			db,
			`SELECT credential_id, enabled FROM credential_raw_signing_settings
			 WHERE ${inJson('credential_id', '?1')}`,
			idsJson,
		),
		rows(
			db,
			`SELECT credential_id, query, path, body, source FROM credential_fill_placement_opt_ins
			 WHERE ${inJson('credential_id', '?1')}`,
			idsJson,
		),
	])

	const sourceUsers: Array<CredentialTransferSourceUser> = []
	const used = (user: CredentialTransferSourceUser, message: string) => {
		sourceUsers.push(user)
		blockers.push({
			code: 'credential_used_in_source',
			message,
			table: 'secret_entries',
			subject: `${user.credential} <- ${user.subject}`,
		})
	}

	const mappingsMoved: CredentialTransferDetails['mappings_moved'] = []
	const declaredMappings = await filterTransferMappings({
		env: input.env,
		ownerId: from.id,
		mappings,
	})
	for (const row of declaredMappings) {
		const packageId = text(row, 'package_id')
		const packageName = text(row, 'package_name') || packageId
		const hits = stringList(row['credential_ids_json']).filter((id) =>
			movedIds.has(id),
		)
		if (input.packageIds.has(packageId)) {
			// Move the mapping only when every credential it names moves.
			const left = stringList(row['credential_ids_json']).filter(
				(id) => !movedIds.has(id),
			)
			if (left.length > 0) {
				blockers.push({
					code: 'credential_mapping_partial',
					message: `${packageName} maps ${text(row, 'need_key')} to ${hits.map(nameOf).join(', ')} and ${left.length} credential(s) that stay in @${from.slug}; add them to credentialIds or remap the need first.`,
					table: 'credential_mappings',
					subject: `${packageName} ${text(row, 'need_key')}`,
				})
				continue
			}
			mappingsMoved.push({
				id: text(row, 'id'),
				package: movedPackageNames.get(packageId) ?? packageName,
				need: text(row, 'need_key'),
				target: text(row, 'target'),
			})
			continue
		}
		for (const id of hits) {
			used(
				{
					credential: nameOf(id),
					kind: 'mapping',
					subject: `${packageName} ${text(row, 'need_key')}`,
				},
				`${packageName} stays in @${from.slug} and maps ${text(row, 'need_key')} to ${nameOf(id)}; move the package in the same batch or remap it first.`,
			)
		}
	}
	// The unique key of a mapping row; only an exact match collides.
	const mappingKey = (row: Record<string, unknown>) =>
		JSON.stringify(
			[
				'package_id',
				'need_key',
				'target',
				'person_user_id',
				'enablement_id',
			].map((column) => text(row, column)),
		)
	const targetMappingKeys = new Set(targetMappings.map(mappingKey))
	for (const mapping of mappingsMoved) {
		const row = declaredMappings.find(
			(entry) => text(entry, 'id') === mapping.id,
		)
		if (row && targetMappingKeys.has(mappingKey(row))) {
			clashes.push({
				code: 'credential_mapping_exists',
				message: `@${to.slug} already holds a ${mapping.target} credential mapping for ${mapping.package} ${mapping.need}; clear it before moving.`,
				table: 'credential_mappings',
				subject: `${mapping.package} ${mapping.need}`,
			})
		}
	}

	for (const row of grants) {
		if (input.movedGrantIds.has(text(row, 'id'))) continue
		const id = text(row, 'resource_id')
		used(
			{
				credential: nameOf(id),
				kind: 'grant',
				subject: `${text(row, 'subject_type')} ${text(row, 'subject_id')}`,
			},
			`${nameOf(id)} is granted to ${text(row, 'subject_type')} ${text(row, 'subject_id')} in @${from.slug}; grants do not move, so revoke it first.`,
		)
	}

	const dormantOrgGrants: CredentialTransferDetails['dormant_org_grants'] = []
	for (const row of orgGrants) {
		const id = text(row, 'credential_id')
		const orgId = text(row, 'org_id')
		const grantor = text(row, 'user_id')
		if (input.removing) {
			if (fromPerson !== null && grantor === fromPerson) {
				used(
					{ credential: nameOf(id), kind: 'org_grant', subject: orgId },
					`${nameOf(id)} is a personal credential granted to org ${orgId}, which would lose it; revoke that grant first.`,
				)
			}
			continue
		}
		const live =
			(fromPerson !== null && grantor === fromPerson) ||
			(toPerson !== null && grantor === toPerson)
		if (!live) {
			dormantOrgGrants.push({ credential: nameOf(id), org_id: orgId })
			continue
		}
		if (toPerson !== null && grantor === toPerson) {
			// Moving into its grantor's personal org turns the grant back on.
			if (orgId === from.id) {
				dormantOrgGrants.push({ credential: nameOf(id), org_id: orgId })
				continue
			}
			used(
				{ credential: nameOf(id), kind: 'org_grant', subject: orgId },
				`${nameOf(id)} has a personal grant to org ${orgId} that the move into a personal org would turn back on; revoke it first.`,
			)
			continue
		}
		if (orgId === to.id) {
			dormantOrgGrants.push({ credential: nameOf(id), org_id: orgId })
			continue
		}
		used(
			{ credential: nameOf(id), kind: 'org_grant', subject: orgId },
			`${nameOf(id)} is a personal credential granted to org ${orgId}, which would lose it; revoke that grant first.`,
		)
	}

	for (const row of appMappings) {
		const kodyId = text(row, 'kody_id').toLowerCase()
		if (text(row, 'org_username') === from.slug && movedKodyIds.has(kodyId)) {
			continue
		}
		const app = `@${text(row, 'org_username')}/${text(row, 'kody_id')}`
		for (const id of stringList(row['credential_ids_json']).filter((id) =>
			movedIds.has(id),
		)) {
			used(
				{
					credential: nameOf(id),
					kind: 'app',
					subject: `${app} ${text(row, 'need_key')}`,
				},
				`App ${app} has a person's grant that maps ${text(row, 'need_key')} to ${nameOf(id)}; move the app's package in the same batch or have them remap it.`,
			)
		}
	}

	for (const row of webhooks) {
		if (input.packageIds.has(text(row, 'package_id'))) continue
		const label = `${text(row, 'package_name') || text(row, 'package_id')} ${text(row, 'webhook_name')}`
		for (const column of [
			'hmac_credential_id',
			'previous_hmac_credential_id',
		]) {
			const id = text(row, column)
			if (!movedIds.has(id)) continue
			used(
				{ credential: nameOf(id), kind: 'webhook', subject: label },
				`Webhook ${label} stays in @${from.slug} and verifies with ${nameOf(id)}; move its package in the same batch or rotate its signing secret first.`,
			)
		}
	}

	// Older secret providers name the secret instead of its id.
	const nameReferences = (
		await Promise.all(
			moves.secret_entries.map(async (row) =>
				(
					await listKnownSecretNameReferences({
						db,
						orgId: from.id,
						name: text(row, 'name'),
					})
				).map((reference) => ({ reference, name: text(row, 'name') })),
			),
		)
	).flat()
	for (const { reference, name } of nameReferences) {
		if (input.packageIds.has(reference.package_id)) continue
		used(
			{
				credential: name,
				kind: 'secret_provider',
				subject: reference.label,
			},
			`${reference.label} in @${from.slug} looks ${name} up by name; move its package in the same batch or point it at another secret first.`,
		)
	}

	for (const row of providerBindings) {
		const id = text(row, 'door_credential_id')
		used(
			{
				credential: nameOf(id),
				kind: 'secret_provider',
				subject: text(row, 'provider_id'),
			},
			`Secret provider ${text(row, 'provider_id')} in @${from.slug} opens with ${nameOf(id)}; reconnect it with another credential first.`,
		)
	}

	const paused: CredentialTransferDetails['paused_enablements'] = []
	for (const row of pausedEnablements) {
		const id = text(row, 'paused_credential_id')
		paused.push({ credential: nameOf(id), enablement_id: text(row, 'id') })
		warnings.push({
			code: 'credential_paused_enablement',
			message: `Enablement ${text(row, 'id')} is paused on ${nameOf(id)}; resume it after the move if it should run.`,
			table: 'enablements',
			subject: text(row, 'id'),
		})
	}

	const settingOn = (list: Array<OrgTransferRow>, id: string) =>
		list.some(
			(row) =>
				text(row, 'credential_id') === id && Number(row['enabled']) === 1,
		)
	const credentials: Array<CredentialTransferCredential> = []
	for (const [id, row] of [...moved].toSorted(([a], [b]) =>
		a.localeCompare(b),
	)) {
		const platformAppSlug = text(row, 'platform_app_slug')
		const optIn = placementOptIns.find(
			(entry) => text(entry, 'credential_id') === id,
		)
		const localReads = settingOn(localReadRows, id) ? 'reset_off' : 'off'
		const rawSigning = settingOn(rawSigningRows, id) ? 'reset_off' : 'off'
		for (const [setting, state] of [
			['local reads', localReads],
			['raw signing', rawSigning],
		] as const) {
			if (state !== 'reset_off') continue
			warnings.push({
				code: 'credential_setting_reset',
				message: `${text(row, 'name')} has ${setting} on in @${from.slug}; the move turns it off. Turn it on again in @${to.slug} if needed.`,
				table: 'secret_entries',
				subject: `${text(row, 'name')} ${setting}`,
			})
		}
		credentials.push({
			id,
			name: text(row, 'name'),
			kind: platformAppSlug ? 'oauth' : text(row, 'kind') || 'secret',
			provider: row['provider'] == null ? null : text(row, 'provider'),
			from_owner: fromPerson !== null ? 'personal' : 'org',
			to_owner: toPerson !== null ? 'personal' : 'org',
			allowed_hosts: stringList(
				row[platformAppSlug ? 'required_hosts_json' : 'allowed_hosts'],
			),
			allowed_packages: stringList(
				row[platformAppSlug ? 'allowed_packages_json' : 'allowed_packages'],
			),
			placement: parseJson(row['placement_json']),
			placement_origin:
				row['placement_origin'] == null ? null : text(row, 'placement_origin'),
			fill_placement_opt_in: optIn
				? {
						query: Number(optIn['query']) === 1,
						path: Number(optIn['path']) === 1,
						body: Number(optIn['body']) === 1,
						source: text(optIn, 'source'),
					}
				: null,
			local_reads: localReads,
			raw_signing: rawSigning,
			...(platformAppSlug
				? {
						platform_app_slug: platformAppSlug,
						account_label:
							row['account_label'] == null ? null : text(row, 'account_label'),
						requested_scopes: stringList(row['scopes_json']),
						granted_scopes:
							row['granted_scopes_json'] == null
								? null
								: stringList(row['granted_scopes_json']),
						grant_revision: await sha256Hex(
							JSON.stringify([
								row['access_token_encrypted'] ?? null,
								row['refresh_token_encrypted'] ?? null,
							]),
						),
					}
				: { updated_at: text(row, 'updated_at') }),
		})
	}

	return {
		clashes,
		blockers,
		warnings,
		details: {
			credential_ids: ids,
			credentials,
			mappings_moved: mappingsMoved,
			source_users: sourceUsers,
			dormant_org_grants: dormantOrgGrants,
			paused_enablements: paused,
		},
	}
}

/** The credential rows the shared batch does not move on its own. */
export function buildCredentialTransferStatements(input: {
	db: D1Database
	plan: OrgTransferPlan
	details: CredentialTransferDetails
	now: string
}): Array<D1PreparedStatement> {
	const { db, plan, details, now } = input
	const statements: Array<D1PreparedStatement> = []
	const movedIds = movedCredentialRows(plan).map((row) => text(row, 'id'))
	if (movedIds.length === 0) return statements
	const virtualId = credentialTransferTargetBucketId(plan.to.id)
	if (
		[...plan.bucketMerges.secret_buckets.values()].some(
			(id) => id === virtualId,
		)
	) {
		statements.push(
			db
				// Ignored when an earlier transfer created it. A user bucket
				// created since planning leaves the entry's bucket missing, so
				// the deferred foreign key fails the batch instead.
				.prepare(
					`INSERT OR IGNORE INTO secret_buckets (id, user_id, scope, binding_key, created_at, updated_at)
					 VALUES (?, ?, 'user', '', ?, ?)`,
				)
				.bind(virtualId, plan.to.id, now, now),
		)
	}
	const idsJson = JSON.stringify(movedIds)
	if (details.mappings_moved.length > 0) {
		statements.push(
			db
				.prepare(
					`UPDATE credential_mappings SET org_id = ?, updated_at = ?
					 WHERE org_id = ? AND ${inJson('id', '?')}`,
				)
				.bind(
					plan.to.id,
					now,
					plan.from.id,
					JSON.stringify(details.mappings_moved.map((row) => row.id)),
				),
		)
	}
	for (const table of [
		'credential_local_read_settings',
		'credential_raw_signing_settings',
	]) {
		statements.push(
			db
				.prepare(`DELETE FROM ${table} WHERE ${inJson('credential_id', '?')}`)
				.bind(idsJson),
		)
	}
	return statements
}

/** One page of the credential source-usage scan; see `scanCredentialSourceUsage`. */
export type CredentialSourceUsageScan = {
	/** Packages that stay in the source and were scanned in this page. */
	scanned: number
	/** Pass back as `credentialUseCursor` to scan the rest; null when done. */
	next_cursor: string | null
	source_users: Array<CredentialTransferSourceUser>
	unknown: Array<{ package: string; reason: string }>
	blockers: Array<OrgTransferFinding>
	warnings: Array<OrgTransferFinding>
	/** [package id, input digest] for every package this page covered. */
	digests: Array<[string, string]>
	/** Packages this page read from the scan cache instead of scanning. */
	cached: number
	/** False when this worker has no CREDENTIAL_USE_CACHE_KV binding. */
	cache_bound: boolean
	/** The package at `next_cursor` and why the page stopped there. */
	stopped_at: { package_id: string; package: string; reason: string } | null
}

export function credentialSourceUsageDryRunRefusals(
	scan: CredentialSourceUsageScan,
	fromSlug: string,
	cursor: string | null,
): Array<OrgTransferFinding> {
	const findings = [...scan.blockers]
	if (scan.unknown.length > 0)
		findings.push(credentialUseUnknownFinding(scan.unknown, fromSlug))
	if (scan.next_cursor !== null) {
		const subject = scan.stopped_at?.package ?? scan.next_cursor
		findings.push({
			code: 'credential_use_unscanned',
			table: 'saved_packages',
			subject,
			message:
				scan.next_cursor === cursor &&
				isCallerScopesDeferral(scan.stopped_at?.reason)
					? `The credential-use scan stopped at ${subject}: caller scopes did not finish computing in time (${scan.stopped_at?.reason}). This is transient and not a complete consumer list. Run the dry run again with the same credentialUseCursor.`
					: scan.next_cursor === cursor
						? `The credential-use scan made no progress at ${subject} (${scan.stopped_at?.reason ?? 'unknown reason'}). This is not a complete consumer list. Run a credential-only dry run to give the scan more time, or report the stalled cursor if that still stalls.`
						: `The credential-use scan stopped at ${subject}. This is not a complete consumer list. Continue the dry run with credential_use_scan.next_cursor.`,
		})
	}
	return findings
}

/** Owner-wide metadata shared by pages of a single pass under the write leases. */
export function createCredentialSourceUsagePass(env: Env, ownerId: string) {
	const loadCredentials = () =>
		listOrgReachableCredentials({
			db: env.APP_DB,
			orgId: ownerId as OwnerId,
		})
	const ownerMetadata = createCredentialUseOwnerMetadataReader(
		env.APP_DB,
		ownerId,
	)
	let credentials: ReturnType<typeof listOrgReachableCredentials> | undefined
	const digest = (
		metadata: string,
		descriptors: Awaited<NonNullable<typeof credentials>>,
	) =>
		sha256Hex(
			JSON.stringify([
				metadata,
				descriptors.toSorted((a, b) => a.id.localeCompare(b.id)),
			]),
		)
	return {
		readCredentials: () => (credentials ??= loadCredentials()),
		callerScopes: createCallerScopePass(),
		readOwnerMetadata: ownerMetadata.read,
		async snapshotDigest() {
			const metadata = await ownerMetadata.snapshotDigest()
			return metadata && credentials
				? digest(metadata, await credentials)
				: null
		},
		async currentDigest() {
			return digest(
				await ownerMetadata.currentDigest(),
				await loadCredentials(),
			)
		},
	}
}

/**
 * Code in packages that stay in the source that names or auto-resolves a
 * moved credential, including through imports, a page at a time in package
 * id order from `cursor`. Budget-bound, so it stays out of the fingerprint:
 * dry runs page it with `next_cursor` and apply scans it whole and refuses
 * on any use, unknown or unfinished page.
 */
export async function scanCredentialSourceUsage(input: {
	env: Env
	from: { id: string; slug: string }
	credentialIds: ReadonlySet<string>
	packageIds: ReadonlySet<string>
	cursor: string | null
	budget?: Parameters<typeof scanPackagesCredentialUse>[0]['budget']
	nowMs?: () => number
	/** Scan only these staying packages (a recheck of changed digests). */
	onlyPackageIds?: ReadonlySet<string>
	/** Return digests only, reading no bundles. */
	digestsOnly?: boolean
	maxPackages?: number
	callerScopePaging?: CallerScopePaging
	pass?: ReturnType<typeof createCredentialSourceUsagePass>
}): Promise<CredentialSourceUsageScan> {
	const { from } = input
	const pageSize = input.maxPackages ?? credentialSourcePackagePageSize
	const sourceUsers: Array<CredentialTransferSourceUser> = []
	const blockers: Array<OrgTransferFinding> = []
	const warnings: Array<OrgTransferFinding> = []
	const unknownUsage: CredentialSourceUsageScan['unknown'] = []
	const sourcePackages =
		input.credentialIds.size === 0
			? []
			: await rows<{
					id: string
					name: string
					sourceId: string
				}>(
					input.env.APP_DB,
					`SELECT id, name, source_id AS sourceId FROM saved_packages
		 WHERE user_id = ?1 AND deleted_at IS NULL AND source_id IS NOT NULL
		   AND NOT ${inJson('id', '?2')} AND id >= ?3
		   ${input.onlyPackageIds ? `AND ${inJson('id', '?4')}` : ''}
		 ORDER BY id LIMIT ${pageSize + 1}`,
					from.id,
					JSON.stringify([...input.packageIds]),
					input.cursor ?? '',
					...(input.onlyPackageIds
						? [JSON.stringify([...input.onlyPackageIds])]
						: []),
				)
	const cacheBound = Boolean(
		(input.env as Env & { CREDENTIAL_USE_CACHE_KV?: KVNamespace })
			.CREDENTIAL_USE_CACHE_KV,
	)
	if (sourcePackages.length === 0) {
		return {
			scanned: 0,
			next_cursor: null,
			source_users: [],
			unknown: [],
			blockers: [],
			warnings: [],
			digests: [],
			cached: 0,
			cache_bound: cacheBound,
			stopped_at: null,
		}
	}
	const credentials = await (input.pass?.readCredentials() ??
		listOrgReachableCredentials({
			db: input.env.APP_DB,
			orgId: from.id as OwnerId,
		}))
	const scanned = await scanPackagesCredentialUse({
		env: input.env,
		ownerId: from.id,
		packages: sourcePackages.slice(0, pageSize),
		excludedAppPackageIds: input.packageIds,
		credentials,
		budget: input.budget,
		nowMs: input.nowMs,
		digestsOnly: input.digestsOnly,
		callerScopePaging: input.callerScopePaging,
		readOwnerMetadata: input.pass?.readOwnerMetadata,
		callerScopePass: input.pass?.callerScopes,
	})
	const deferredIndex = scanned.findIndex((usage) => usage.deferred)
	const firstDeferred = deferredIndex < 0 ? undefined : scanned[deferredIndex]
	const sourceUsage =
		deferredIndex < 0 ? scanned : scanned.slice(0, deferredIndex)
	const nextPackage = sourcePackages[pageSize]
	const used = (user: CredentialTransferSourceUser, message: string) => {
		sourceUsers.push(user)
		blockers.push({
			code: 'credential_used_in_source',
			message,
			table: 'secret_entries',
			subject: `${user.credential} <- ${user.subject}`,
		})
	}
	for (const usage of sourceUsage) {
		for (const use of usage.uses) {
			if (!input.credentialIds.has(use.credential_id)) continue
			const via = use.via ? ` through ${use.via}` : ''
			if (use.how === 'literal') {
				warnings.push({
					code: 'credential_maybe_used_in_source',
					message: `${usage.package} stays in @${from.slug} and its code${via} names "${use.ref}" in a string; check it does not use ${use.credential}.`,
					table: 'published_bundle_artifacts',
					subject: `${use.credential} <- ${usage.package}`,
				})
				continue
			}
			used(
				{
					credential: use.credential,
					kind: use.how === 'mapping' ? 'mapping' : 'code',
					subject: `${usage.package}${via}`,
				},
				use.how === 'auto'
					? `${usage.package} stays in @${from.slug} and its need ${use.ref}${via} can auto-resolve to ${use.credential}; move it in the same batch or map the need to another credential first.`
					: use.how === 'mapping'
						? `${usage.package} stays in @${from.slug} and its need ${use.ref}${via} resolves to ${use.credential} through a stored mapping; move it in the same batch or remap the need first.`
						: `${usage.package} stays in @${from.slug} and its code${via} fills {{secret:${use.ref}}} from ${use.credential}; move it in the same batch or change the code first.`,
			)
		}
		if (usage.status === 'unknown') {
			unknownUsage.push({
				package: usage.package,
				reason: usage.unknown_reason ?? 'unknown',
			})
		}
	}
	if (unknownUsage.length > 0) {
		warnings.push({
			code: 'credential_use_unknown',
			message: `Could not resolve credential use for ${unknownUsage.length} package(s) that stay in @${from.slug} (credential_use_scan.unknown lists them); their use of a moved credential is unknown, not none.`,
			table: 'saved_packages',
			subject: `${unknownUsage.length} package(s)`,
		})
	}

	return {
		scanned: sourceUsage.length,
		next_cursor: firstDeferred?.package_id ?? nextPackage?.id ?? null,
		source_users: sourceUsers,
		unknown: unknownUsage,
		blockers,
		warnings,
		digests: sourceUsage.map((usage) => [usage.package_id, usage.digest ?? '']),
		cached: sourceUsage.filter((usage) => usage.cached).length,
		cache_bound: cacheBound,
		stopped_at: firstDeferred
			? {
					package_id: firstDeferred.package_id,
					package: firstDeferred.package,
					reason: firstDeferred.unknown_reason ?? 'not scanned (scan budget)',
				}
			: nextPackage
				? {
						package_id: nextPackage.id,
						package: nextPackage.name,
						reason: 'package page limit',
					}
				: null,
	}
}

export const orgTransferApplyMaxScanPages = 500
/** Preserve the coverage of the wider pages within the 10,000-step limit. */
export const workflowCredentialUseMaxPages = Math.ceil(
	(orgTransferApplyMaxScanPages * credentialSourcePackagePageSize) /
		workflowCredentialUsePageSize,
)

/** What a credential-use scan page keeps: ids, names, cursors and digests. */
export type CredentialSourceUsagePage = Pick<
	CredentialSourceUsageScan,
	| 'next_cursor'
	| 'scanned'
	| 'blockers'
	| 'unknown'
	| 'digests'
	| 'cached'
	| 'cache_bound'
	| 'stopped_at'
>

export function credentialSourceUsagePage(
	scan: CredentialSourceUsageScan,
): CredentialSourceUsagePage {
	return {
		next_cursor: scan.next_cursor,
		scanned: scan.scanned,
		blockers: scan.blockers,
		unknown: scan.unknown,
		digests: scan.digests,
		cached: scan.cached,
		cache_bound: scan.cache_bound,
		stopped_at: scan.stopped_at,
	}
}

export type CredentialSourceUsageProgress = {
	pages: number
	scanned: number
	cached: number
	cache_bound: boolean
}

/**
 * Drives `scanCredentialSourceUsage` pages from the start to the end of the
 * source, for every apply path: `runPage` runs one page (a durable workflow
 * step, or a direct call). Refuses on any use, any unknown, a page that
 * made no progress, or `stop` (a caller's own limit) before the next page.
 */
export async function driveCredentialSourceUsageScan(input: {
	from: { slug: string }
	maxPages?: number
	runPage: (
		cursor: string | null,
		page: number,
	) => Promise<CredentialSourceUsagePage>
	stop?: (
		cursor: string | null,
		progress: CredentialSourceUsageProgress,
	) => Promise<OrgTransferFinding | null>
	onPage?: (page: CredentialSourceUsagePage) => void
	keepDigests?: boolean
}): Promise<{
	refusals: Array<OrgTransferFinding>
	progress: CredentialSourceUsageProgress
	digests: Map<string, string>
}> {
	const progress: CredentialSourceUsageProgress = {
		pages: 0,
		scanned: 0,
		cached: 0,
		cache_bound: true,
	}
	const digests = new Map<string, string>()
	const blockers: Array<OrgTransferFinding> = []
	const unknown: CredentialSourceUsageScan['unknown'] = []
	const done = (stopped: Array<OrgTransferFinding>) => ({
		refusals: [
			...stopped,
			...blockers,
			...(unknown.length > 0
				? [credentialUseUnknownFinding(unknown, input.from.slug)]
				: []),
		],
		progress,
		digests,
	})
	let cursor: string | null = null
	const maxPages = input.maxPages ?? orgTransferApplyMaxScanPages
	do {
		if (progress.pages >= maxPages) {
			return done([
				{
					code: 'credential_use_unscanned',
					message: `The credential-use scan of @${input.from.slug} did not finish in ${maxPages} pages (stopped at cursor ${cursor}); nothing moved. Applying again would stop at the same place, so report the cursor to the Kody team instead of retrying.`,
					table: 'saved_packages',
					subject: cursor ?? undefined,
				},
			])
		}
		const stopped = await input.stop?.(cursor, progress)
		if (stopped) return done([stopped])
		const from: string | null = cursor
		const page = await input.runPage(from, progress.pages)
		progress.pages += 1
		progress.scanned += page.scanned
		progress.cached += page.cached
		progress.cache_bound &&= page.cache_bound
		blockers.push(...page.blockers)
		unknown.push(...page.unknown)
		if (input.keepDigests !== false)
			for (const [id, digest] of page.digests) digests.set(id, digest)
		input.onPage?.(page)
		if (page.next_cursor !== null && page.next_cursor === from) {
			// A caller's own cap running out explains the stall better.
			const capped = await input.stop?.(page.next_cursor, progress)
			if (capped) return done([capped])
			const at = page.stopped_at
			if (isCallerScopesDeferral(at?.reason)) {
				return done([callerScopesUnscannedFinding(input.from.slug)])
			}
			return done([
				{
					code: 'credential_use_unscanned',
					message: `The credential-use scan of @${input.from.slug} made no progress on page ${progress.pages}: it stopped at ${at ? `${at.package} (${at.package_id})` : 'the package'} at cursor ${from} (${at?.reason ?? 'unknown reason'}; ${progress.scanned} package(s) scanned, ${progress.cached} from cache${progress.cache_bound ? '' : ', scan cache not bound'}). Nothing moved. Applying again would stall the same way: report this package and cursor to the Kody team, or move the package in the same batch.`,
					table: 'saved_packages',
					subject: at ? `${at.package} @ ${from}` : (from ?? undefined),
				},
			])
		}
		cursor = page.next_cursor
	} while (cursor !== null)
	return done([])
}

/** Caller scopes remained unavailable, leaving the source scan incomplete. */
export function callerScopesUnscannedFinding(slug: string): OrgTransferFinding {
	return {
		code: 'credential_use_unscanned',
		message: `The credential-use scan of @${slug} could not compute which callers can run its packages within the caller-scope budget. Nothing moved. This is transient: apply again.`,
		table: 'saved_packages',
		subject: `@${slug}`,
	}
}

export async function credentialScopeStallPackage(
	env: Env,
	ownerId: string,
	cursor: string,
	movingPackageIds: Iterable<string>,
) {
	try {
		const row = await env.APP_DB.prepare(
			`SELECT name FROM saved_packages
		 WHERE user_id = ? AND deleted_at IS NULL AND source_id IS NOT NULL
		   AND id >= ? AND id NOT IN (SELECT value FROM json_each(?))
		 ORDER BY id LIMIT 1`,
		)
			.bind(ownerId, cursor, JSON.stringify([...movingPackageIds]))
			.first<{ name: string }>()
		return row?.name
	} catch (error) {
		reportHandledError('package-transfer-stalled-package-lookup', error)
		return undefined
	}
}

export function credentialUseUnknownFinding(
	unknown: CredentialSourceUsageScan['unknown'],
	slug: string,
): OrgTransferFinding {
	const listed = unknown
		.slice(0, 20)
		.map((entry) => `${entry.package}: ${entry.reason}`)
		.join('; ')
	return {
		code: 'credential_use_unknown',
		message: `Credential use is unknown for ${unknown.length} package(s) that stay in @${slug} (${listed}${unknown.length > 20 ? '; …' : ''}); apply refuses until it resolves or they move in the same batch.`,
		table: 'saved_packages',
		subject: `${unknown.length} package(s)`,
	}
}
