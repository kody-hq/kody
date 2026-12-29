import {
	withoutTemporaryListSql,
	withoutTemporaryPlacementSql,
} from '#worker/credentials/temporary-grants.ts'
import { roleHasFullAccess } from '#worker/orgs/admin-role-rules.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { parseJsonStringArray } from '@kody-internal/shared/json-parsing.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	getApiTokenRecord,
	getApiTokenStatus,
} from '#worker/api-tokens/service.ts'
import { appVisitRequest } from '#worker/app-visit/authorize.ts'
import { withoutAccessCacheWrites } from '#worker/authorization/access-compile.ts'
import {
	authorizeOrgWide,
	AuthorizationError,
	computeEffectivePermissions,
	hasOwnerAuthority,
} from '#worker/authorization/authorize.ts'
import { readCredentialInject } from '#worker/credentials/credential-fields.ts'
import { listOrgCredentialsByIds } from '#worker/credentials/credential-ids.ts'
import { bumpUsableCredentialsGeneration } from '#worker/credentials/credential-read-generation.ts'
import {
	assertWithinEntitlement,
	assertWithinStorageBytesEntitlement,
	estimateEntitlementStorageEntryByteDelta,
} from '#worker/entitlements/service.ts'
import { isActiveSiteAdmin } from '#worker/identity/permissions-db.ts'
import { resealStoredSecret } from '#worker/org-transfer/reencrypt.ts'
import type { OrgTransferFinding } from '#worker/org-transfer/findings.ts'
import { planGrantUpsert } from '#worker/orgs/access-writes.ts'
import { findMemberRole } from '#worker/orgs/creator-access.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { listSavedPackagesByIds } from '#worker/package-registry/repo.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { parseAllowedPackages } from '#worker/secrets/allowed-packages.ts'
import { isDisconnectedSecretEncryptedValue } from '#worker/secrets/disconnected.ts'
import { prepareUpsertCredentialSecretEntryStatement } from '#worker/secrets/repo.ts'
import type { StoredCredentialKind } from '#worker/secrets/types.ts'
import { readVaultItemConfig } from '#worker/secrets/vault-item-config.ts'
import {
	describeOAuthCopy,
	guardOAuthSourceMappings,
	matchingOAuthCopyApp,
	prepareOAuthCopy,
	prepareOAuthFinalize,
	readOAuthCopyApp,
	readOAuthCopySource,
	readOAuthCopyTarget,
	reviewOAuthCopyDependents,
	type OAuthCopyItem,
} from './oauth-copy.ts'

const credentialCopyAccess =
	'The copier gets normal target creator access. No source grants are copied. Allowed hosts and placement are retained; only allowed package IDs that exist in the target are retained.'

export const credentialCopyFindingCodes = [
	'source_access_denied',
	'target_create_denied',
	'target_storage_unavailable',
	'private_vault',
	'reveal_required',
	'not_found',
	'not_copyable',
	'vault_backed',
	'package_scoped',
	'allowed_packages_unavailable',
	'composition_requires_reconfiguration',
	'name_collision',
	'plan_drifted',
	'oauth_transfer_pending',
	'oauth_transfer_not_pending',
	'oauth_grant_changed',
	'connection_refresh_in_progress',
	'credential_used_in_source',
	'credential_use_unscanned',
	'credential_use_unknown',
] as const

export const credentialCopyReconnectCodes = [
	'platform_oauth',
	'byo_oauth',
	'external_oauth',
	'mcp_server',
	'rotating_login',
] as const

type Finding = {
	code: (typeof credentialCopyFindingCodes)[number]
	source_id?: string
	name?: string
	message: string
	skipped_allowed_package_ids?: Array<string>
}

type StoredRow = {
	id: string
	name: string
	description: string
	kind: StoredCredentialKind
	provider: string | null
	config_json: string | null
	inject_json: string
	placement_json: string | null
	allowed_hosts: string
	allowed_packages: string
	scope: string
	binding_key: string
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
} & (
	| { mode: 'dry-run' | 'finalize-dry-run' }
	| { mode: 'apply' | 'finalize-apply'; expectedFingerprint: string }
)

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

async function canRevealCopySource(env: Env, request: RequestContext) {
	// Switch to unified Reveal when #5916 lands.
	return (
		request.actor !== null &&
		!request.credential.profileId &&
		// Owner authority, not `secret:read`: a device token's scopes leave
		// reveal out, and this reads the value only to copy it.
		hasOwnerAuthority(await computeEffectivePermissions({ env, request })) &&
		(await isActiveSiteAdmin(env.APP_DB, request.actor.userId))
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
	// A copy never carries a temporary host, package, or placement part.
	return await db
		.prepare(
			`SELECT e.id, e.name, e.description, e.kind, e.provider, e.config_json,
		        e.inject_json, e.encrypted_value, e.expires_at,
		        ${withoutTemporaryPlacementSql('e.placement_json', 'e.id')} AS placement_json,
		        ${withoutTemporaryListSql('e.allowed_hosts', 'e.id', 'host')} AS allowed_hosts,
		        ${withoutTemporaryListSql('e.allowed_packages', 'e.id', 'package')} AS allowed_packages,
		        b.scope, b.binding_key,
		        CASE WHEN e.kind = 'login' AND json_valid(e.config_json)
		             THEN json_type(e.config_json, '$.refreshToken') = 'object'
		             ELSE 0 END AS rotating_login
		 FROM secret_entries e JOIN secret_buckets b ON e.bucket_id = b.id
		 WHERE b.user_id = ? AND e.id = ?
		   AND b.deleted_at IS NULL AND e.deleted_at IS NULL
		   AND (e.expires_at IS NULL OR e.expires_at > ?)
		   AND (b.expires_at IS NULL OR b.expires_at > ?)`,
		)
		.bind(ownerId, id, now, now)
		.first<StoredRow>()
}

async function planCredentialCopy(
	input: CopyInput,
	actor: NonNullable<RequestContext['actor']>,
) {
	const { env, fromOrgId, toOrgId } = input
	const db = env.APP_DB
	const finalize =
		input.mode === 'finalize-dry-run' || input.mode === 'finalize-apply'
	const ids = [...new Set(input.credentialIds)].sort()
	const [from, to, fromPrivate, toPrivate] = await Promise.all([
		loadLiveOrgBindingForOrg(db, actor.userId, fromOrgId),
		loadLiveOrgBindingForOrg(db, actor.userId, toOrgId),
		isAnotherPersonsVault(db, fromOrgId, actor.userId),
		isAnotherPersonsVault(db, toOrgId, actor.userId),
	])
	const findings: Array<Finding> = []
	const reconnect: Array<{
		source_id: string
		name: string
		code: (typeof credentialCopyReconnectCodes)[number]
		message: string
	}> = []
	const rows: Array<StoredRow> = []
	const oauthItems: Array<OAuthCopyItem> = []
	const sourceRequest = from && appVisitRequest(input.request, from)
	const targetRequest = to && appVisitRequest(input.request, to)
	const canReveal =
		!fromPrivate &&
		sourceRequest &&
		(await canRevealCopySource(env, sourceRequest))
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
	} else if (!canReveal) {
		findings.push(
			asFinding(
				'reveal_required',
				'Copy requires a site admin acting as an owner or admin of the source organization, without a delegated profile.',
			),
		)
	}
	const canCreate =
		!toPrivate &&
		targetRequest !== null &&
		(await allowed(() =>
			authorizeOrgWide({ env, request: targetRequest }, 'secret:create'),
		))
	const credentials = canReveal
		? await listOrgCredentialsByIds(db, fromOrgId, ids)
		: new Map()
	const wantsStored =
		!finalize &&
		(!canReveal ||
			ids.some((id) => credentials.get(id)?.kind !== 'integration'))
	if (wantsStored && !canCreate) {
		findings.push(
			asFinding(
				'target_create_denied',
				'The copier needs permission to create credentials in the target organization.',
			),
		)
	}
	const canCreateOAuth =
		!toPrivate &&
		targetRequest !== null &&
		ids.some((id) => credentials.get(id)?.kind === 'integration') &&
		(await allowed(() =>
			authorizeOrgWide({ env, request: targetRequest }, 'integration:create'),
		))
	const targetBucket =
		wantsStored && canCreate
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
	if (sourceRequest && canReveal) {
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
			if (credential.kind === 'integration') {
				const source = await readOAuthCopySource(db, fromOrgId, id)
				const subject = { id, name: credential.name }
				if (!source) {
					findings.push(
						asFinding('not_found', 'No live source credential with this id.', {
							id,
						}),
					)
					continue
				}
				if (source.app_owner_id !== null && source.app_owner_id !== fromOrgId) {
					reconnect.push({
						source_id: id,
						name: source.name,
						code: 'external_oauth',
						message:
							'This connection is pinned to an external OAuth app. Reconnect in the target organization with the app owner’s approval. Copying it requires a delegation decision.',
					})
					if (finalize)
						findings.push(
							asFinding(
								'oauth_transfer_not_pending',
								'External OAuth transfers cannot be finalized.',
								subject,
							),
						)
					continue
				}
				if (!canCreateOAuth) {
					findings.push(
						asFinding(
							'target_create_denied',
							'The copier needs permission to create OAuth integrations in the target organization.',
							subject,
						),
					)
					continue
				}
				const app = await readOAuthCopyApp({
					db,
					owner: fromOrgId,
					userSlug: source.app_slug,
					platformSlug: source.platform_app_slug,
				})
				if (
					!app ||
					app.enabled === 0 ||
					!source.connected_at ||
					!source.access_token_encrypted ||
					source.auth_failed_at
				) {
					const code = source.platform_app_slug ? 'platform_oauth' : 'byo_oauth'
					reconnect.push({
						source_id: id,
						name: source.name,
						code,
						message:
							'The source does not have a usable OAuth grant. Reconnect it before copying.',
					})
					if (finalize)
						findings.push(
							asFinding(
								'oauth_grant_changed',
								'The original OAuth grant is not usable.',
								subject,
							),
						)
					continue
				}
				const pending = await readOAuthCopyTarget(db, source.id)
				if (source.pending_source_id || (!finalize && pending)) {
					findings.push(
						asFinding(
							'oauth_transfer_pending',
							'This OAuth connection already participates in a pending transfer.',
							subject,
						),
					)
					continue
				}
				if (
					finalize &&
					(!pending ||
						pending.user_id !== toOrgId ||
						pending.pending_source_org_id !== fromOrgId)
				) {
					findings.push(
						asFinding(
							'oauth_transfer_not_pending',
							'There is no pending OAuth copy in the target organization for this connection.',
							subject,
						),
					)
					continue
				}
				const targetApp =
					finalize && pending?.app_slug
						? await readOAuthCopyApp({
								db,
								owner: toOrgId,
								userSlug: pending.app_slug,
								platformSlug: null,
							})
						: null
				if (
					finalize &&
					pending &&
					(pending.pending_source_grant_version !==
						source.oauth_grant_version ||
						pending.platform_app_slug !== source.platform_app_slug ||
						pending.app_slug !== source.app_slug ||
						(source.app_slug &&
							(!targetApp ||
								pending.app_owner_id !== toOrgId ||
								!(await matchingOAuthCopyApp({
									env,
									source: app,
									target: targetApp,
									sourceOwner: fromOrgId,
									targetOwner: toOrgId,
								})))))
				) {
					findings.push(
						asFinding(
							'oauth_grant_changed',
							'The original OAuth grant or app identity changed. Review or recreate the copy before finalizing.',
							subject,
						),
					)
				}
				if (finalize && source.token_refresh_lease_id) {
					findings.push(
						asFinding(
							'connection_refresh_in_progress',
							'The original has a refresh lease. Wait for refresh to finish, or refresh in the source if the lease was abandoned, then review a new dry run.',
							subject,
						),
					)
				}
				if (!finalize) {
					const collision = await db
						.prepare(
							`SELECT 1 FROM user_integrations WHERE user_id = ?1 AND name = ?2
						UNION ALL SELECT 1 FROM mcp_server_settings WHERE user_id = ?1 AND name = ?2 AND deleted_at IS NULL
						UNION ALL SELECT 1 FROM user_oauth_apps WHERE user_id = ?1 AND slug = ?3 LIMIT 1`,
						)
						.bind(toOrgId, source.name, source.app_slug)
						.first()
					if (collision) {
						findings.push(
							asFinding(
								'name_collision',
								'The target already has a connection or OAuth app with this name or slug.',
								subject,
							),
						)
						continue
					}
				}
				const packages = parseJsonStringArray(
					(pending ?? source).allowed_packages_json,
				)
				const allowedPackages = finalize
					? packages
					: (
							await listSavedPackagesByIds(db, {
								userId: toOrgId,
								packageIds: packages,
							})
						)
							.map((pkg) => pkg.id)
							.sort()
				const skippedPackages = packages.filter(
					(packageId) => !allowedPackages.includes(packageId),
				)
				if (
					!finalize &&
					source.usage_mode === 'packages' &&
					!allowedPackages.length
				) {
					findings.push({
						...asFinding(
							'allowed_packages_unavailable',
							'None of the allowed packages exist in the target organization. This connection cannot be copied without removing its package lock.',
							subject,
						),
						skipped_allowed_package_ids: skippedPackages,
					})
					continue
				}
				oauthItems.push({
					source,
					app,
					target: pending,
					targetApp,
					allowedPackages,
					skippedPackages,
				})
				continue
			}
			if (finalize) {
				findings.push(
					asFinding(
						'oauth_transfer_not_pending',
						'Only pending OAuth copies can be finalized.',
						credential,
					),
				)
				continue
			}
			if (credential.kind === 'mcp-server') {
				reconnect.push({
					source_id: id,
					name: credential.name,
					code: 'mcp_server',
					message:
						'MCP server connections are not copied. Configure and reconnect the server in the target organization.',
				})
				continue
			}
			const row =
				credential.kind === 'secret'
					? await readCopyableSecret(db, sourceRequest.org.id, id)
					: null
			if (
				credential.kind === 'vault' ||
				(row && readVaultItemConfig(row.config_json))
			) {
				findings.push(
					asFinding(
						'vault_backed',
						'Vault-backed credentials and vault bindings are not copied. Connect the vault and set up the credential in the target organization.',
						credential,
					),
				)
				continue
			}
			if (row?.scope === 'package') {
				findings.push(
					asFinding(
						'package_scoped',
						'Package-scoped keys are not copied. Create the key for its package in the target organization.',
						row,
					),
				)
				continue
			}
			if (
				!row ||
				row.scope !== 'user' ||
				row.binding_key !== '' ||
				isDisconnectedSecretEncryptedValue(row.encrypted_value)
			) {
				findings.push(
					asFinding(
						'not_copyable',
						'Only live, stored org-level credentials with values can be copied.',
						credential,
					),
				)
				continue
			}
			if (row.rotating_login) {
				reconnect.push({
					source_id: id,
					name: row.name,
					code: 'rotating_login',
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
	const targetPackageIds = new Set(
		(
			await listSavedPackagesByIds(db, {
				userId: toOrgId,
				packageIds: rows.flatMap((row) =>
					parseAllowedPackages(row.allowed_packages),
				),
			})
		).map((pkg) => pkg.id),
	)
	const copyableRows: Array<StoredRow> = []
	const creates = rows.flatMap((row) => {
		const packages = parseAllowedPackages(row.allowed_packages)
		const allowedPackages = packages.filter((id) => targetPackageIds.has(id))
		const skippedPackages = packages.filter((id) => !targetPackageIds.has(id))
		if (packages.length && !allowedPackages.length) {
			findings.push({
				...asFinding(
					'allowed_packages_unavailable',
					'None of the allowed packages exist in the target organization. This credential cannot be copied without removing its package lock.',
					row,
				),
				skipped_allowed_package_ids: skippedPackages,
			})
			return []
		}
		copyableRows.push(row)
		return [
			{
				source_id: row.id,
				name: row.name,
				kind: row.kind,
				expires_at: row.expires_at,
				allowed_package_ids: allowedPackages,
				skipped_allowed_package_ids: skippedPackages,
			},
		]
	})
	const dependencyReview =
		from && to && oauthItems.length
			? await reviewOAuthCopyDependents({
					env,
					from: from.org,
					to: to.org,
					connections: oauthItems.map(({ source }) => source),
				})
			: null
	if (finalize) {
		for (const finding of dependencyReview?.blockers ?? []) {
			const code =
				finding.code === 'credential_used_in_source' ||
				finding.code === 'credential_use_unknown'
					? finding.code
					: 'credential_use_unscanned'
			findings.push(asFinding(code, finding.message))
		}
	}
	const summarize = ({ code, message }: OrgTransferFinding) => ({
		code,
		message,
	})
	const plan = {
		from_org_id: fromOrgId,
		to_org_id: toOrgId,
		creates,
		oauth: oauthItems.map(describeOAuthCopy),
		source_dependents: dependencyReview?.dependents ?? [],
		source_usage_findings: [
			...(dependencyReview?.blockers ?? []),
			...(dependencyReview?.warnings ?? []),
		].map(summarize),
		reconnect,
		findings,
		access: credentialCopyAccess,
	}
	const fingerprint = await sha256Hex(
		JSON.stringify([
			input.mode.startsWith('finalize'),
			plan,
			actor.userId,
			ids,
			rows,
			oauthItems,
			dependencyReview?.digests,
			to?.role,
		]),
	)
	return {
		plan,
		fingerprint,
		rows: copyableRows,
		targetBucket,
		from,
		to,
		oauthItems,
		finalize,
		dependencyDigests: dependencyReview?.digests,
	}
}

/**
 * Plans or applies independent copies of selected org-level credentials.
 * See the credential copy section of docs/contributing/package-transfer.md
 * for the review, reconnect, and apply flow.
 */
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
		const {
			plan,
			fingerprint,
			rows,
			targetBucket,
			from,
			to,
			oauthItems,
			finalize,
			dependencyDigests,
		} = await withoutAccessCacheWrites(() => planCredentialCopy(input, actor))
		const created: Array<{ source_id: string; target_id: string }> = []
		const warnings: Array<string> = []
		const result = { ...plan, fingerprint, created, warnings }
		if (!('expectedFingerprint' in input))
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
		if (!rows.length && !oauthItems.length)
			return { ...result, outcome: 'applied' as const }
		const targetOwner = to.org.id
		const targetRole = await findMemberRole(db, {
			orgId: targetOwner,
			userId: actor.userId,
		})
		if (rows.length)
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
		const statements: Array<D1PreparedStatement> =
			targetBucket || !rows.length
				? []
				: [
						db
							.prepare(`INSERT INTO secret_buckets (id, user_id, scope, binding_key)
				VALUES (?, ?, 'user', '')`)
							.bind(bucketId, targetOwner),
					]
		for (const [index, row] of rows.entries()) {
			const id = crypto.randomUUID()
			const allowedPackages = JSON.stringify(
				plan.creates[index]!.allowed_package_ids,
			)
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
						allowedHosts: row.allowed_hosts,
						allowedPackages,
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
						allowed_hosts: row.allowed_hosts,
						allowed_packages: allowedPackages,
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
						placement_json: row.placement_json,
					},
				}),
			)
			if (targetRole && !roleHasFullAccess(targetRole)) {
				const grant = await planGrantUpsert({
					db,
					orgId: targetOwner,
					resourceType: 'credential',
					resourceId: id,
					family: 'secret',
					subject: { type: 'user', id: actor.userId },
					preset: 'manage',
					permissions: null,
					createdByUserId: actor.userId,
					origin: 'created',
				})
				statements.push(...grant.statements)
				audits.push(planOrgAuditOutbox(audit, grant.event))
			}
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
		const clonedApps = new Set<string>()
		for (const item of oauthItems) {
			const { source, app, target } = item
			const id = target?.id ?? crypto.randomUUID()
			try {
				statements.push(
					...(finalize
						? await prepareOAuthFinalize(env, item, now)
						: await prepareOAuthCopy({
								env,
								item,
								owner: targetOwner,
								targetId: id,
								now,
								cloneApp: source.app_slug !== null && !clonedApps.has(app.slug),
								allowedPackages: item.allowedPackages,
							})),
				)
			} catch {
				throw new McpCallerError(
					'The OAuth grant could not be sealed for the target. No changes were committed.',
				)
			}
			if (!finalize) {
				if (source.app_slug) clonedApps.add(app.slug)
				if (targetRole && !roleHasFullAccess(targetRole)) {
					const grant = await planGrantUpsert({
						db,
						orgId: targetOwner,
						resourceType: 'credential',
						resourceId: id,
						family: 'integration',
						subject: { type: 'user', id: actor.userId },
						preset: 'manage',
						permissions: null,
						createdByUserId: actor.userId,
						origin: 'created',
					})
					statements.push(...grant.statements)
					audits.push(planOrgAuditOutbox(audit, grant.event))
				}
			}
			const details = {
				fromOrgId,
				toOrgId,
				sourceCredentialId: source.id,
				targetCredentialId: id,
			}
			for (const [orgId, resourceId, action] of [
				[fromOrgId, source.id, 'credential.copied_out'],
				[toOrgId, id, 'credential.copied_in'],
			] as const) {
				audits.push(
					planOrgAuditOutbox(audit, {
						orgId,
						resourceId,
						action: finalize ? 'credential.transfer_finalized' : action,
						resourceType: 'credential',
						details,
					}),
				)
			}
			if (!finalize) created.push({ source_id: source.id, target_id: id })
		}
		if (rows.length)
			await assertWithinStorageBytesEntitlement({
				db,
				env,
				userId: targetOwner,
				email: null,
				requested,
			})
		if (finalize) {
			const connections = oauthItems.map(({ source }) => source)
			const currentUsage = await reviewOAuthCopyDependents({
				env,
				from: from.org,
				to: to.org,
				connections,
				digestsOnly: true,
			})
			if (
				currentUsage.blockers.length ||
				JSON.stringify(currentUsage.digests) !==
					JSON.stringify(dependencyDigests)
			) {
				plan.findings.push(
					asFinding(
						'plan_drifted',
						'Source usage changed during apply. Review a new dry run.',
					),
				)
				return { ...result, outcome: 'refused' as const }
			}
			statements.unshift(
				guardOAuthSourceMappings(
					db,
					from.org.id,
					connections.map(({ id }) => id),
					currentUsage.mappingSnapshot,
				),
			)
		}
		try {
			await db.batch([
				...statements,
				...audits.map((audit) => orgAuditOutboxInsertStatement(db, audit)),
			])
		} catch (error) {
			if (
				!String(error).includes('UNIQUE constraint failed') &&
				!String(error).includes('malformed JSON')
			) {
				throw new McpCallerError('The copy batch could not be committed.')
			}
			const current = await withoutAccessCacheWrites(() =>
				planCredentialCopy(input, actor),
			)
			current.plan.findings.push(
				asFinding(
					'plan_drifted',
					'The source or target changed during apply. Review a new dry run.',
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
		return { ...result, outcome: 'applied' as const }
	}

	if (!('expectedFingerprint' in input)) return run()
	const [first, second] = [fromOrgId, toOrgId].sort() as [string, string]
	const lease = (orgId: string, write: typeof run) =>
		withAccountWriteLease({
			db,
			env,
			ownerId: ownerIdFromStored(orgId),
			holder: 'admin-org-resource-copy',
			write,
		})
	return lease(first, () => lease(second, run))
}
