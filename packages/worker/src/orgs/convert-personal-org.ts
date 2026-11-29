import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, kv, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Convert a person's personal (signup) org into a general-purpose team org and
 * mint a new free personal org + username. Split migration: packages/plan/
 * webhooks stay on the converted org; person-private surfaces move to the new
 * personal org. See convert-personal-org-policy.ts for product knobs.
 */

import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	decryptSecretValue,
	decryptUserOauthAccessToken,
	decryptUserOauthClientSecret,
	decryptUserOauthRefreshToken,
	encryptSecretValue,
	encryptUserOauthAccessToken,
	encryptUserOauthClientSecret,
	encryptUserOauthRefreshToken,
	userIntegrationCredentialContext,
	userOauthAppCredentialContext,
	userSecretContext,
} from '#mcp/secrets/crypto.ts'
import {
	deleteMemoryVector,
	upsertMemoryVector,
} from '#mcp/memory/memory-vectorize.ts'
import { buildMemoryEmbedTextFromRow } from '#mcp/memory/memory-embed.ts'
import type { McpMemoryRow } from '#mcp/memory/types.ts'
import { ensureDefaultEmailInbox } from '#worker/email/default-inbox.ts'
import { getPlatformEmailDomain } from '#worker/email/platform-address.ts'
import { isUsernameClaimedInIdentity } from '#worker/identity/generated-username.ts'
import {
	getEffectiveUsernameValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import { mcpClientHubTransferStub } from '#worker/mcp-client/hub-transfer.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { listUserOAuthGrants } from '#worker/oauth-grants.ts'
import {
	grantMatchesConsentOrg,
	readOrgIdFromGrantMetadata,
} from '#worker/orgs/oauth-grant.ts'
import {
	MAX_FREE_ORGS_PER_USER,
	countLiveFreeOwnedOrgs,
} from '#worker/orgs/billing.ts'
import {
	convertPersonalOrgEnforceFreeOrgCap,
	convertPersonalOrgKeepEmailOnConvertedOrg,
} from '#worker/orgs/convert-personal-org-policy.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	forgetPersonalOrgIdForPerson,
	loadPersonalOrgIdForPerson,
	mintOwnerId,
} from '#worker/orgs/personal-org-id.ts'
import { personalOrgProvisionStatements } from '#worker/orgs/provision.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export class ConvertPersonalOrgError extends Error {
	readonly code:
		| 'invalid_handle'
		| 'handle_taken'
		| 'not_personal'
		| 'credential_grants'
		| 'free_org_cap'
		| 'failed'

	constructor(
		message: string,
		code:
			| 'invalid_handle'
			| 'handle_taken'
			| 'not_personal'
			| 'credential_grants'
			| 'free_org_cap'
			| 'failed',
	) {
		super(message)
		this.name = 'ConvertPersonalOrgError'
		this.code = code
	}
}

export type ConvertPersonalOrgResult = {
	convertedOrgId: OwnerId
	convertedSlug: string
	newPersonalOrgId: OwnerId
	newUsername: string
	followUpFailures: Array<
		'oauth_grants' | 'email_inbox' | 'memory_index' | 'mcp_servers'
	>
	moved: {
		memories: number
		userSecrets: number
		integrations: number
		mcpServers: number
		apiTokens: number
		oauthGrants: number
		followsRetargeted: number
	}
}

type CryptoEnv = Pick<Env, 'SECRET_STORE_KEY'>

const listLiveCredentialIdsForOwner = Effect.fn(
	'orgs/convert-personal-org.listLiveCredentialIdsForOwner',
)(function* (db: D1Database, ownerId: string) {
	const { results } = yield* d1(
		'orgs/convert-personal-org.listLiveCredentialIdsForOwner.all',
		() =>
			db
				.prepare(
					`SELECT e.id AS id FROM secret_entries e
			 INNER JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE b.user_id = ? AND b.scope = 'user'
			   AND e.deleted_at IS NULL AND b.deleted_at IS NULL
			   AND e.id IS NOT NULL AND TRIM(e.id) != ''
			 UNION
			 SELECT i.id AS id FROM user_integrations i
			 WHERE i.user_id = ? AND i.deleted_at IS NULL
			   AND i.id IS NOT NULL AND TRIM(i.id) != ''
			 UNION
			 SELECT m.id AS id FROM mcp_server_settings m
			 WHERE m.user_id = ? AND m.deleted_at IS NULL
			   AND m.id IS NOT NULL AND TRIM(m.id) != ''`,
				)
				.bind(ownerId, ownerId, ownerId)
				.all<{ id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (results ?? []).map((row) => row.id)
})

const listCredentialOrgGrantNames = Effect.fn(
	'orgs/convert-personal-org.listCredentialOrgGrantNames',
)(function* (db: D1Database, personId: string) {
	const { results } = yield* d1(
		'orgs/convert-personal-org.listCredentialOrgGrantNames.all',
		() =>
			db
				.prepare(
					`SELECT DISTINCT c.name AS name
			 FROM credential_org_grants g
			 LEFT JOIN secret_entries c
			   ON c.id = g.credential_id AND c.deleted_at IS NULL
			 WHERE g.user_id = ?
			 ORDER BY c.name ASC`,
				)
				.bind(personId)
				.all<{ name: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	return (results ?? [])
		.map((row) => row.name?.trim() || '(unnamed credential)')
		.filter(Boolean)
})

const prepareUserSecretEntries = Effect.fn(
	'orgs/convert-personal-org.prepareUserSecretEntries',
)(function* (input: {
	env: CryptoEnv
	db: D1Database
	fromId: OwnerId
	toId: OwnerId
}) {
	const { results } = yield* d1(
		'orgs/convert-personal-org.prepareUserSecretEntries.all',
		() =>
			input.db
				.prepare(
					`SELECT e.rowid AS rowid, e.id AS id, e.name AS name,
			        e.encrypted_value AS encrypted_value
			 FROM secret_entries e
			 INNER JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE b.user_id = ? AND b.scope = 'user'
			   AND e.deleted_at IS NULL AND b.deleted_at IS NULL`,
				)
				.bind(input.fromId)
				.all<{
					rowid: number
					id: string
					name: string
					encrypted_value: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	const statements: Array<D1PreparedStatement> = []
	let moved = 0
	for (const row of results ?? []) {
		if (!row.encrypted_value) continue
		const plaintext = yield* legacy(
			'orgs/convert-personal-org.prepareUserSecretEntries.decryptSecretValue',
			() =>
				decryptSecretValue(
					input.env,
					row.encrypted_value,
					userSecretContext(input.fromId),
				),
		)
		const ciphertext = yield* legacy(
			'orgs/convert-personal-org.prepareUserSecretEntries.encryptSecretValue',
			() =>
				encryptSecretValue(input.env, plaintext, userSecretContext(input.toId)),
		)
		statements.push(
			input.db
				.prepare(
					`UPDATE secret_entries SET encrypted_value = ? WHERE rowid = ? AND deleted_at IS NULL`,
				)
				.bind(ciphertext, row.rowid),
		)
		moved += 1
	}
	statements.push(
		input.db
			.prepare(`UPDATE secret_buckets SET user_id = ?
 WHERE user_id = ? AND scope = 'user' AND deleted_at IS NULL`)
			.bind(input.toId, input.fromId),
	)
	return { statements, moved }
})

/**
 * Move BYO OAuth apps and integrations together. They share a composite FK, so
 * the re-points run in one deferred-FK batch after ciphertext is resealed.
 */
const prepareOauthAppsAndIntegrations = Effect.fn(
	'orgs/convert-personal-org.prepareOauthAppsAndIntegrations',
)(function* (input: {
	env: CryptoEnv
	db: D1Database
	fromId: OwnerId
	toId: OwnerId
}) {
	const apps = yield* d1(
		'orgs/convert-personal-org.prepareOauthAppsAndIntegrations.all',
		() =>
			input.db
				.prepare(
					`SELECT rowid, slug, client_secret_encrypted
			 FROM user_oauth_apps
			 WHERE user_id = ? AND deleted_at IS NULL`,
				)
				.bind(input.fromId)
				.all<{
					rowid: number
					slug: string
					client_secret_encrypted: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	const integrations = yield* d1(
		'orgs/convert-personal-org.prepareOauthAppsAndIntegrations.all',
		() =>
			input.db
				.prepare(
					`SELECT rowid, id, name, access_token_encrypted, refresh_token_encrypted
			 FROM user_integrations
			 WHERE user_id = ? AND deleted_at IS NULL`,
				)
				.bind(input.fromId)
				.all<{
					rowid: number
					id: string
					name: string
					access_token_encrypted: string | null
					refresh_token_encrypted: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))

	const statements: Array<D1PreparedStatement> = []

	for (const row of apps.results ?? []) {
		const updates: Array<string> = []
		const binds: Array<string | number> = []
		if (row.client_secret_encrypted) {
			const plain = yield* legacy(
				'orgs/convert-personal-org.prepareOauthAppsAndIntegrations.decryptUserOauthClientSecret',
				() =>
					decryptUserOauthClientSecret(
						input.env,
						row.client_secret_encrypted!,
						userOauthAppCredentialContext(input.fromId, row.slug),
					),
			)
			updates.push('client_secret_encrypted = ?')
			binds.push(
				yield* legacy(
					'orgs/convert-personal-org.prepareOauthAppsAndIntegrations.encryptUserOauthClientSecret',
					() =>
						encryptUserOauthClientSecret(
							input.env,
							plain,
							userOauthAppCredentialContext(input.toId, row.slug),
						),
				),
			)
		}
		// Keep logo_key on the existing R2 object. Rewriting the owner segment
		// without copying the blob would 404; org-transfer copies first.
		updates.push('user_id = ?')
		binds.push(input.toId, row.rowid)
		statements.push(
			input.db
				.prepare(
					`UPDATE user_oauth_apps SET ${updates.join(', ')}
					 WHERE rowid = ? AND deleted_at IS NULL`,
				)
				.bind(...binds),
		)
	}

	for (const row of integrations.results ?? []) {
		const updates: Array<string> = []
		const binds: Array<string | number> = []
		if (row.access_token_encrypted) {
			const plain = yield* legacy(
				'orgs/convert-personal-org.prepareOauthAppsAndIntegrations.decryptUserOauthAccessToken',
				() =>
					decryptUserOauthAccessToken(
						input.env,
						row.access_token_encrypted!,
						userIntegrationCredentialContext(input.fromId, row.name),
					),
			)
			updates.push('access_token_encrypted = ?')
			binds.push(
				yield* legacy(
					'orgs/convert-personal-org.prepareOauthAppsAndIntegrations.encryptUserOauthAccessToken',
					() =>
						encryptUserOauthAccessToken(
							input.env,
							plain,
							userIntegrationCredentialContext(input.toId, row.name),
						),
				),
			)
		}
		if (row.refresh_token_encrypted) {
			const plain = yield* legacy(
				'orgs/convert-personal-org.prepareOauthAppsAndIntegrations.decryptUserOauthRefreshToken',
				() =>
					decryptUserOauthRefreshToken(
						input.env,
						row.refresh_token_encrypted!,
						userIntegrationCredentialContext(input.fromId, row.name),
					),
			)
			updates.push('refresh_token_encrypted = ?')
			binds.push(
				yield* legacy(
					'orgs/convert-personal-org.prepareOauthAppsAndIntegrations.encryptUserOauthRefreshToken',
					() =>
						encryptUserOauthRefreshToken(
							input.env,
							plain,
							userIntegrationCredentialContext(input.toId, row.name),
						),
				),
			)
		}
		// Own-app rows keep pointing at the same (moved) app.
		updates.push(
			'app_owner_id = CASE WHEN app_owner_id = user_id THEN ? ELSE app_owner_id END',
		)
		binds.push(input.toId)
		updates.push('user_id = ?')
		binds.push(input.toId, row.rowid)
		statements.push(
			input.db
				.prepare(
					`UPDATE user_integrations SET ${updates.join(', ')}
					 WHERE rowid = ? AND deleted_at IS NULL`,
				)
				.bind(...binds),
		)
	}

	return { statements, moved: (integrations.results ?? []).length }
})

type ConvertMcpServerRow = { id: string; name: string }

/**
 * Stage MCP hub copies onto the new personal org id before any irreversible
 * identity writes. Mirrors org-transfer: export + import only (no source
 * remove / target connect). On failure, discard already-staged imports.
 */
const stageMcpServerTransfers = Effect.fn(
	'orgs/convert-personal-org.stageMcpServerTransfers',
)(function* (input: {
	env: Env
	db: D1Database
	fromId: OwnerId
	toId: OwnerId
}): Effect.fn.Return<Array<ConvertMcpServerRow>, unknown> {
	const { results } = yield* d1(
		'orgs/convert-personal-org.stageMcpServerTransfers.all',
		() =>
			input.db
				.prepare(
					`SELECT id, name FROM mcp_server_settings
			 WHERE user_id = ? AND deleted_at IS NULL`,
				)
				.bind(input.fromId)
				.all<ConvertMcpServerRow>(),
	).pipe(Effect.mapError(outboundCause))
	const rows = results ?? []
	if (rows.length === 0) return []
	if (!input.env.MCP_CLIENT_HUB) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError(
				'Unable to move MCP server connections during conversion.',
				'failed',
			),
		)
	}
	const sourceHub = mcpClientHubTransferStub({
		env: input.env,
		userId: input.fromId,
	})
	const targetHub = mcpClientHubTransferStub({
		env: input.env,
		userId: input.toId,
	})
	const staged: Array<ConvertMcpServerRow> = []
	yield* Effect.gen(function* () {
		for (const row of rows) {
			const transfer = yield* legacy(
				'orgs/convert-personal-org.stageMcpServerTransfers.exportServerForTransfer',
				() =>
					sourceHub.exportServerForTransfer({
						serverId: row.id,
					}),
			)
			if (!transfer) {
				return yield* Effect.fail(
					new ConvertPersonalOrgError(
						`Unable to move MCP server "${row.name}" during conversion.`,
						'failed',
					),
				)
			}
			const imported = yield* legacy(
				'orgs/convert-personal-org.stageMcpServerTransfers.importServerForTransfer',
				() => targetHub.importServerForTransfer(transfer),
			)
			if (!imported.ok) {
				return yield* Effect.fail(
					new ConvertPersonalOrgError(
						`Unable to import MCP server "${row.name}" during conversion.`,
						'failed',
					),
				)
			}
			staged.push(row)
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				for (const row of staged) {
					yield* Effect.gen(function* () {
						yield* legacy(
							'orgs/convert-personal-org.stageMcpServerTransfers.discardTransferredServer',
							() => targetHub.discardTransferredServer({ serverId: row.id }),
						)
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.sync(function () {
								void cause

								// Keep discarding remaining staged servers; preserve the
								// original convert/import error for the caller.
							}),
						),
					)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	return rows
})

const discardStagedMcpServerTransfers = Effect.fn(
	'orgs/convert-personal-org.discardStagedMcpServerTransfers',
)(function* (input: {
	env: Env
	toId: OwnerId
	servers: Array<ConvertMcpServerRow>
}) {
	if (input.servers.length === 0 || !input.env.MCP_CLIENT_HUB) return undefined
	const targetHub = mcpClientHubTransferStub({
		env: input.env,
		userId: input.toId,
	})
	for (const row of input.servers) {
		yield* Effect.gen(function* () {
			yield* legacy(
				'orgs/convert-personal-org.discardStagedMcpServerTransfers.discardTransferredServer',
				() => targetHub.discardTransferredServer({ serverId: row.id }),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(function () {
					void cause

					// Best-effort cleanup; never replace the original convert error.
				}),
			),
		)
	}
})

function mcpServerOwnershipStatements(input: {
	db: D1Database
	fromId: OwnerId
	toId: OwnerId
}) {
	return [
		input.db
			.prepare(
				`UPDATE mcp_server_settings SET user_id = ?
				 WHERE user_id = ? AND deleted_at IS NULL`,
			)
			.bind(input.toId, input.fromId),
		input.db
			.prepare(
				`UPDATE mcp_user_server_instructions SET user_id = ?
				 WHERE user_id = ? AND deleted_at IS NULL`,
			)
			.bind(input.toId, input.fromId),
	]
}

/**
 * After D1 ownership rewrite: close the source hub connection, then dial the
 * staged target. Identity is already committed, so a failure is never rolled
 * back; it returns false so the caller reports `mcp_servers` as follow-up work.
 * Staged hub state plus rewritten `mcp_server_settings` is the recovery path.
 */
const finalizeMcpServerTransfers = Effect.fn(
	'orgs/convert-personal-org.finalizeMcpServerTransfers',
)(function* (input: {
	env: Env
	fromId: OwnerId
	toId: OwnerId
	servers: Array<ConvertMcpServerRow>
}) {
	if (input.servers.length === 0 || !input.env.MCP_CLIENT_HUB) return true
	const sourceHub = mcpClientHubTransferStub({
		env: input.env,
		userId: input.fromId,
	})
	const targetHub = mcpClientHubTransferStub({
		env: input.env,
		userId: input.toId,
	})
	let finalized = true
	for (const row of input.servers) {
		yield* Effect.gen(function* () {
			yield* legacy(
				'orgs/convert-personal-org.finalizeMcpServerTransfers.removeServerForTransfer',
				() => sourceHub.removeServerForTransfer({ serverId: row.id }),
			)
			yield* legacy(
				'orgs/convert-personal-org.finalizeMcpServerTransfers.connectTransferredServer',
				() => targetHub.connectTransferredServer({ serverId: row.id }),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(function () {
					const error = Cause.squash(cause)

					finalized = false
					console.warn('convert-personal-org: MCP server finalize failed', {
						serverId: row.id,
						error: error instanceof Error ? error.message : String(error),
					})
				}),
			),
		)
	}
	return finalized
})

const retargetOauthGrantMetadata = Effect.fn(
	'orgs/convert-personal-org.retargetOauthGrantMetadata',
)(function* (input: {
	env: Env
	personId: string
	fromOrgId: OwnerId
	toOrgId: OwnerId
}) {
	if (!input.env.OAUTH_KV) return 0
	const helpers = yield* legacy(
		'orgs/convert-personal-org.retargetOauthGrantMetadata.resolveOAuthHelpers',
		() => resolveOAuthHelpers(input.env),
	)
	if (!helpers || !('listUserGrants' in helpers)) return 0
	const grants = yield* legacy(
		'orgs/convert-personal-org.retargetOauthGrantMetadata.listUserOAuthGrants',
		() => listUserOAuthGrants(helpers, input.personId),
	)
	let updated = 0
	for (const grant of grants) {
		if (
			!grantMatchesConsentOrg({
				metadata: grant.metadata,
				userId: input.personId,
				orgId: input.fromOrgId,
			})
		) {
			continue
		}
		const stamped = readOrgIdFromGrantMetadata(grant.metadata)
		// Pre-stamp grants fall back to person id; after convert that would
		// resolve to the converted equal-id org. Stamp the new personal org.
		if (stamped && stamped !== input.fromOrgId) continue
		const key = `grant:${input.personId}:${grant.id}`
		const stored = yield* kv(
			'orgs/convert-personal-org.retargetOauthGrantMetadata.get',
			() => input.env.OAUTH_KV.get(key, { type: 'json' }),
		).pipe(Effect.mapError(outboundCause))
		if (!stored || typeof stored !== 'object') continue
		const record = stored as { metadata?: Record<string, unknown> }
		const metadata =
			record.metadata && typeof record.metadata === 'object'
				? { ...record.metadata, orgId: input.toOrgId }
				: { orgId: input.toOrgId }
		yield* kv('orgs/convert-personal-org.retargetOauthGrantMetadata.put', () =>
			input.env.OAUTH_KV.put(key, JSON.stringify({ ...record, metadata })),
		).pipe(Effect.mapError(outboundCause))
		updated += 1
	}
	return updated
})

const reindexMovedMemories = Effect.fn(
	'orgs/convert-personal-org.reindexMovedMemories',
)(function* (input: { env: Env; db: D1Database; toId: OwnerId }) {
	const { results } = yield* d1(
		'orgs/convert-personal-org.reindexMovedMemories.all',
		() =>
			input.db
				.prepare(
					`SELECT * FROM mcp_memories
			 WHERE user_id = ? AND deleted_at IS NULL`,
				)
				.bind(input.toId)
				.all<McpMemoryRow & { user_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	let failed = false
	for (const row of results ?? []) {
		yield* Effect.gen(function* () {
			yield* legacy(
				'orgs/convert-personal-org.reindexMovedMemories.deleteMemoryVector',
				() => deleteMemoryVector(input.env, row.id),
			)
			yield* legacy(
				'orgs/convert-personal-org.reindexMovedMemories.upsertMemoryVector',
				() =>
					upsertMemoryVector(input.env, {
						memoryId: row.id,
						userId: input.toId,
						category: row.category,
						status: row.status,
						embedText: buildMemoryEmbedTextFromRow(row),
					}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(function () {
					void cause

					// D1 already moved. Report incomplete indexing without retrying conversion.
					failed = true
				}),
			),
		)
	}
	return !failed
})

/**
 * Convert the caller's personal org into a team org keeping `@oldHandle`, and
 * mint `@newHandle` as the new personal org + username.
 */
export const convertPersonalOrg = Effect.fn(
	'orgs/convert-personal-org.convertPersonalOrg',
)(function* (input: {
	env: Env
	personId: PersonId
	newHandle: string
	now?: Date
}): Effect.fn.Return<ConvertPersonalOrgResult, unknown> {
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	const db = input.env.APP_DB
	const newUsername = normalizeUsername(input.newHandle)
	if (!newUsername) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError(
				'Enter a valid handle for your new personal account.',
				'invalid_handle',
			),
		)
	}
	const usernameError = yield* legacy(
		'orgs/convert-personal-org.convertPersonalOrg.getEffectiveUsernameValidationError',
		() => getEffectiveUsernameValidationError(newUsername, input.env),
	)
	if (usernameError) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError(usernameError, 'invalid_handle'),
		)
	}

	const person = yield* d1(
		'orgs/convert-personal-org.convertPersonalOrg.first',
		() =>
			db
				.prepare(
					`SELECT stable_user_id, username, personal_org_id, display_name, avatar_key
			 FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.personId)
				.first<{
					stable_user_id: string
					username: string
					personal_org_id: string | null
					display_name: string | null
					avatar_key: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!person) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError('Account not found.', 'failed'),
		)
	}
	const convertedOrgId = yield* loadPersonalOrgIdForPerson(db, input.personId)
	if (!(yield* isPersonalOrg(db, convertedOrgId))) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError(
				'Only a personal organization can be converted.',
				'not_personal',
			),
		)
	}
	const convertedOrg = yield* d1(
		'orgs/convert-personal-org.convertPersonalOrg.first',
		() =>
			db
				.prepare(
					`SELECT id, slug, plan, display_name, avatar_key
			 FROM orgs WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(convertedOrgId)
				.first<{
					id: string
					slug: string
					plan: string
					display_name: string | null
					avatar_key: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!convertedOrg) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError('Personal organization not found.', 'failed'),
		)
	}
	if (newUsername === convertedOrg.slug || newUsername === person.username) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError(
				'Choose a new handle different from your current one.',
				'invalid_handle',
			),
		)
	}
	if (
		yield* legacy(
			'orgs/convert-personal-org.convertPersonalOrg.isUsernameClaimedInIdentity',
			() => isUsernameClaimedInIdentity(db, newUsername),
		)
	) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError(
				`@${newUsername} is already taken.`,
				'handle_taken',
			),
		)
	}

	const grantNames = yield* listCredentialOrgGrantNames(db, input.personId)
	if (grantNames.length > 0) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError(
				`Revoke personal credentials granted into other organizations before converting: ${grantNames.join(', ')}.`,
				'credential_grants',
			),
		)
	}

	if (convertPersonalOrgEnforceFreeOrgCap) {
		const freeCount = yield* countLiveFreeOwnedOrgs(db, input.personId)
		// Minting a free personal org increases free ownership by one while the
		// converted org still counts when it is free.
		if (freeCount >= MAX_FREE_ORGS_PER_USER) {
			return yield* Effect.fail(
				new ConvertPersonalOrgError(
					`Converting would give you more than ${String(MAX_FREE_ORGS_PER_USER)} free organizations. Make one paid or delete one before converting.`,
					'free_org_cap',
				),
			)
		}
	}

	// Fail closed before irreversible identity writes.
	let emailDomain: string | null = null
	if (convertPersonalOrgKeepEmailOnConvertedOrg) {
		emailDomain = getPlatformEmailDomain(input.env)
		if (!emailDomain) {
			return yield* Effect.fail(
				new ConvertPersonalOrgError(
					'Outbound email is unavailable because no platform email domain is configured.',
					'failed',
				),
			)
		}
	}
	const mcpServerCount = yield* d1(
		'orgs/convert-personal-org.convertPersonalOrg.first',
		() =>
			db
				.prepare(
					`SELECT COUNT(*) AS count FROM mcp_server_settings
			 WHERE user_id = ? AND deleted_at IS NULL`,
				)
				.bind(convertedOrgId)
				.first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if ((mcpServerCount?.count ?? 0) > 0 && !input.env.MCP_CLIENT_HUB) {
		return yield* Effect.fail(
			new ConvertPersonalOrgError(
				'Unable to move MCP server connections during conversion.',
				'failed',
			),
		)
	}

	const newPersonalOrgId = mintOwnerId()
	const displayName = person.display_name ?? convertedOrg.display_name
	const avatarKey = person.avatar_key ?? convertedOrg.avatar_key

	// Prepare every ciphertext before provisioning or changing any D1 ownership.
	const userSecrets = yield* prepareUserSecretEntries({
		env: input.env,
		db,
		fromId: convertedOrgId,
		toId: newPersonalOrgId,
	})
	const integrations = yield* prepareOauthAppsAndIntegrations({
		env: input.env,
		db,
		fromId: convertedOrgId,
		toId: newPersonalOrgId,
	})
	const movedCredentialIds = yield* listLiveCredentialIdsForOwner(
		db,
		convertedOrgId,
	)
	const stagedMcpServers = yield* stageMcpServerTransfers({
		env: input.env,
		db,
		fromId: convertedOrgId,
		toId: newPersonalOrgId,
	})
	let committed = false
	return yield* Effect.gen(function* () {
		const statements = [
			db.prepare('PRAGMA defer_foreign_keys = ON'),
			...(yield* personalOrgProvisionStatements(db, {
				stableUserId: input.personId,
				orgId: newPersonalOrgId,
				username: newUsername,
				createdAt: now,
				displayName,
				avatarKey,
				plan: 'free',
			})),
			db
				.prepare(
					`UPDATE handles SET user_id = NULL WHERE handle = ? AND org_id = ?`,
				)
				.bind(convertedOrg.slug, convertedOrgId),
			db
				.prepare(
					`UPDATE users SET username = ?, personal_org_id = ?, updated_at = ? WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(newUsername, newPersonalOrgId, now, input.personId),
			db
				.prepare(
					`UPDATE mcp_memories SET user_id = ? WHERE user_id = ? AND deleted_at IS NULL`,
				)
				.bind(newPersonalOrgId, convertedOrgId),
			db
				.prepare(
					`UPDATE mcp_memory_conversation_suppressions SET user_id = ? WHERE user_id = ?`,
				)
				.bind(newPersonalOrgId, convertedOrgId),
			...userSecrets.statements,
			...integrations.statements,
			...mcpServerOwnershipStatements({
				db,
				fromId: convertedOrgId,
				toId: newPersonalOrgId,
			}),
			db
				.prepare(
					`UPDATE grants SET deleted_at = ?, updated_at = ? WHERE org_id = ? AND resource_type = 'credential' AND deleted_at IS NULL AND resource_id IN (SELECT value FROM json_each(?))`,
				)
				.bind(now, now, convertedOrgId, JSON.stringify(movedCredentialIds)),
			db
				.prepare(
					`UPDATE api_tokens SET org_id = ?, updated_at = ? WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(newPersonalOrgId, now, convertedOrgId, input.personId),
			db
				.prepare(
					`UPDATE cli_credential_bootstrap_codes SET org_id = ? WHERE org_id = ? AND user_id = ?`,
				)
				.bind(newPersonalOrgId, convertedOrgId, input.personId),
			db
				.prepare(
					`UPDATE follows SET target_owner_id = ?, updated_at = ? WHERE target_owner_id = ? AND target_owner_id != ?`,
				)
				.bind(convertedOrgId, now, input.personId, convertedOrgId),
			yield* bumpAccessEpochStatement(db, convertedOrgId),
			yield* bumpAccessEpochStatement(db, newPersonalOrgId),
		]
		// The variable-length reseal plan precedes these fixed trailing writes.
		const tokenResultIndex = statements.length - 5
		const followsResultIndex = statements.length - 3
		const results = yield* d1(
			'orgs/convert-personal-org.convertPersonalOrg.batch',
			() => db.batch(statements),
		).pipe(Effect.mapError(outboundCause))
		committed = true
		forgetPersonalOrgIdForPerson(db, input.personId)
		const mcpServersFinalized = yield* finalizeMcpServerTransfers({
			env: input.env,
			fromId: convertedOrgId,
			toId: newPersonalOrgId,
			servers: stagedMcpServers,
		})
		const followUpFailures: ConvertPersonalOrgResult['followUpFailures'] =
			mcpServersFinalized ? [] : ['mcp_servers']
		let oauthGrants = 0
		yield* Effect.gen(function* () {
			oauthGrants = yield* retargetOauthGrantMetadata({
				env: input.env,
				personId: input.personId,
				fromOrgId: convertedOrgId,
				toOrgId: newPersonalOrgId,
			})
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(function () {
					void cause

					followUpFailures.push('oauth_grants')
				}),
			),
		)

		if (convertPersonalOrgKeepEmailOnConvertedOrg && emailDomain) {
			yield* Effect.gen(function* () {
				const inbox = yield* legacy(
					'orgs/convert-personal-org.convertPersonalOrg.ensureDefaultEmailInbox',
					() =>
						ensureDefaultEmailInbox({
							db,
							userId: newPersonalOrgId,
							actorPersonId: input.personId,
							username: newUsername,
							domain: emailDomain,
						}),
				)
				if (!inbox) followUpFailures.push('email_inbox')
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(function () {
						void cause

						followUpFailures.push('email_inbox')
					}),
				),
			)
		}

		yield* Effect.gen(function* () {
			const indexed = yield* reindexMovedMemories({
				env: input.env,
				db,
				toId: newPersonalOrgId,
			})
			if (!indexed) followUpFailures.push('memory_index')
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(function () {
					void cause

					followUpFailures.push('memory_index')
				}),
			),
		)

		return {
			convertedOrgId,
			convertedSlug: convertedOrg.slug,
			newPersonalOrgId,
			newUsername,
			followUpFailures,
			moved: {
				memories: results[6]!.meta.changes ?? 0,
				userSecrets: userSecrets.moved,
				integrations: integrations.moved,
				mcpServers: stagedMcpServers.length,
				apiTokens: results[tokenResultIndex]!.meta.changes ?? 0,
				oauthGrants,
				followsRetargeted: results[followsResultIndex]!.meta.changes ?? 0,
			},
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (!committed) {
					yield* discardStagedMcpServerTransfers({
						env: input.env,
						toId: newPersonalOrgId,
						servers: stagedMcpServers,
					})
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
