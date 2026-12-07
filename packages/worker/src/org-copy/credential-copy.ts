import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	getApiTokenRecord,
	getApiTokenStatus,
} from '#worker/api-tokens/service.ts'
import { appVisitRequest } from '#worker/app-visit/authorize.ts'
import { withoutDerivedAccessCache } from '#worker/authorization/access-compile.ts'
import {
	authorize,
	authorizeOrgWide,
	AuthorizationError,
} from '#worker/authorization/authorize.ts'
import { readCredentialInject } from '#worker/credentials/credential-fields.ts'
import {
	credentialResource,
	listOrgCredentialsByIds,
} from '#worker/credentials/credential-ids.ts'
import { bumpUsableCredentialsGeneration } from '#worker/credentials/credential-read-generation.ts'
import { defaultNewCredentialFillPlacement } from '#worker/credentials/fill-placement.ts'
import {
	assertWithinEntitlement,
	assertWithinStorageBytesEntitlement,
	estimateEntitlementStorageEntryByteDelta,
} from '#worker/entitlements/service.ts'
import { resealStoredSecret } from '#worker/org-transfer/reencrypt.ts'
import { grantCreatorAccess } from '#worker/orgs/creator-access.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { isDisconnectedSecretEncryptedValue } from '#mcp/secrets/disconnected.ts'
import { prepareUpsertCredentialSecretEntryStatement } from '#mcp/secrets/repo.ts'
import type { StoredCredentialKind } from '#mcp/secrets/types.ts'
import { readVaultItemConfig } from '#mcp/secrets/vault-item-config.ts'

export const credentialCopyAccess =
	'The copier gets normal target creator access. No source grants, approved hosts, packages, or placement approvals are copied.'

export const credentialCopyFindingCodes = [
	'source_access_denied',
	'target_create_denied',
	'target_storage_unavailable',
	'private_vault',
	'reveal_required',
	'not_found',
	'not_copyable',
	'composition_requires_reconfiguration',
	'name_collision',
	'plan_drifted',
] as const

type Finding = {
	code: (typeof credentialCopyFindingCodes)[number]
	source_id?: string
	name?: string
	message: string
}

type StoredRow = {
	id: string
	name: string
	description: string
	kind: StoredCredentialKind
	provider: string | null
	config_json: string | null
	inject_json: string
	rotating_login: number
	encrypted_value: string
	expires_at: string | null
}

type CopyInput = {
	env: Env
	request: RequestContext
	fromOrgId: string
	toOrgId: string
	credentialIds: ReadonlyArray<string>
} & ({ mode: 'dry-run' } | { mode: 'apply'; expectedFingerprint: string })

function asFinding(
	code: Finding['code'],
	message: string,
	subject?: Pick<StoredRow, 'id'> & Partial<Pick<StoredRow, 'name'>>,
): Finding {
	return {
		code,
		message,
		...(subject && { source_id: subject.id, name: subject.name }),
	}
}

async function canRevealCopySource(
	env: Env,
	request: RequestContext,
	credential: { id: string; name: string },
) {
	return allowed(() =>
		authorize(
			{ env, request },
			'secret:read',
			credentialResource(request.org.id, credential),
		),
	)
}

async function allowed(check: () => Promise<unknown>) {
	try {
		await check()
		return true
	} catch (error) {
		if (!(error instanceof AuthorizationError)) throw error
		return false
	}
}

async function isAnotherPersonsVault(
	db: D1Database,
	orgId: string,
	actorId: string,
) {
	const row = await db
		.prepare(
			`SELECT 1 AS found FROM users
		 WHERE COALESCE(NULLIF(TRIM(personal_org_id), ''), stable_user_id) = ?
		   AND stable_user_id <> ?${andLiveDeletedAtSql()}`,
		)
		.bind(orgId, actorId)
		.first()
	return row !== null
}

async function readCopyableSecret(
	db: D1Database,
	ownerId: OwnerId,
	id: string,
) {
	const now = new Date().toISOString()
	const row = await db
		.prepare(
			`SELECT e.id, e.name, e.description, e.kind, e.provider, e.config_json,
		        e.inject_json, e.encrypted_value, e.expires_at,
		        CASE WHEN e.kind = 'login' AND json_valid(e.config_json)
		             THEN json_type(e.config_json, '$.refreshToken') = 'object'
		             ELSE 0 END AS rotating_login
		 FROM secret_entries e JOIN secret_buckets b ON e.bucket_id = b.id
		 WHERE b.user_id = ? AND e.id = ?
		   AND b.scope = 'user' AND b.binding_key = ''
		   AND b.deleted_at IS NULL AND e.deleted_at IS NULL
		   AND (e.expires_at IS NULL OR e.expires_at > ?)
		   AND (b.expires_at IS NULL OR b.expires_at > ?)`,
		)
		.bind(ownerId, id, now, now)
		.first<StoredRow>()
	if (
		!row ||
		isDisconnectedSecretEncryptedValue(row.encrypted_value) ||
		readVaultItemConfig(row.config_json)
	)
		return null
	return row
}

async function planCredentialCopy(
	input: CopyInput,
	actor: NonNullable<RequestContext['actor']>,
) {
	const { env, fromOrgId, toOrgId } = input
	const db = env.APP_DB
	const ids = [...new Set(input.credentialIds)].sort()
	const [from, to, fromPrivate, toPrivate] = await Promise.all([
		loadLiveOrgBindingForOrg(db, actor.userId, fromOrgId),
		loadLiveOrgBindingForOrg(db, actor.userId, toOrgId),
		isAnotherPersonsVault(db, fromOrgId, actor.userId),
		isAnotherPersonsVault(db, toOrgId, actor.userId),
	])
	const findings: Array<Finding> = []
	const reconnect: Array<{ source_id: string; name: string; message: string }> =
		[]
	const rows: Array<StoredRow> = []
	const sourceRequest = from && appVisitRequest(input.request, from)
	const targetRequest = to && appVisitRequest(input.request, to)
	if (fromPrivate) {
		findings.push(
			asFinding(
				'private_vault',
				'Only its owner can copy from a private vault.',
			),
		)
	} else if (!sourceRequest) {
		findings.push(
			asFinding(
				'source_access_denied',
				'Source organization is unavailable to the copier.',
			),
		)
	}
	const canCreate =
		!toPrivate &&
		targetRequest !== null &&
		(await allowed(() =>
			authorizeOrgWide({ env, request: targetRequest }, 'secret:create'),
		))
	if (!canCreate) {
		findings.push(
			asFinding(
				'target_create_denied',
				'The copier needs permission to create credentials in the target organization.',
			),
		)
	}
	const targetBucket = canCreate
		? await db
				.prepare(
					`SELECT id, (deleted_at IS NULL) AS live, expires_at FROM secret_buckets
				 WHERE user_id = ? AND scope = 'user' AND binding_key = ''`,
				)
				.bind(toOrgId)
				.first<{
					id: string
					live: number
					expires_at: string | null
				}>()
		: null
	const targetUnavailable =
		targetBucket && (!targetBucket.live || targetBucket.expires_at)
	if (targetUnavailable) {
		findings.push(
			asFinding(
				'target_storage_unavailable',
				'The target credentials bucket is unavailable.',
			),
		)
	}
	if (sourceRequest && !fromPrivate) {
		const credentials = await listOrgCredentialsByIds(db, fromOrgId, ids)
		for (const id of ids) {
			const credential = credentials.get(id)
			if (!credential?.live) {
				findings.push(
					asFinding('not_found', 'No live source credential with this id.', {
						id,
					}),
				)
				continue
			}
			if (
				credential.kind === 'integration' ||
				credential.kind === 'mcp-server'
			) {
				if (
					!(await allowed(() =>
						authorize(
							{ env, request: sourceRequest },
							'integration:view',
							credentialResource(sourceRequest.org.id, credential),
						),
					))
				) {
					findings.push(
						asFinding('not_found', 'No live source credential with this id.', {
							id,
						}),
					)
					continue
				}
				reconnect.push({
					source_id: id,
					name: credential.name,
					message:
						'Connections are not copied. Reconnect in the target organization.',
				})
				continue
			}
			if (!(await canRevealCopySource(env, sourceRequest, credential))) {
				findings.push(
					asFinding(
						'reveal_required',
						'The copier needs Reveal on the source credential.',
						{ id },
					),
				)
				continue
			}
			const row =
				credential.kind === 'secret'
					? await readCopyableSecret(db, sourceRequest.org.id, id)
					: null
			if (!row) {
				findings.push(
					asFinding(
						'not_copyable',
						'Only live, stored org-level credentials with values can be copied. Set up vault-backed credentials separately.',
						credential,
					),
				)
				continue
			}
			if (row.rotating_login) {
				reconnect.push({
					source_id: id,
					name: row.name,
					message:
						'Logins with rotating refresh tokens are not copied. Reconnect in the target organization.',
				})
				continue
			}
			if (readCredentialInject(row.inject_json)?.kind === 'composition') {
				findings.push(
					asFinding(
						'composition_requires_reconfiguration',
						'Credential compositions depend on source package and credential bindings. Set up the credential and approve a new composition in the target organization.',
						row,
					),
				)
				continue
			}
			if (!canCreate || targetUnavailable) continue
			const collision =
				targetBucket &&
				(await db
					.prepare(
						'SELECT (deleted_at IS NULL) AS live FROM secret_entries WHERE bucket_id = ? AND name = ?',
					)
					.bind(targetBucket.id, row.name)
					.first())
			if (collision) {
				findings.push(
					asFinding(
						'name_collision',
						'The target already has a record with this name.',
						row,
					),
				)
			} else {
				rows.push(row)
			}
		}
	}
	const plan = {
		from_org_id: fromOrgId,
		to_org_id: toOrgId,
		creates: rows.map((row) => ({
			source_id: row.id,
			name: row.name,
			kind: row.kind,
			expires_at: row.expires_at,
		})),
		reconnect,
		findings,
		access: credentialCopyAccess,
	}
	const fingerprint = await sha256Hex(
		JSON.stringify([plan, actor.userId, ids, rows, to?.role]),
	)
	return { plan, fingerprint, rows, targetBucket, from, to }
}

export async function runCredentialCopy(input: CopyInput) {
	const { env, request, fromOrgId, toOrgId } = input
	const db = env.APP_DB
	const actor = request.actor
	if (!actor || !['session', 'api-token'].includes(request.credential.kind)) {
		throw new McpCallerError(
			'Cross-organization credential copy requires a signed-in session or a device token from kody login. Organization-bound OAuth grants cannot copy across organizations.',
		)
	}
	if (fromOrgId === toOrgId)
		throw new McpCallerError('Source and target organizations must differ.')
	if (request.credential.kind === 'api-token') {
		const token =
			request.credential.id &&
			(await getApiTokenRecord({
				db,
				userId: actor.userId,
				tokenId: request.credential.id,
			}))
		if (
			!token ||
			token.org_binding !== 'user' ||
			token.created_via !== 'cli-login' ||
			getApiTokenStatus(token, new Date()) !== 'active'
		) {
			throw new McpCallerError(
				'Credential copy requires a user-owned device token from kody login. Tokens delegated through MCP or another token do not authorize cross-organization copy.',
			)
		}
	}

	const run = async () => {
		const { plan, fingerprint, rows, targetBucket, from, to } =
			await withoutDerivedAccessCache(() => planCredentialCopy(input, actor))
		const created: Array<{ source_id: string; target_id: string }> = []
		const warnings: Array<string> = []
		const result = { ...plan, fingerprint, created, warnings }
		if (input.mode === 'dry-run')
			return { ...result, outcome: 'planned' as const }
		if (fingerprint !== input.expectedFingerprint) {
			plan.findings.push(
				asFinding(
					'plan_drifted',
					'The plan changed. Review a new dry run before applying.',
				),
			)
		}
		if (!from || !to || plan.findings.length)
			return { ...result, outcome: 'refused' as const }
		if (!rows.length) return { ...result, outcome: 'applied' as const }
		const targetOwner = to.org.id
		await assertWithinEntitlement({
			db,
			userId: targetOwner,
			email: null,
			resource: 'secrets',
			requested: rows.length,
		})
		let requested = 0
		const audit = orgAuditWriterFromRequest(env, request)
		const audits: Array<ReturnType<typeof planOrgAuditOutbox>> = []
		const now = new Date().toISOString()
		const bucketId = targetBucket?.id ?? crypto.randomUUID()
		const statements: Array<D1PreparedStatement> = targetBucket
			? []
			: [
					db
						.prepare(`INSERT INTO secret_buckets (id, user_id, scope, binding_key)
				VALUES (?, ?, 'user', '')`)
						.bind(bucketId, targetOwner),
				]
		for (const row of rows) {
			const id = crypto.randomUUID()
			const ciphertext = await resealStoredSecret({
				env,
				from: from.org.id,
				to: targetOwner,
				ciphertext: row.encrypted_value,
			}).catch(() => {
				throw new McpCallerError(
					'A credential could not be sealed for the target. No copies were created.',
				)
			})
			requested += estimateEntitlementStorageEntryByteDelta({
				next: {
					key: row.name,
					value: {
						description: row.description,
						encryptedValue: ciphertext,
						allowedHosts: '[]',
						allowedPackages: '[]',
					},
				},
				existing: null,
			})
			statements.push(
				prepareUpsertCredentialSecretEntryStatement({
					db,
					createOnly: true,
					row: {
						bucket_id: bucketId,
						name: row.name,
						description: row.description,
						encrypted_value: ciphertext,
						allowed_hosts: '[]',
						allowed_packages: '[]',
						expires_at: row.expires_at,
						created_at: now,
						updated_at: now,
					},
					credential: {
						id,
						kind: row.kind,
						config_json: row.config_json,
						provider: row.provider,
						inject_json: row.inject_json,
						placement_json: JSON.stringify(defaultNewCredentialFillPlacement),
					},
				}),
			)
			const details = {
				fromOrgId,
				toOrgId,
				sourceCredentialId: row.id,
				targetCredentialId: id,
			}
			audits.push(
				planOrgAuditOutbox(audit, {
					orgId: fromOrgId,
					action: 'credential.copied_out',
					resourceType: 'credential',
					resourceId: row.id,
					details,
				}),
				planOrgAuditOutbox(audit, {
					orgId: toOrgId,
					action: 'credential.copied_in',
					resourceType: 'credential',
					resourceId: id,
					details,
				}),
			)
			created.push({ source_id: row.id, target_id: id })
		}
		await assertWithinStorageBytesEntitlement({
			db,
			env,
			userId: targetOwner,
			email: null,
			requested,
		})
		try {
			await db.batch([
				...statements,
				...audits.map((audit) => orgAuditOutboxInsertStatement(db, audit)),
			])
		} catch (error) {
			if (!String(error).includes('UNIQUE constraint failed')) {
				throw new McpCallerError('The copy batch could not be committed.')
			}
			const current = await withoutDerivedAccessCache(() =>
				planCredentialCopy(input, actor),
			)
			current.plan.findings.push(
				asFinding(
					'plan_drifted',
					'The target changed during apply. Review a new dry run.',
				),
			)
			return {
				...current.plan,
				fingerprint: current.fingerprint,
				created: [],
				warnings,
				outcome: 'refused' as const,
			}
		}
		bumpUsableCredentialsGeneration(db)
		await Promise.all(audits.map((entry) => commitOrgAuditOutbox(audit, entry)))
		try {
			await grantCreatorAccess({
				env,
				orgId: toOrgId,
				creatorUserId: actor.userId,
				creatorProfileId: request.credential.profileId,
				audit,
				resources: created.map(({ target_id }) => ({
					resourceType: 'credential',
					resourceId: target_id,
					family: 'secret',
				})),
			})
		} catch {
			warnings.push(
				'Copies were created, but creator access could not be fully granted. Review access in the target organization.',
			)
		}
		return { ...result, outcome: 'applied' as const }
	}

	if (input.mode === 'dry-run') return run()
	const [first, second] = [fromOrgId, toOrgId].sort() as [string, string]
	const lease = (orgId: string, write: typeof run) =>
		withAccountWriteLease({
			db,
			env,
			stableUserId: ownerIdFromStored(orgId),
			holder: 'admin-org-resource-copy',
			write,
		})
	return lease(first, () => lease(second, run))
}
