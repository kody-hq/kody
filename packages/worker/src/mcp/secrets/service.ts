import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	earliestSecretExpiresAt,
	isSecretExpired,
	nextSecretExpiresAt,
	secretTtlMs,
} from '@kody-internal/shared/secret-expires-at.ts'
import { bumpUsableCredentialsGeneration } from '#worker/credentials/credential-read-generation.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	type CredentialFillPlacement,
	defaultNewCredentialFillPlacement,
	readCredentialFillPlacement,
} from '#worker/credentials/fill-placement.ts'
import {
	ownerFillPlacementOptInStatement,
	type FillPlacementOptIn,
	type FillPlacementOptInSource,
} from '#worker/credentials/fill-placement-opt-ins.ts'
import { assertOptInCredentialValue } from '#worker/credentials/opt-in-credential-value.ts'
import {
	normalizeAllowedPackages,
	parseAllowedPackages,
	stringifyAllowedPackages,
} from './allowed-packages.ts'
import {
	normalizeAllowedHosts,
	parseAllowedHosts,
	stringifyAllowedHosts,
} from './allowed-hosts.ts'
import {
	decryptSecretValue,
	encryptSecretValue,
	userSecretContext,
} from './crypto.ts'
import { rotateWebhookHmacSecretsForSecretValueChange } from '#worker/webhooks/hmac-rotation.ts'
import { assertSecretNameAllowed, isReservedSecretName } from './name-guards.ts'
import {
	getSecretBindingKey,
	resolveSecretListScopeOrder,
	resolveSecretScopeOrder,
} from './secret-bindings.ts'
import type { StorageContext } from '#mcp/storage.ts'
import {
	clearSecretValueEntry,
	deleteSecretEntry,
	getSecretBucket,
	getSecretEntry,
	getSecretEntryById,
	getStoredCredentialEntry,
	listPackageScopeSecretMetadata,
	listSecretBucketsByScope,
	listSecretMetadataForBucket,
	listUserScopeSecretMetadata,
	prepareUpsertCredentialSecretEntryStatement,
	renameSecretEntry,
	updateApprovedUserSecretEntriesForPackageAtomically,
	upsertSecretBucket,
	upsertSecretEntry,
	upsertSecretEntriesAtomically,
} from './repo.ts'
import {
	assertWithinEntitlement,
	assertWithinStorageBytesEntitlement,
	estimateEntitlementStorageEntryByteDelta,
} from '#worker/entitlements/service.ts'
import type { UserMeterEnv } from '#worker/entitlements/user-meter-client.ts'
import type {
	ListedSecret,
	SecretMetadata,
	SecretScope,
	StoredCredentialKind,
} from './types.ts'
import {
	type OrgAuditOutboxEvent,
	type OrgAuditWriter,
	runAppDbBatchWithOrgAudit,
	logOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import {
	isUntouchedDefaultPlacement,
	resolvePackageSecretPlacement,
} from '#worker/credentials/resolve-package-secret-placement.ts'
import type { CredentialPlacementOrigin } from '#worker/credentials/placement-origin.ts'
import {
	containsSealedToken,
	sealedTokenValueRefusal,
} from '#worker/credentials/sealed-token.ts'
import { isDisconnectedSecretEncryptedValue } from '#mcp/secrets/disconnected.ts'
import { readVaultItemConfig } from '#mcp/secrets/vault-item-config.ts'
import { prepareUpdateSecretEntryPlacementStatement } from '#mcp/secrets/update-secret-placement.ts'
import {
	credentialAuditActions,
	listDelta,
	recordCredentialAudit,
	sameStringSet,
	type CredentialAuditChange,
	type CredentialDetailField,
} from '#worker/credentials/credential-audit.ts'
import { auditDatabaseFromEnv } from '#worker/audit-log.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { stampFirstSecret } from '#worker/identity/activation-stamps.ts'

type SecretOwnerContext = {
	userId: OwnerId
	storageContext?: StorageContext | null
}

type SecretWriteEnv = Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'> & UserMeterEnv

/**
 * Org audit writer for a credential write. Only user-scope secrets are org
 * credentials, so other scopes never audit. Null records nothing (tests,
 * migrations).
 */
type SecretAuditInput = {
	audit: OrgAuditWriter | null
}

type SaveSecretInput = SecretOwnerContext &
	SecretAuditInput & {
		env: SecretWriteEnv
		scope: SecretScope
		name: string
		value: string
		description?: string | null
		expiresAt?: string | null
		sessionExpiresAt?: string | null
		userEmail?: string | null
		waitUntil?: (promise: Promise<unknown>) => void
		credential?: SaveSecretCredential
		createOnly?: boolean
		/**
		 * Placement written only when inserting a new `(bucket, name)` row.
		 * Omitted → headers-only default. Explicit `null` preserves anywhere when
		 * a scope/package move copies an existing credential into a new bucket.
		 */
		placementOnInsert?: CredentialFillPlacement | null
		/** How the insert placement was chosen; stored on the row for repair/UI. */
		placementOriginOnInsert?: CredentialPlacementOrigin | null
		/**
		 * Query, path, and body opt-in saved with a new row. Website handlers
		 * set it (the owner's form, or the source of a move); code never does,
		 * except a Key saved from a sealed token, which keeps its placement.
		 */
		fillPlacementOptInOnInsert?: FillPlacementOptIn
		/** Who chose `fillPlacementOptInOnInsert`; defaults to the owner. */
		fillPlacementOptInSource?: FillPlacementOptInSource
		/**
		 * When set with a package-scope value write, may re-apply the package's
		 * declared placement onto an untouched headers-only default.
		 */
		baseUrl?: string
	}

/**
 * Opt-in credential fields (ADR 0068) committed in the same batch as the
 * value and its audit event, so a failed call never leaves a new value under
 * old settings.
 */
export type SaveSecretCredential = {
	kind: StoredCredentialKind
	/** Null keeps the entry's current hosts (a Key's approved hosts). */
	allowedHosts: Array<string> | null
	configJson: string | null
	provider: string | null
	injectJson: string
	/** Null means anywhere (placeholders may fill any request part). */
	placementJson: string | null
	audit: {
		writer: OrgAuditWriter
		event: (credentialId: string) => OrgAuditOutboxEvent
	}
}

type ListSecretsInput = SecretOwnerContext & {
	env: Pick<Env, 'APP_DB'>
	scope?: SecretScope | null
}

type ResolveSecretInput = SecretOwnerContext & {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	name: string
	/** Set by a host-owned credential selector, never an untrusted package reference. */
	credentialId?: string
	scope?: SecretScope | null
	includeExpired?: boolean
}

type UpdateSecretInput = SecretOwnerContext &
	SecretAuditInput & {
		env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
		name: string
		scope: SecretScope
		value?: string | null
		description?: string | null
		expiresAt?: string | null
	}

type DeleteSecretInput = SecretOwnerContext &
	SecretAuditInput & {
		env: Pick<Env, 'APP_DB'>
		name: string
		scope: SecretScope
	}

export type ResolvedSecret = {
	found: boolean
	/** Stable credential id of the entry that resolved; null when not found. */
	credentialId: string | null
	value: string | null
	scope: SecretScope | null
	allowedHosts: Array<string>
	allowedPackages: Array<string>
	/** Null means anywhere (placeholders may fill any request part). */
	placement: CredentialFillPlacement | null
	/**
	 * How fill placement was chosen; null/omitted on legacy rows or when not found.
	 * Remove when: every secret credential row has a stored placement (null placements backfilled).
	 */
	placementOrigin?: CredentialPlacementOrigin | null
}

/**
 * A new value for an opt-in credential (ADR 0068) must still fit its kind and
 * stored hosts, whichever path writes it, so it is never saved in a state
 * resolution refuses. Keys are unaffected.
 */
function assertValueFitsStoredKind(
	entry: { kind: StoredCredentialKind; allowed_hosts: string } | null,
	value: string,
) {
	if (!entry || entry.kind === 'secret') return
	assertOptInCredentialValue({
		kind: entry.kind,
		value,
		hosts: parseAllowedHosts(entry.allowed_hosts),
	})
}

function changedSecretDetailFields(
	existing: { description: string; expires_at: string | null } | null,
	next: { description: string; expiresAt: string | null },
): Array<CredentialDetailField> {
	if (!existing) return []
	const fields: Array<CredentialDetailField> = []
	if (existing.description !== next.description) fields.push('description')
	if ((existing.expires_at ?? null) !== (next.expiresAt ?? null)) {
		fields.push('expires_at')
	}
	return fields
}

/**
 * Whether `nextValue` differs from the stored ciphertext. A value that cannot
 * be decrypted (or a disconnected row) counts as replaced.
 */
const secretValueChanged = Effect.fn('secrets-service.secretValueChanged')(
	function* (input: {
		env: Pick<Env, 'SECRET_STORE_KEY'>
		userId: OwnerId
		encryptedValue: string
		nextValue: string
	}) {
		if (isDisconnectedSecretEncryptedValue(input.encryptedValue)) return true
		return yield* decryptSecretValue(
			input.env,
			input.encryptedValue,
			userSecretContext(input.userId),
		).pipe(
			Effect.map((previous) => previous !== input.nextValue),
			Effect.catch(() => Effect.succeed(true)),
		)
	},
)

/**
 * The audit change for a user-scope value write: created, value replaced, or
 * a plain detail edit. Null when nothing an audit row records changed.
 */
function userSecretWriteAuditChange(input: {
	orgId: string
	credentialId: string
	name: string
	created: boolean
	valueChanged: boolean
	detailFields: Array<CredentialDetailField>
}): CredentialAuditChange | null {
	const credential = {
		id: input.credentialId,
		kind: 'secret' as const,
		name: input.name,
	}
	if (input.created) {
		return {
			orgId: input.orgId,
			credential,
			action: credentialAuditActions.created,
			details: { fields: [] },
		}
	}
	if (input.valueChanged) {
		return {
			orgId: input.orgId,
			credential,
			action: credentialAuditActions.valueReplaced,
			details: { fields: ['value', ...input.detailFields] },
		}
	}
	if (input.detailFields.length > 0) {
		return {
			orgId: input.orgId,
			credential,
			action: credentialAuditActions.detailsUpdated,
			details: { fields: input.detailFields },
		}
	}
	return null
}

const readUserSecretEntryId = Effect.fn(
	'secrets-service.readUserSecretEntryId',
)(function* (input: { db: D1Database; bucketId: string; name: string }) {
	const entry = yield* getSecretEntry(input)
	return entry?.id ?? null
})

/** A sealed token saved as text would only work in its run (ADR 0068). */
function assertNotSealedTokenValue(value: string) {
	if (containsSealedToken(value)) {
		throw new McpCallerError(sealedTokenValueRefusal)
	}
}

function secretNotFoundError(input: {
	name: string
	scope: SecretScope
	hint?: string
}) {
	return new McpCallerError(
		`Secret "${input.name}" not found in ${input.scope} scope. ${
			input.hint ?? 'Check the secret name and scope.'
		}`,
	)
}

export const saveSecret = Effect.fn('secrets-service.saveSecret')(function* (
	input: SaveSecretInput,
) {
	const name = input.name.trim()
	if (!name) {
		return yield* Effect.fail(new McpCallerError('Secret name is required.'))
	}
	yield* Effect.try({
		try: () => assertSecretNameAllowed(name),
		catch: (error) => error,
	})
	const value = input.value.trim()
	if (!value) {
		return yield* Effect.fail(new McpCallerError('Secret value is required.'))
	}
	yield* Effect.try({
		try: () => assertNotSealedTokenValue(value),
		catch: (error) => error,
	})
	const description = input.description?.trim() ?? ''
	const credential = input.credential ?? null
	if (credential && input.scope !== 'user') {
		return yield* Effect.fail(
			new McpCallerError('Credential fields apply only to user-scope secrets.'),
		)
	}
	const bucket = yield* getOrCreateSecretBucket({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
		sessionExpiresAt: input.sessionExpiresAt ?? null,
	})
	const existingEntry = yield* getSecretEntry({
		db: input.env.APP_DB,
		bucketId: bucket.id,
		name,
	})
	if (input.createOnly && existingEntry) {
		return yield* Effect.fail(
			new McpCallerError(
				'A credential already uses this name. Choose a new name.',
			),
		)
	}
	if (existingEntry && readVaultItemConfig(existingEntry.config_json)) {
		return yield* Effect.fail(
			new McpCallerError(
				'This Key is backed by a vault item. Create a new Key to use another item.',
			),
		)
	}
	// With credential fields, the caller validated the value for its new kind.
	if (!credential) {
		yield* Effect.try({
			try: () => assertValueFitsStoredKind(existingEntry, value),
			catch: (error) => error,
		})
	}
	if (existingEntry == null) {
		yield* legacy('entitlements.assertWithinEntitlement', () =>
			assertWithinEntitlement({
				db: input.env.APP_DB,
				userId: input.userId,
				email: input.userEmail,
				resource: 'secrets',
			}),
		)
	}
	const encryptedValue = yield* encryptSecretValue(
		input.env,
		value,
		userSecretContext(input.userId),
	)
	const allowedHostsJson = credential?.allowedHosts
		? JSON.stringify(credential.allowedHosts)
		: (existingEntry?.allowed_hosts ?? '[]')
	yield* legacy('entitlements.assertWithinStorageBytesEntitlement', () =>
		assertWithinStorageBytesEntitlement({
			db: input.env.APP_DB,
			env: input.env,
			userId: input.userId,
			email: input.userEmail,
			requested: estimateEntitlementStorageEntryByteDelta({
				next: {
					key: name,
					value: {
						description,
						encryptedValue,
						allowedHosts: allowedHostsJson,
						allowedPackages: existingEntry?.allowed_packages ?? '[]',
					},
				},
				existing: existingEntry
					? {
							key: existingEntry.name,
							value: {
								description: existingEntry.description,
								encryptedValue: existingEntry.encrypted_value,
								allowedHosts: existingEntry.allowed_hosts,
								allowedPackages: existingEntry.allowed_packages,
							},
						}
					: null,
			}),
		}),
	)
	// Audit rows land after HMAC rotation so an audit failure cannot skip it.
	const pendingAudits: Array<{
		writer: OrgAuditWriter | null
		change: CredentialAuditChange
	}> = []
	let previousPlaintext: string | null = null
	if (existingEntry) {
		previousPlaintext = yield* decryptSecretValue(
			input.env,
			existingEntry.encrypted_value,
			userSecretContext(input.userId),
		).pipe(Effect.catch(() => Effect.succeed(null)))
	}
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const entryExpiresAt = yield* Effect.try({
		try: () =>
			nextSecretExpiresAt({
				existing: existingEntry?.expires_at,
				requested: input.expiresAt,
			}),
		catch: (error) => error,
	})
	const auditsOrgCredential = input.scope === 'user' && input.audit != null
	const valueChanged =
		existingEntry == null ||
		isDisconnectedSecretEncryptedValue(existingEntry.encrypted_value) ||
		previousPlaintext === null ||
		previousPlaintext !== value
	const detailFields = changedSecretDetailFields(existingEntry, {
		description,
		expiresAt: entryExpiresAt,
	})
	const row = {
		bucket_id: bucket.id,
		name,
		description,
		encrypted_value: encryptedValue,
		allowed_hosts: allowedHostsJson,
		allowed_packages: existingEntry?.allowed_packages ?? '[]',
		expires_at: entryExpiresAt,
		created_at: existingEntry?.created_at ?? now,
		updated_at: now,
	}
	let placementAfter: CredentialFillPlacement | null
	let placementOriginAfter: CredentialPlacementOrigin | null
	if (credential) {
		const credentialId = existingEntry?.id ?? crypto.randomUUID()
		yield* legacy('orgs.runAppDbBatchWithOrgAudit', () =>
			runAppDbBatchWithOrgAudit({
				appDb: input.env.APP_DB,
				audit: credential.audit.writer,
				statements: [
					prepareUpsertCredentialSecretEntryStatement({
						db: input.env.APP_DB,
						row,
						createOnly: input.createOnly,
						credential: {
							id: credentialId,
							kind: credential.kind,
							config_json: credential.configJson,
							provider: credential.provider,
							inject_json: credential.injectJson,
							placement_json: credential.placementJson,
						},
					}),
					...(optInNeedsRow(input.fillPlacementOptInOnInsert)
						? [
								ownerFillPlacementOptInStatement({
									db: input.env.APP_DB,
									credentialId,
									optIn: input.fillPlacementOptInOnInsert,
									...(input.fillPlacementOptInSource
										? { source: input.fillPlacementOptInSource }
										: {}),
								}),
							]
						: []),
				],
				event: credential.audit.event(credentialId),
			}),
		)
		// The opt-in batch audits the credential fields it changed; what
		// happened to the value itself is its own row.
		const valueChange = userSecretWriteAuditChange({
			orgId: input.userId,
			credentialId,
			name,
			created: existingEntry == null,
			valueChanged,
			detailFields,
		})
		if (valueChange) {
			pendingAudits.push({
				writer: credential.audit.writer,
				change: valueChange,
			})
		}
		placementAfter = readCredentialFillPlacement(credential.placementJson)
		placementOriginAfter = 'explicit'
	} else {
		let placementOnInsert = input.placementOnInsert
		let placementOriginOnInsert = input.placementOriginOnInsert
		if (
			existingEntry == null &&
			input.scope === 'package' &&
			!('placementOnInsert' in input) &&
			input.baseUrl
		) {
			const baseUrl = input.baseUrl
			const resolved = yield* legacy(
				'credentials.resolvePackageSecretPlacement',
				() =>
					resolvePackageSecretPlacement({
						env: input.env as Env,
						userId: input.userId,
						baseUrl,
						packageId: bucket.binding_key,
						secretName: name,
					}),
			)
			placementOnInsert = resolved.placement
			placementOriginOnInsert = resolved.origin
			if (resolved.declarationStatus === 'unread') {
				yield* auditPlacementDeclarationUnread({
					env: input.env,
					userId: input.userId,
					packageId: bucket.binding_key,
					secretName: name,
					reason: resolved.unreadReason ?? 'unread',
				})
			}
		}
		const repairedPlacement =
			existingEntry != null &&
			input.scope === 'package' &&
			input.baseUrl &&
			isUntouchedDefaultPlacement(
				readCredentialFillPlacement(existingEntry.placement_json),
				existingEntry.placement_origin ?? null,
			)
				? yield* resolveManifestPlacementRepair({
						env: input.env,
						userId: input.userId,
						baseUrl: input.baseUrl,
						packageId: bucket.binding_key,
						secretName: name,
					})
				: null
		const repairStatement = repairedPlacement
			? yield* prepareUpdateSecretEntryPlacementStatement({
					db: input.env.APP_DB,
					bucketId: bucket.id,
					name,
					placement: repairedPlacement.placement,
					origin: 'manifest',
					updatedAt: now,
				})
			: null
		yield* upsertSecretEntry({
			db: input.env.APP_DB,
			row,
			...('placementOnInsert' in input || placementOnInsert !== undefined
				? {
						placementOnInsert: placementOnInsert ?? null,
						placementOriginOnInsert: placementOriginOnInsert ?? null,
					}
				: {}),
			...(repairStatement ? { alsoRun: [repairStatement] } : {}),
		})
		// Also for an existing row: a website save of an unchanged code-set
		// placement is still the owner's opt-in.
		const optInOnInsert = input.fillPlacementOptInOnInsert
		if (optInNeedsRow(optInOnInsert)) {
			const insertedId = yield* readUserSecretEntryId({
				db: input.env.APP_DB,
				bucketId: bucket.id,
				name,
			})
			if (insertedId) {
				yield* d1('secrets-service.ownerFillPlacementOptIn', () =>
					ownerFillPlacementOptInStatement({
						db: input.env.APP_DB,
						credentialId: insertedId,
						optIn: optInOnInsert,
					}).run(),
				)
			}
		}
		if (auditsOrgCredential) {
			const credentialId =
				existingEntry?.id ??
				(yield* readUserSecretEntryId({
					db: input.env.APP_DB,
					bucketId: bucket.id,
					name,
				}))
			const change = credentialId
				? userSecretWriteAuditChange({
						orgId: input.userId,
						credentialId,
						name,
						created: existingEntry == null,
						valueChanged,
						detailFields,
					})
				: null
			if (change) pendingAudits.push({ writer: input.audit, change })
		}
		placementAfter =
			existingEntry != null
				? readCredentialFillPlacement(existingEntry.placement_json)
				: (placementOnInsert ?? defaultNewCredentialFillPlacement)
		placementOriginAfter =
			existingEntry != null
				? (existingEntry.placement_origin ?? null)
				: (placementOriginOnInsert ?? null)

		if (existingEntry != null && repairedPlacement) {
			placementAfter = repairedPlacement.placement
			placementOriginAfter = 'manifest'
			yield* auditPlacementDeclarationRepaired({
				env: input.env,
				userId: input.userId,
				packageId: bucket.binding_key,
				secretName: name,
				credentialId: existingEntry.id,
			})
		}
	}
	if (
		previousPlaintext !== null &&
		previousPlaintext !== value &&
		(input.scope === 'user' || input.scope === 'package')
	) {
		const prev = previousPlaintext
		yield* legacy('webhooks.rotateWebhookHmacSecretsForSecretValueChange', () =>
			rotateWebhookHmacSecretsForSecretValueChange({
				env: input.env,
				userId: input.userId,
				secretName: name,
				credentialId: existingEntry?.id,
				previousPlaintext: prev,
				nextPlaintext: value,
				now,
				...(input.scope === 'package' ? { packageId: bucket.binding_key } : {}),
			}),
		)
	}
	for (const pending of pendingAudits) {
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(pending.writer, pending.change),
		)
	}
	if (existingEntry == null && input.scope === 'user') {
		yield* legacy('identity.stampFirstSecret', () =>
			stampFirstSecret(
				input.env.APP_DB,
				{ stableUserId: input.userId, at: now },
				input.env,
			),
		)
	}
	bumpUsableCredentialsGeneration(input.env.APP_DB)
	return toSecretMetadata({
		name,
		scope: input.scope,
		description,
		packageId: input.scope === 'package' ? bucket.binding_key : null,
		allowedHosts: parseAllowedHosts(allowedHostsJson),
		allowedPackages: existingEntry
			? parseAllowedPackages(existingEntry.allowed_packages)
			: [],
		createdAt: existingEntry?.created_at ?? now,
		updatedAt: now,
		expiresAt: earliestSecretExpiresAt(entryExpiresAt, bucket.expires_at),
		placement: placementAfter,
		placementOrigin: placementOriginAfter,
	})
})

const auditPlacementDeclarationUnread = Effect.fn(
	'secrets-service.auditPlacementDeclarationUnread',
)(function* (input: {
	env: Pick<Env, 'APP_DB'> & Partial<Pick<Env, 'AUDIT_DB'>>
	userId: OwnerId
	packageId: string
	secretName: string
	reason: string
}) {
	const auditDb = auditDatabaseFromEnv(input.env)
	if (!auditDb) return
	yield* legacy('orgs.logOrgAuditEvent', () =>
		logOrgAuditEvent({
			db: auditDb,
			orgId: input.userId,
			action: 'credential.placement_declaration_unread',
			result: 'success',
			resourceType: 'secret',
			details: {
				packageId: input.packageId,
				name: input.secretName,
				reason: input.reason,
			},
		}),
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('credential-placement-audit-failed', {
					action: 'credential.placement_declaration_unread',
					error: error instanceof Error ? error.message : String(error),
				})
			}),
		),
	)
})

/**
 * The manifest placement for an existing package secret whose placement is an
 * untouched default, or null when the manifest declares none.
 */
const resolveManifestPlacementRepair = Effect.fn(
	'secrets-service.resolveManifestPlacementRepair',
)(function* (input: {
	env: SecretWriteEnv
	userId: OwnerId
	baseUrl: string
	packageId: string
	secretName: string
}) {
	const resolved = yield* legacy(
		'credentials.resolvePackageSecretPlacement',
		() =>
			resolvePackageSecretPlacement({
				env: input.env as Env,
				userId: input.userId,
				baseUrl: input.baseUrl,
				packageId: input.packageId,
				secretName: input.secretName,
			}),
	)
	return resolved.declarationStatus === 'applied'
		? { placement: resolved.placement }
		: null
})

const auditPlacementDeclarationRepaired = Effect.fn(
	'secrets-service.auditPlacementDeclarationRepaired',
)(function* (input: {
	env: Pick<Env, 'APP_DB'> & Partial<Pick<Env, 'AUDIT_DB'>>
	userId: OwnerId
	packageId: string
	secretName: string
	credentialId: string
}) {
	const auditDb = auditDatabaseFromEnv(input.env)
	if (!auditDb) return
	yield* legacy('orgs.logOrgAuditEvent', () =>
		logOrgAuditEvent({
			db: auditDb,
			orgId: input.userId,
			action: 'credential.placement_declaration_repaired',
			result: 'success',
			resourceType: 'secret',
			resourceId: input.credentialId,
			details: {
				packageId: input.packageId,
				name: input.secretName,
			},
		}),
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('credential-placement-audit-failed', {
					action: 'credential.placement_declaration_repaired',
					error: error instanceof Error ? error.message : String(error),
				})
			}),
		),
	)
})

export const updateUserSecretForPackage = Effect.fn(
	'secrets-service.updateUserSecretForPackage',
)(function* (input: {
	env: SecretWriteEnv
	userId: OwnerId
	userEmail?: string | null
	packageId: string
	name: string
	value: string
	description?: string | null
	waitUntil?: (promise: Promise<unknown>) => void
	audit: OrgAuditWriter | null
}) {
	const [saved] = yield* updateUserSecretsForPackageAtomically({
		env: input.env,
		userId: input.userId,
		userEmail: input.userEmail,
		audit: input.audit,
		packageId: input.packageId,
		secrets: [
			{
				name: input.name,
				value: input.value,
				description: input.description,
			},
		],
		waitUntil: input.waitUntil,
	})
	if (!saved) {
		return yield* Effect.fail(
			new McpCallerError(
				`User secret "${input.name.trim()}" no longer exists or is not approved for package "${input.packageId.trim()}".`,
			),
		)
	}
	return saved
})

/**
 * Persist multiple secrets in one D1 batch. Callers that rotate OAuth refresh
 * tokens must pass the refresh-token entry before the access-token entry.
 * Package contexts must call `assertCanSetSecrets` before any provider request
 * that consumes a rotating refresh token; the package write path also
 * fail-closes in SQL if any secret lacks the grant.
 */
export const setSecretsAtomically = Effect.fn(
	'secrets-service.setSecretsAtomically',
)(function* (input: {
	env: SecretWriteEnv
	userId: OwnerId
	userEmail?: string | null
	secrets: Array<{
		name: string
		value: string
		scope: SecretScope
		description?: string | null
		expiresAt?: string | null
	}>
	storageContext?: StorageContext | null
	waitUntil?: (promise: Promise<unknown>) => void
	/** When set with a full Env, package-scope inserts read manifest placement. */
	baseUrl?: string
	audit: OrgAuditWriter | null
}) {
	if (input.secrets.length === 0) {
		return yield* Effect.fail(new Error('At least one secret is required.'))
	}

	const storageContext = input.storageContext ?? null
	const packageId = storageContext?.packageId?.trim() ?? ''
	const scopes = new Set(input.secrets.map((secret) => secret.scope))
	if (scopes.size !== 1) {
		return yield* Effect.fail(
			new Error('Atomic secret writes must share a single scope.'),
		)
	}
	const scope = input.secrets[0]?.scope
	if (!scope) {
		return yield* Effect.fail(new Error('At least one secret is required.'))
	}

	if (scope === 'user' && packageId) {
		if (input.secrets.some((secret) => secret.expiresAt !== undefined)) {
			return yield* Effect.fail(
				new McpCallerError(
					'Package runtimes cannot change user secret expiry. Set expires_at from the account page or secretSet outside a package.',
				),
			)
		}
		for (const secret of input.secrets) {
			const name = secret.name.trim()
			if (!name) {
				return yield* Effect.fail(
					new McpCallerError('Secret name is required.'),
				)
			}
			// findSecret (not resolveSecret): a disconnected row still exists and
			// reconnect must fill that same credential, not look like a create.
			const existing = yield* findSecret({
				env: input.env,
				userId: input.userId,
				name,
				scope: 'user',
				storageContext,
			})
			if (!existing.found) {
				return yield* Effect.fail(
					new McpCallerError(
						'Package runtimes cannot create user-scoped secrets. Create the secret from the account page and approve the package first.',
					),
				)
			}
		}
		return yield* updateUserSecretsForPackageAtomically({
			env: input.env,
			userId: input.userId,
			userEmail: input.userEmail,
			audit: input.audit,
			packageId,
			secrets: input.secrets.map((secret) => ({
				name: secret.name,
				value: secret.value,
				description: secret.description,
			})),
			waitUntil: input.waitUntil,
		})
	}

	return yield* saveSecretsAtomically({
		env: input.env,
		userId: input.userId,
		userEmail: input.userEmail,
		scope,
		secrets: input.secrets.map((secret) => ({
			name: secret.name,
			value: secret.value,
			description: secret.description,
			expiresAt: secret.expiresAt,
		})),
		storageContext,
		waitUntil: input.waitUntil,
		baseUrl: input.baseUrl,
		audit: input.audit,
	})
})

type SecretEntryLookupRow = NonNullable<
	Effect.Success<ReturnType<typeof getSecretEntry>>
>

export const updateUserSecretsForPackageAtomically = Effect.fn(
	'secrets-service.updateUserSecretsForPackageAtomically',
)(function* (input: {
	env: SecretWriteEnv
	userId: OwnerId
	userEmail?: string | null
	packageId: string
	secrets: Array<{
		name: string
		value: string
		description?: string | null
	}>
	waitUntil?: (promise: Promise<unknown>) => void
	audit: OrgAuditWriter | null
}) {
	const packageId = input.packageId.trim()
	if (!packageId) {
		return yield* Effect.fail(new Error('Package id is required.'))
	}
	if (input.secrets.length === 0) {
		return yield* Effect.fail(new Error('At least one secret is required.'))
	}

	const bucket = yield* getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: 'user',
		storageContext: null,
	})
	if (!bucket) {
		return yield* Effect.fail(
			secretNotFoundError({
				name: input.secrets[0]!.name.trim(),
				scope: 'user',
			}),
		)
	}

	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const prepared: Array<{
		name: string
		description: string
		encryptedValue: string
		existingEntry: SecretEntryLookupRow
		valueChanged: boolean
	}> = []
	let requestedStorageBytes = 0

	for (const secret of input.secrets) {
		const name = secret.name.trim()
		if (!name) {
			return yield* Effect.fail(new McpCallerError('Secret name is required.'))
		}
		yield* Effect.try({
			try: () => assertSecretNameAllowed(name),
			catch: (error) => error,
		})
		const value = secret.value.trim()
		if (!value) {
			return yield* Effect.fail(new McpCallerError('Secret value is required.'))
		}
		yield* Effect.try({
			try: () => assertNotSealedTokenValue(value),
			catch: (error) => error,
		})
		const existingEntry = yield* getSecretEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			name,
		})
		if (!existingEntry) {
			return yield* Effect.fail(secretNotFoundError({ name, scope: 'user' }))
		}
		yield* Effect.try({
			try: () => assertValueFitsStoredKind(existingEntry, value),
			catch: (error) => error,
		})
		const description = secret.description?.trim() ?? existingEntry.description
		const encryptedValue = yield* encryptSecretValue(
			input.env,
			value,
			userSecretContext(input.userId),
		)
		requestedStorageBytes += estimateEntitlementStorageEntryByteDelta({
			next: {
				key: name,
				value: {
					description,
					encryptedValue,
					allowedHosts: existingEntry.allowed_hosts,
					allowedPackages: existingEntry.allowed_packages,
				},
			},
			existing: {
				key: existingEntry.name,
				value: {
					description: existingEntry.description,
					encryptedValue: existingEntry.encrypted_value,
					allowedHosts: existingEntry.allowed_hosts,
					allowedPackages: existingEntry.allowed_packages,
				},
			},
		})
		prepared.push({
			name,
			description,
			encryptedValue,
			existingEntry,
			valueChanged: yield* secretValueChanged({
				env: input.env,
				userId: input.userId,
				encryptedValue: existingEntry.encrypted_value,
				nextValue: value,
			}),
		})
	}

	yield* legacy('entitlements.assertWithinStorageBytesEntitlement', () =>
		assertWithinStorageBytesEntitlement({
			db: input.env.APP_DB,
			env: input.env,
			userId: input.userId,
			email: input.userEmail,
			requested: requestedStorageBytes,
		}),
	)

	yield* updateApprovedUserSecretEntriesForPackageAtomically({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId,
		updates: prepared.map((entry) => ({
			name: entry.name,
			description: entry.description,
			encryptedValue: entry.encryptedValue,
			updatedAt: now,
		})),
	}).pipe(
		Effect.mapError((error) => {
			const message = error instanceof Error ? error.message : String(error)
			if (message.includes('package cannot mutate one or more secrets')) {
				const names = prepared.map((entry) => entry.name).join(', ')
				return new McpCallerError(
					`User secret(s) "${names}" no longer exist or are not approved for package "${packageId}".`,
				)
			}
			return error
		}),
	)

	for (const entry of prepared) {
		const previousPlaintext = yield* decryptSecretValue(
			input.env,
			entry.existingEntry.encrypted_value,
			userSecretContext(input.userId),
		).pipe(Effect.catch(() => Effect.succeed(null)))
		if (previousPlaintext === null) continue
		const nextValue = input.secrets.find(
			(secret) => secret.name.trim() === entry.name,
		)?.value
		if (!nextValue || previousPlaintext === nextValue.trim()) continue
		yield* legacy('webhooks.rotateWebhookHmacSecretsForSecretValueChange', () =>
			rotateWebhookHmacSecretsForSecretValueChange({
				env: input.env,
				userId: input.userId,
				secretName: entry.name,
				credentialId: entry.existingEntry.id,
				previousPlaintext,
				nextPlaintext: nextValue.trim(),
				now,
			}),
		)
	}
	yield* legacy('credentials.recordCredentialAudit', () =>
		recordCredentialAudit(
			input.audit,
			prepared.flatMap((entry) => {
				const change = userSecretWriteAuditChange({
					orgId: input.userId,
					credentialId: entry.existingEntry.id,
					name: entry.name,
					created: false,
					valueChanged: entry.valueChanged,
					detailFields: changedSecretDetailFields(entry.existingEntry, {
						description: entry.description,
						expiresAt: entry.existingEntry.expires_at,
					}),
				})
				return change ? [change] : []
			}),
		),
	)

	bumpUsableCredentialsGeneration(input.env.APP_DB)
	return prepared.map((entry) =>
		toSecretMetadata({
			name: entry.name,
			scope: 'user',
			description: entry.description,
			packageId: null,
			allowedHosts: parseAllowedHosts(entry.existingEntry.allowed_hosts),
			allowedPackages: parseAllowedPackages(
				entry.existingEntry.allowed_packages,
			),
			createdAt: entry.existingEntry.created_at,
			updatedAt: now,
			expiresAt: earliestSecretExpiresAt(
				entry.existingEntry.expires_at,
				bucket.expires_at,
			),
			placement: readCredentialFillPlacement(
				entry.existingEntry.placement_json,
			),
			placementOrigin: entry.existingEntry.placement_origin ?? null,
		}),
	)
})

const saveSecretsAtomically = Effect.fn(
	'secrets-service.saveSecretsAtomically',
)(function* (input: {
	env: SecretWriteEnv
	userId: OwnerId
	userEmail?: string | null
	scope: SecretScope
	secrets: Array<{
		name: string
		value: string
		description?: string | null
		expiresAt?: string | null
	}>
	storageContext?: StorageContext | null
	waitUntil?: (promise: Promise<unknown>) => void
	baseUrl?: string
	audit: OrgAuditWriter | null
}) {
	const bucket = yield* getOrCreateSecretBucket({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
		sessionExpiresAt: null,
	})
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const prepared: Array<{
		name: string
		description: string
		encryptedValue: string
		expiresAt: string | null
		existingEntry: SecretEntryLookupRow | null
		valueChanged: boolean
		placementOnInsert?: CredentialFillPlacement | null
		placementOriginOnInsert?: CredentialPlacementOrigin | null
		placementAfter?: CredentialFillPlacement | null
		placementOriginAfter?: CredentialPlacementOrigin | null
		placementRepaired?: boolean
	}> = []
	let newSecretCount = 0
	let requestedStorageBytes = 0
	const packageIdForPlacement =
		input.scope === 'package'
			? input.storageContext?.packageId?.trim() ||
				input.storageContext?.storageId?.trim() ||
				bucket.binding_key ||
				''
			: ''

	for (const secret of input.secrets) {
		const name = secret.name.trim()
		if (!name) {
			return yield* Effect.fail(new McpCallerError('Secret name is required.'))
		}
		yield* Effect.try({
			try: () => assertSecretNameAllowed(name),
			catch: (error) => error,
		})
		const value = secret.value.trim()
		if (!value) {
			return yield* Effect.fail(new McpCallerError('Secret value is required.'))
		}
		yield* Effect.try({
			try: () => assertNotSealedTokenValue(value),
			catch: (error) => error,
		})
		const description = secret.description?.trim() ?? ''
		const existingEntry = yield* getSecretEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			name,
		})
		yield* Effect.try({
			try: () => assertValueFitsStoredKind(existingEntry, value),
			catch: (error) => error,
		})
		if (existingEntry == null) {
			newSecretCount += 1
		}
		const encryptedValue = yield* encryptSecretValue(
			input.env,
			value,
			userSecretContext(input.userId),
		)
		requestedStorageBytes += estimateEntitlementStorageEntryByteDelta({
			next: {
				key: name,
				value: {
					description,
					encryptedValue,
					allowedHosts: existingEntry?.allowed_hosts ?? '[]',
					allowedPackages: existingEntry?.allowed_packages ?? '[]',
				},
			},
			existing: existingEntry
				? {
						key: existingEntry.name,
						value: {
							description: existingEntry.description,
							encryptedValue: existingEntry.encrypted_value,
							allowedHosts: existingEntry.allowed_hosts,
							allowedPackages: existingEntry.allowed_packages,
						},
					}
				: null,
		})
		let placementOnInsert: CredentialFillPlacement | undefined
		let placementOriginOnInsert: CredentialPlacementOrigin | undefined
		if (existingEntry == null && packageIdForPlacement && input.baseUrl) {
			const baseUrl = input.baseUrl
			const resolved = yield* legacy(
				'credentials.resolvePackageSecretPlacement',
				() =>
					resolvePackageSecretPlacement({
						env: input.env as Env,
						userId: input.userId,
						baseUrl,
						packageId: packageIdForPlacement,
						secretName: name,
					}),
			)
			placementOnInsert = resolved.placement
			placementOriginOnInsert = resolved.origin
			if (resolved.declarationStatus === 'unread') {
				yield* auditPlacementDeclarationUnread({
					env: input.env,
					userId: input.userId,
					packageId: packageIdForPlacement,
					secretName: name,
					reason: resolved.unreadReason ?? 'unread',
				})
			}
		}
		const expiresAt = yield* Effect.try({
			try: () =>
				nextSecretExpiresAt({
					existing: existingEntry?.expires_at,
					requested: secret.expiresAt,
				}),
			catch: (error) => error,
		})
		prepared.push({
			name,
			description,
			encryptedValue,
			expiresAt,
			existingEntry,
			valueChanged: existingEntry
				? yield* secretValueChanged({
						env: input.env,
						userId: input.userId,
						encryptedValue: existingEntry.encrypted_value,
						nextValue: value,
					})
				: true,
			...(placementOnInsert !== undefined
				? {
						placementOnInsert,
						placementOriginOnInsert,
					}
				: {}),
		})
	}

	if (newSecretCount > 0) {
		yield* legacy('entitlements.assertWithinEntitlement', () =>
			assertWithinEntitlement({
				db: input.env.APP_DB,
				userId: input.userId,
				email: input.userEmail,
				resource: 'secrets',
				requested: newSecretCount,
			}),
		)
	}
	yield* legacy('entitlements.assertWithinStorageBytesEntitlement', () =>
		assertWithinStorageBytesEntitlement({
			db: input.env.APP_DB,
			env: input.env,
			userId: input.userId,
			email: input.userEmail,
			requested: requestedStorageBytes,
		}),
	)

	const placementRepairs: Array<D1PreparedStatement> = []
	for (const entry of prepared) {
		const currentPlacement = entry.existingEntry
			? readCredentialFillPlacement(entry.existingEntry.placement_json)
			: (entry.placementOnInsert ?? defaultNewCredentialFillPlacement)
		const currentOrigin = entry.existingEntry
			? (entry.existingEntry.placement_origin ?? null)
			: (entry.placementOriginOnInsert ?? null)
		entry.placementAfter = currentPlacement
		entry.placementOriginAfter = currentOrigin
		if (
			!entry.existingEntry ||
			!packageIdForPlacement ||
			!input.baseUrl ||
			!isUntouchedDefaultPlacement(currentPlacement, currentOrigin)
		) {
			continue
		}
		const repaired = yield* resolveManifestPlacementRepair({
			env: input.env,
			userId: input.userId,
			baseUrl: input.baseUrl,
			packageId: packageIdForPlacement,
			secretName: entry.name,
		})
		if (!repaired) continue
		placementRepairs.push(
			yield* prepareUpdateSecretEntryPlacementStatement({
				db: input.env.APP_DB,
				bucketId: bucket.id,
				name: entry.name,
				placement: repaired.placement,
				origin: 'manifest',
				updatedAt: now,
			}),
		)
		entry.placementAfter = repaired.placement
		entry.placementOriginAfter = 'manifest'
		entry.placementRepaired = true
	}

	yield* upsertSecretEntriesAtomically({
		db: input.env.APP_DB,
		alsoRun: placementRepairs,
		rows: prepared.map((entry) => ({
			bucket_id: bucket.id,
			name: entry.name,
			description: entry.description,
			encrypted_value: entry.encryptedValue,
			allowed_hosts: entry.existingEntry?.allowed_hosts ?? '[]',
			allowed_packages: entry.existingEntry?.allowed_packages ?? '[]',
			expires_at: entry.expiresAt,
			created_at: entry.existingEntry?.created_at ?? now,
			updated_at: now,
			...(entry.placementOnInsert !== undefined
				? {
						placementOnInsert: entry.placementOnInsert,
						placementOriginOnInsert: entry.placementOriginOnInsert ?? null,
					}
				: {}),
		})),
	})
	const auditChanges: Array<CredentialAuditChange> = []
	if (input.scope === 'user' && input.audit) {
		const changes = auditChanges
		for (const entry of prepared) {
			const credentialId =
				entry.existingEntry?.id ??
				(yield* readUserSecretEntryId({
					db: input.env.APP_DB,
					bucketId: bucket.id,
					name: entry.name,
				}))
			if (!credentialId) continue
			const change = userSecretWriteAuditChange({
				orgId: input.userId,
				credentialId,
				name: entry.name,
				created: entry.existingEntry == null,
				valueChanged: entry.valueChanged,
				detailFields: changedSecretDetailFields(entry.existingEntry, {
					description: entry.description,
					expiresAt: entry.expiresAt,
				}),
			})
			if (change) changes.push(change)
		}
	}
	for (const entry of prepared) {
		if (!entry.placementRepaired || !entry.existingEntry) continue
		yield* auditPlacementDeclarationRepaired({
			env: input.env,
			userId: input.userId,
			packageId: packageIdForPlacement,
			secretName: entry.name,
			credentialId: entry.existingEntry.id,
		})
	}
	if (input.scope === 'user' || input.scope === 'package') {
		for (const entry of prepared) {
			if (!entry.existingEntry) continue
			const nextValue = input.secrets.find(
				(secret) => secret.name.trim() === entry.name,
			)?.value
			if (!nextValue) continue
			const previousPlaintext = yield* decryptSecretValue(
				input.env,
				entry.existingEntry.encrypted_value,
				userSecretContext(input.userId),
			).pipe(Effect.catch(() => Effect.succeed(null)))
			if (previousPlaintext === null) continue
			const trimmedNext = nextValue.trim()
			if (previousPlaintext === trimmedNext) continue
			const credentialId = entry.existingEntry.id
			yield* legacy(
				'webhooks.rotateWebhookHmacSecretsForSecretValueChange',
				() =>
					rotateWebhookHmacSecretsForSecretValueChange({
						env: input.env,
						userId: input.userId,
						secretName: entry.name,
						credentialId,
						previousPlaintext,
						nextPlaintext: trimmedNext,
						now,
						...(input.scope === 'package'
							? { packageId: bucket.binding_key }
							: {}),
					}),
			)
		}
	}
	// After HMAC rotation, so an audit failure cannot skip it.
	yield* legacy('credentials.recordCredentialAudit', () =>
		recordCredentialAudit(input.audit, auditChanges),
	)
	if (input.scope === 'user' && newSecretCount > 0) {
		yield* legacy('identity.stampFirstSecret', () =>
			stampFirstSecret(
				input.env.APP_DB,
				{ stableUserId: input.userId, at: now },
				input.env,
			),
		)
	}

	bumpUsableCredentialsGeneration(input.env.APP_DB)
	return prepared.map((entry) =>
		toSecretMetadata({
			name: entry.name,
			scope: input.scope,
			description: entry.description,
			packageId: input.scope === 'package' ? bucket.binding_key : null,
			allowedHosts: entry.existingEntry
				? parseAllowedHosts(entry.existingEntry.allowed_hosts)
				: [],
			allowedPackages: entry.existingEntry
				? parseAllowedPackages(entry.existingEntry.allowed_packages)
				: [],
			createdAt: entry.existingEntry?.created_at ?? now,
			updatedAt: now,
			expiresAt: earliestSecretExpiresAt(entry.expiresAt, bucket.expires_at),
			placement:
				entry.placementAfter ??
				(entry.existingEntry
					? readCredentialFillPlacement(entry.existingEntry.placement_json)
					: (entry.placementOnInsert ?? defaultNewCredentialFillPlacement)),
			placementOrigin:
				entry.placementOriginAfter ??
				(entry.existingEntry
					? (entry.existingEntry.placement_origin ?? null)
					: (entry.placementOriginOnInsert ?? null)),
		}),
	)
})

export const listSecrets = Effect.fn('secrets-service.listSecrets')(function* (
	input: ListSecretsInput,
) {
	const buckets = yield* getAccessibleBuckets({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope ?? null,
		storageContext: input.storageContext ?? null,
	})
	const results = yield* Effect.forEach(
		buckets,
		(bucket) =>
			listSecretMetadataForBucket({
				db: input.env.APP_DB,
				bucket,
			}),
		{ concurrency: 'unbounded' },
	)
	const listed: Array<ListedSecret> = results
		.flat()
		.filter((row) => !isReservedSecretName(row.name))
		.map((row) => ({
			credentialId: row.id,
			...toSecretMetadata({
				name: row.name,
				scope: row.scope,
				description: row.description,
				packageId: row.scope === 'package' ? row.binding_key : null,
				allowedHosts: parseAllowedHosts(row.allowed_hosts),
				allowedPackages: parseAllowedPackages(row.allowed_packages),
				createdAt: row.created_at,
				updatedAt: row.updated_at,
				expiresAt: row.expires_at,
				placement: readCredentialFillPlacement(row.placement_json),
				placementOrigin: row.placement_origin ?? null,
				disconnected: row.disconnected,
			}),
		}))
	return listed
})

export type FoundSecret = Omit<ResolvedSecret, 'value'>

const findSecretEntry = Effect.fn('secrets-service.findSecretEntry')(function* (
	input: ResolveSecretInput,
) {
	const { credentialId } = input
	if (!credentialId) {
		yield* Effect.try({
			try: () => assertSecretNameAllowed(input.name),
			catch: (error) => error,
		})
	}
	const scopes = input.scope
		? [input.scope]
		: resolveSecretScopeOrder(input.storageContext ?? null)
	const scopeResults = yield* Effect.forEach(
		scopes,
		(scope) =>
			Effect.gen(function* () {
				const bucket = yield* getExistingBucketForScope({
					db: input.env.APP_DB,
					userId: input.userId,
					scope,
					storageContext: input.storageContext ?? null,
				})
				if (!bucket) return null
				const lookup = { db: input.env.APP_DB, bucketId: bucket.id }
				const entry = credentialId
					? yield* getSecretEntryById({ ...lookup, credentialId })
					: yield* getSecretEntry({ ...lookup, name: input.name })
				if (!entry) return null
				if (credentialId && isReservedSecretName(entry.name)) return null
				if (!input.includeExpired && isSecretExpired(entry.expires_at)) {
					return null
				}
				return { scope, entry }
			}).pipe(
				Effect.map((value) => ({ status: 'fulfilled' as const, value })),
				Effect.catch((reason) =>
					Effect.succeed({ status: 'rejected' as const, reason }),
				),
			),
		{ concurrency: 'unbounded' },
	)
	// Preserve sequential precedence semantics: a lower-precedence failure must
	// not mask a higher-precedence hit, and a failure at the winning scope still
	// surfaces as an error.
	for (const result of scopeResults) {
		if (result.status === 'rejected') {
			return yield* Effect.fail(result.reason)
		}
		if (result.value) return result.value
	}
	return null
})

/**
 * Whether a secret exists, and its scope and allowlists, without decrypting
 * the value. Existence and policy checks use this; only `resolveCredential`
 * and account management read values.
 */
export const findSecret = Effect.fn('secrets-service.findSecret')(function* (
	input: ResolveSecretInput,
) {
	const found = yield* findSecretEntry(input)
	if (!found) {
		return {
			found: false,
			credentialId: null,
			scope: null,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
			placementOrigin: null,
		} satisfies FoundSecret
	}
	return {
		found: true,
		credentialId: found.entry.id,
		scope: found.scope,
		allowedHosts: parseAllowedHosts(found.entry.allowed_hosts),
		allowedPackages: parseAllowedPackages(found.entry.allowed_packages),
		placement: readCredentialFillPlacement(found.entry.placement_json),
		placementOrigin: found.entry.placement_origin ?? null,
	} satisfies FoundSecret
})

/**
 * One lookup for `resolveCredential`: the metadata it authorizes on, and a
 * `readValue` that decrypts only when the door calls it after authorizing.
 * Only a `secret` is found: a later kind places its own value through its
 * resolver, so a placeholder never fills it.
 */
export const findSecretForUse = Effect.fn('secrets-service.findSecretForUse')(
	function* (input: ResolveSecretInput) {
		const found = yield* findSecretEntry(input)
		if (
			!found ||
			found.entry.kind !== 'secret' ||
			readVaultItemConfig(found.entry.config_json) ||
			isDisconnectedSecretEncryptedValue(found.entry.encrypted_value)
		) {
			const missing: ResolvedSecret = {
				found: false,
				credentialId: null,
				value: null,
				scope: null,
				allowedHosts: [],
				allowedPackages: [],
				placement: null,
				placementOrigin: null,
			}
			const { value: _value, ...metadata } = missing
			return {
				found: metadata,
				readValue: (): Effect.Effect<ResolvedSecret, unknown> =>
					Effect.succeed(missing),
			}
		}
		const metadata: FoundSecret = {
			found: true,
			credentialId: found.entry.id,
			scope: found.scope,
			allowedHosts: parseAllowedHosts(found.entry.allowed_hosts),
			allowedPackages: parseAllowedPackages(found.entry.allowed_packages),
			placement: readCredentialFillPlacement(found.entry.placement_json),
			placementOrigin: found.entry.placement_origin ?? null,
		}
		return {
			found: metadata,
			storedName: found.entry.name,
			injectJson: found.entry.inject_json,
			readValue: (): Effect.Effect<ResolvedSecret, unknown> =>
				decryptSecretValue(
					input.env,
					found.entry.encrypted_value,
					userSecretContext(input.userId),
				).pipe(Effect.map((value) => ({ ...metadata, value }))),
		}
	},
)

/** The stored columns a credential revision digests; ciphertext, never a value. */
export type StoredCredentialRevisionFields = {
	encryptedValue: string
	configJson: string | null
	allowedHostsJson: string
	injectJson: string
}

/** A change to the value, exchange, hosts, or inject changes the revision. */
export const storedCredentialRevision = Effect.fn(
	'secrets-service.storedCredentialRevision',
)(function* (fields: StoredCredentialRevisionFields) {
	return yield* legacy('shared.sha256Hex', () =>
		sha256Hex(
			JSON.stringify([
				fields.encryptedValue,
				fields.configJson,
				fields.allowedHostsJson,
				fields.injectJson,
			]),
		),
	)
})

export type StoredCredential = {
	credentialId: string
	packageId: string | null
	/** The org that owns the row (the personal org for a personal credential). */
	ownerId: OwnerId
	name: string
	kind: StoredCredentialKind
	allowedHosts: Array<string>
	/** Raw `inject_json`: how the credential's value or session is placed. */
	injectJson: string
	/** Raw `config_json`: a login credential's exchange, else null. */
	configJson: string | null
	/** Null means anywhere (placeholders / credential() may fill any part). */
	placement: CredentialFillPlacement | null
	/**
	 * Digest of the stored ciphertext, `config_json`, `allowed_hosts`, and
	 * `inject_json`. Every value write re-encrypts with a fresh IV, so any
	 * change to the value, exchange, hosts, or inject changes it.
	 */
	revision: string
	revisionFields: StoredCredentialRevisionFields
}

/**
 * A stored credential by id for a later-kind resolver: its metadata, and a
 * `readValue` that decrypts only when the door calls it after authorizing.
 * Null when `ownerId` has no live, unexpired user-scope or package-bound
 * entry with that id.
 */
export const findStoredCredentialForUse = Effect.fn(
	'secrets-service.findStoredCredentialForUse',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	ownerId: OwnerId
	credentialId: string
}) {
	const row = yield* getStoredCredentialEntry({
		db: input.env.APP_DB,
		ownerId: input.ownerId,
		credentialId: input.credentialId,
	})
	if (!row || isDisconnectedSecretEncryptedValue(row.encrypted_value)) {
		return null
	}
	const revisionFields: StoredCredentialRevisionFields = {
		encryptedValue: row.encrypted_value,
		configJson: row.config_json,
		allowedHostsJson: row.allowed_hosts,
		injectJson: row.inject_json,
	}
	const found: StoredCredential = {
		credentialId: row.id,
		packageId: row.package_id,
		ownerId: input.ownerId,
		name: row.name,
		kind: row.kind,
		allowedHosts: parseAllowedHosts(row.allowed_hosts),
		injectJson: row.inject_json,
		configJson: row.config_json,
		placement: readCredentialFillPlacement(row.placement_json),
		revision: yield* storedCredentialRevision(revisionFields),
		revisionFields,
	}
	return {
		found,
		readValue: (): Effect.Effect<string, unknown> => {
			if (readVaultItemConfig(row.config_json)) {
				return Effect.fail(
					new McpCallerError(
						'A vault-backed Key is available only to scoped fetch.',
					),
				)
			}
			return decryptSecretValue(
				input.env,
				row.encrypted_value,
				userSecretContext(input.ownerId),
			)
		},
	}
})

export const resolveSecret = Effect.fn('secrets-service.resolveSecret')(
	function* (input: ResolveSecretInput) {
		const found = yield* findSecretEntry(input)
		if (
			!found ||
			readVaultItemConfig(found.entry.config_json) ||
			isDisconnectedSecretEncryptedValue(found.entry.encrypted_value)
		) {
			return {
				found: false,
				credentialId: found?.entry.id ?? null,
				value: null,
				scope: found?.scope ?? null,
				allowedHosts: found ? parseAllowedHosts(found.entry.allowed_hosts) : [],
				allowedPackages: found
					? parseAllowedPackages(found.entry.allowed_packages)
					: [],
				placement: found
					? readCredentialFillPlacement(found.entry.placement_json)
					: null,
				placementOrigin: found ? (found.entry.placement_origin ?? null) : null,
			} satisfies ResolvedSecret
		}
		return {
			found: true,
			credentialId: found.entry.id,
			value: yield* decryptSecretValue(
				input.env,
				found.entry.encrypted_value,
				userSecretContext(input.userId),
			),
			scope: found.scope,
			allowedHosts: parseAllowedHosts(found.entry.allowed_hosts),
			allowedPackages: parseAllowedPackages(found.entry.allowed_packages),
			placement: readCredentialFillPlacement(found.entry.placement_json),
			placementOrigin: found.entry.placement_origin ?? null,
		} satisfies ResolvedSecret
	},
)

export const deleteSecret = Effect.fn('secrets-service.deleteSecret')(
	function* (input: DeleteSecretInput) {
		yield* Effect.try({
			try: () => assertSecretNameAllowed(input.name),
			catch: (error) => error,
		})
		const bucket = yield* getExistingBucketForScope({
			db: input.env.APP_DB,
			userId: input.userId,
			scope: input.scope,
			storageContext: input.storageContext ?? null,
		})
		if (!bucket) return false
		const existing =
			input.scope === 'user' && input.audit
				? yield* getSecretEntry({
						db: input.env.APP_DB,
						bucketId: bucket.id,
						name: input.name.trim(),
					})
				: null
		const deleted = yield* deleteSecretEntry({
			db: input.env.APP_DB,
			userId: input.userId,
			bucketId: bucket.id,
			name: input.name,
		})
		if (deleted && existing) {
			yield* legacy('credentials.recordCredentialAudit', () =>
				recordCredentialAudit(input.audit, {
					orgId: input.userId,
					credential: { id: existing.id, kind: 'secret', name: existing.name },
					action: credentialAuditActions.deleted,
					details: { fields: [] },
				}),
			)
		}
		if (deleted) bumpUsableCredentialsGeneration(input.env.APP_DB)
		return deleted
	},
)

/**
 * Disconnect: clear the secret value, keep the credential row (id, placement,
 * hosts, grants). Reconnect with secretSet fills the value back into the same
 * row so placement is preserved. Distinct from deleteSecret.
 */
export const disconnectSecret = Effect.fn('secrets-service.disconnectSecret')(
	function* (input: DeleteSecretInput) {
		yield* Effect.try({
			try: () => assertSecretNameAllowed(input.name),
			catch: (error) => error,
		})
		const bucket = yield* getExistingBucketForScope({
			db: input.env.APP_DB,
			userId: input.userId,
			scope: input.scope,
			storageContext: input.storageContext ?? null,
		})
		if (!bucket) return false
		const existing = yield* getSecretEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			name: input.name.trim(),
		})
		if (!existing) return false
		if (isDisconnectedSecretEncryptedValue(existing.encrypted_value)) {
			return true
		}
		const cleared = yield* clearSecretValueEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			name: input.name.trim(),
			updatedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
		})
		if (cleared && input.scope === 'user') {
			yield* legacy('credentials.recordCredentialAudit', () =>
				recordCredentialAudit(input.audit, {
					orgId: input.userId,
					credential: { id: existing.id, kind: 'secret', name: existing.name },
					action: credentialAuditActions.disconnected,
					details: { fields: ['connected'] },
				}),
			)
		}
		if (cleared) bumpUsableCredentialsGeneration(input.env.APP_DB)
		return cleared
	},
)

/**
 * Rename a secret in its current scope/binding without changing its credential
 * id. Matching is case-sensitive (same as resolve/list), so Henry → henry is a
 * real rename. Fails when the source is missing or the destination is taken.
 */
export const renameSecret = Effect.fn('secrets-service.renameSecret')(
	function* (input: {
		env: Pick<Env, 'APP_DB'>
		userId: OwnerId
		scope: SecretScope
		fromName: string
		toName: string
		storageContext?: StorageContext | null
		audit: OrgAuditWriter | null
	}) {
		const fromName = input.fromName.trim()
		const toName = input.toName.trim()
		if (!fromName || !toName) {
			return yield* Effect.fail(new McpCallerError('Secret name is required.'))
		}
		yield* Effect.try({
			try: () => {
				assertSecretNameAllowed(fromName)
				assertSecretNameAllowed(toName)
			},
			catch: (error) => error,
		})
		const bucket = yield* getExistingBucketForScope({
			db: input.env.APP_DB,
			userId: input.userId,
			scope: input.scope,
			storageContext: input.storageContext ?? null,
		})
		const existing = bucket
			? yield* getSecretEntry({
					db: input.env.APP_DB,
					bucketId: bucket.id,
					name: fromName,
				})
			: null
		if (!bucket || !existing) {
			return yield* Effect.fail(
				secretNotFoundError({ name: fromName, scope: input.scope }),
			)
		}
		if (fromName === toName) {
			return toSecretMetadata({
				name: fromName,
				scope: input.scope,
				description: existing.description,
				packageId: input.scope === 'package' ? bucket.binding_key : null,
				allowedHosts: parseAllowedHosts(existing.allowed_hosts),
				allowedPackages: parseAllowedPackages(existing.allowed_packages),
				createdAt: existing.created_at,
				updatedAt: existing.updated_at,
				expiresAt: earliestSecretExpiresAt(
					existing.expires_at,
					bucket.expires_at,
				),
				placement: readCredentialFillPlacement(existing.placement_json),
				placementOrigin: existing.placement_origin ?? null,
			})
		}
		const taken = yield* getSecretEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			name: toName,
		})
		if (taken) {
			return yield* Effect.fail(
				new McpCallerError(
					`A secret named "${toName}" already exists in ${input.scope} scope.`,
				),
			)
		}
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		const renamed = yield* renameSecretEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			fromName,
			toName,
			updatedAt: now,
		})
		if (!renamed) {
			return yield* Effect.fail(
				new Error('Secret rename updated no row after the source was found.'),
			)
		}
		const updated = yield* getSecretEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			name: toName,
		})
		if (!updated || updated.name !== toName) {
			return yield* Effect.fail(
				new Error('Secret rename did not persist the new name.'),
			)
		}
		if (input.scope === 'user') {
			yield* legacy('credentials.recordCredentialAudit', () =>
				recordCredentialAudit(input.audit, {
					orgId: input.userId,
					credential: { id: updated.id, kind: 'secret', name: toName },
					action: credentialAuditActions.renamed,
					details: { previousName: fromName, fields: ['name'] },
				}),
			)
		}
		bumpUsableCredentialsGeneration(input.env.APP_DB)
		return toSecretMetadata({
			name: updated.name,
			scope: input.scope,
			description: updated.description,
			packageId: input.scope === 'package' ? bucket.binding_key : null,
			allowedHosts: parseAllowedHosts(updated.allowed_hosts),
			allowedPackages: parseAllowedPackages(updated.allowed_packages),
			createdAt: updated.created_at,
			updatedAt: updated.updated_at,
			expiresAt: earliestSecretExpiresAt(updated.expires_at, bucket.expires_at),
			placement: readCredentialFillPlacement(updated.placement_json),
			placementOrigin: updated.placement_origin ?? null,
		})
	},
)

/** A secret's metadata without writing it; fails when it does not exist. */
export const readSecretMetadata = Effect.fn(
	'secrets-service.readSecretMetadata',
)(function* (
	input: SecretOwnerContext & {
		env: Pick<Env, 'APP_DB'>
		name: string
		scope: SecretScope
	},
) {
	const name = input.name.trim()
	const bucket = yield* getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	const entry = bucket
		? yield* getSecretEntry({ db: input.env.APP_DB, bucketId: bucket.id, name })
		: null
	if (!bucket || !entry) {
		return yield* Effect.fail(secretNotFoundError({ name, scope: input.scope }))
	}
	return toSecretMetadata({
		name,
		scope: input.scope,
		description: entry.description,
		packageId: input.scope === 'package' ? bucket.binding_key : null,
		allowedHosts: parseAllowedHosts(entry.allowed_hosts),
		allowedPackages: parseAllowedPackages(entry.allowed_packages),
		createdAt: entry.created_at,
		updatedAt: entry.updated_at,
		expiresAt: earliestSecretExpiresAt(entry.expires_at, bucket.expires_at),
		placement: readCredentialFillPlacement(entry.placement_json),
		placementOrigin: entry.placement_origin ?? null,
		disconnected: isDisconnectedSecretEncryptedValue(entry.encrypted_value),
	})
})

export const updateSecret = Effect.fn('secrets-service.updateSecret')(
	function* (input: UpdateSecretInput) {
		const name = input.name.trim()
		if (!name) {
			return yield* Effect.fail(new McpCallerError('Secret name is required.'))
		}
		yield* Effect.try({
			try: () => assertSecretNameAllowed(name),
			catch: (error) => error,
		})
		const hasValueUpdate = input.value != null
		const nextValue = input.value?.trim() ?? null
		if (
			!hasValueUpdate &&
			input.description == null &&
			input.expiresAt === undefined
		) {
			return yield* Effect.fail(
				new McpCallerError(
					'Provide a new secret value, description, or expires_at to update.',
				),
			)
		}
		if (hasValueUpdate && !nextValue) {
			return yield* Effect.fail(
				new McpCallerError('Secret value must not be empty.'),
			)
		}
		const bucket = yield* getExistingBucketForScope({
			db: input.env.APP_DB,
			userId: input.userId,
			scope: input.scope,
			storageContext: input.storageContext ?? null,
		})
		const existingEntry = bucket
			? yield* getSecretEntry({
					db: input.env.APP_DB,
					bucketId: bucket.id,
					name,
				})
			: null
		if (!bucket || !existingEntry) {
			return yield* Effect.fail(
				secretNotFoundError({
					name,
					scope: input.scope,
					hint: 'Updating without a value only changes the description or expires_at of an existing secret; pass a non-empty `value` to create it. Check the scope, or call secretList to see saved secrets.',
				}),
			)
		}
		const nextDescription =
			input.description == null
				? existingEntry.description
				: input.description.trim()
		if (nextValue) {
			yield* Effect.try({
				try: () => assertValueFitsStoredKind(existingEntry, nextValue),
				catch: (error) => error,
			})
		}
		let previousPlaintext: string | null = null
		if (hasValueUpdate) {
			previousPlaintext = yield* decryptSecretValue(
				input.env,
				existingEntry.encrypted_value,
				userSecretContext(input.userId),
			).pipe(Effect.catch(() => Effect.succeed(null)))
		}
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		const entryExpiresAt = yield* Effect.try({
			try: () =>
				nextSecretExpiresAt({
					existing: existingEntry.expires_at,
					requested: input.expiresAt,
				}),
			catch: (error) => error,
		})
		const valueChanged =
			hasValueUpdate &&
			(previousPlaintext === null || previousPlaintext !== nextValue)
		const encryptedValue = hasValueUpdate
			? yield* encryptSecretValue(
					input.env,
					nextValue!,
					userSecretContext(input.userId),
				)
			: existingEntry.encrypted_value
		yield* upsertSecretEntry({
			db: input.env.APP_DB,
			row: {
				bucket_id: bucket.id,
				name,
				description: nextDescription,
				encrypted_value: encryptedValue,
				allowed_hosts: existingEntry.allowed_hosts,
				allowed_packages: existingEntry.allowed_packages,
				expires_at: entryExpiresAt,
				created_at: existingEntry.created_at,
				updated_at: now,
			},
		})
		let updateAudit: CredentialAuditChange | null = null
		if (input.scope === 'user') {
			const change = userSecretWriteAuditChange({
				orgId: input.userId,
				credentialId: existingEntry.id,
				name,
				created: false,
				valueChanged,
				detailFields: changedSecretDetailFields(existingEntry, {
					description: nextDescription,
					expiresAt: entryExpiresAt,
				}),
			})
			if (change) updateAudit = change
		}
		if (
			hasValueUpdate &&
			previousPlaintext !== null &&
			previousPlaintext !== nextValue &&
			(input.scope === 'user' || input.scope === 'package')
		) {
			const prev = previousPlaintext
			yield* legacy(
				'webhooks.rotateWebhookHmacSecretsForSecretValueChange',
				() =>
					rotateWebhookHmacSecretsForSecretValueChange({
						env: input.env,
						userId: input.userId,
						secretName: name,
						credentialId: existingEntry.id,
						previousPlaintext: prev,
						nextPlaintext: nextValue!,
						now,
						...(input.scope === 'package'
							? { packageId: bucket.binding_key }
							: {}),
					}),
			)
		}
		// After HMAC rotation, so an audit failure cannot skip it.
		if (updateAudit) {
			const auditChange = updateAudit
			yield* legacy('credentials.recordCredentialAudit', () =>
				recordCredentialAudit(input.audit, auditChange),
			)
		}
		bumpUsableCredentialsGeneration(input.env.APP_DB)
		return toSecretMetadata({
			name,
			scope: input.scope,
			description: nextDescription,
			packageId: input.scope === 'package' ? bucket.binding_key : null,
			allowedHosts: parseAllowedHosts(existingEntry.allowed_hosts),
			allowedPackages: parseAllowedPackages(existingEntry.allowed_packages),
			createdAt: existingEntry.created_at,
			updatedAt: now,
			expiresAt: earliestSecretExpiresAt(entryExpiresAt, bucket.expires_at),
			placement: readCredentialFillPlacement(existingEntry.placement_json),
			placementOrigin: existingEntry.placement_origin ?? null,
		})
	},
)

export const listUserSecretsForSearch = Effect.fn(
	'secrets-service.listUserSecretsForSearch',
)(function* (input: { env: Pick<Env, 'APP_DB'>; userId: OwnerId }) {
	const rows = yield* listUserScopeSecretMetadata({
		db: input.env.APP_DB,
		userId: input.userId,
	})
	return rows
		.filter((row) => !isReservedSecretName(row.name))
		.map((row) => ({
			credentialId: row.id,
			name: row.name,
			scope: row.scope,
			description: row.description,
			packageId: null,
			updatedAt: row.updated_at,
		}))
})

export const listPackageSecretsByPackageIds = Effect.fn(
	'secrets-service.listPackageSecretsByPackageIds',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageIds: Array<string>
}) {
	const rows = yield* listPackageScopeSecretMetadata({
		db: input.env.APP_DB,
		userId: input.userId,
		packageIds: input.packageIds,
	})
	const grouped = new Map<string, Array<SecretMetadata>>()
	for (const row of rows) {
		if (isReservedSecretName(row.name)) continue
		const packageId = row.binding_key
		const current = grouped.get(packageId) ?? []
		current.push(
			toSecretMetadata({
				name: row.name,
				scope: row.scope,
				description: row.description,
				packageId,
				allowedHosts: parseAllowedHosts(row.allowed_hosts),
				allowedPackages: parseAllowedPackages(row.allowed_packages),
				createdAt: row.created_at,
				updatedAt: row.updated_at,
				expiresAt: row.expires_at,
				placement: readCredentialFillPlacement(row.placement_json),
				placementOrigin: row.placement_origin ?? null,
				disconnected: row.disconnected,
			}),
		)
		grouped.set(packageId, current)
	}
	return grouped
})

const getAccessibleBuckets = Effect.fn('secrets-service.getAccessibleBuckets')(
	function* (input: {
		db: D1Database
		userId: OwnerId
		scope: SecretScope | null
		storageContext: StorageContext | null
	}) {
		const scopes = input.scope
			? [input.scope]
			: resolveSecretListScopeOrder(input.storageContext)
		const buckets = yield* Effect.forEach(
			scopes,
			(scope) =>
				listAccessibleBucketsForScope({
					db: input.db,
					userId: input.userId,
					scope,
					storageContext: input.storageContext,
				}),
			{ concurrency: 'unbounded' },
		)
		return buckets.flat()
	},
)

const listAccessibleBucketsForScope = Effect.fn(
	'secrets-service.listAccessibleBucketsForScope',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	scope: SecretScope
	storageContext: StorageContext | null
}) {
	if (
		input.scope === 'package' &&
		getSecretBindingKey('package', input.storageContext) == null
	) {
		// Listing-only: discover caller-owned package buckets without a
		// package runtime binding. Resolve/use still go through
		// getExistingBucketForScope and require packageId.
		return yield* listSecretBucketsByScope({
			db: input.db,
			userId: input.userId,
			scope: 'package',
		})
	}
	const bucket = yield* getExistingBucketForScope(input)
	return bucket ? [bucket] : []
})

const getExistingBucketForScope = Effect.fn(
	'secrets-service.getExistingBucketForScope',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	scope: SecretScope
	storageContext: StorageContext | null
}) {
	const bindingKey = getSecretBindingKey(input.scope, input.storageContext)
	if (bindingKey == null) return null
	return yield* getSecretBucket({
		db: input.db,
		userId: input.userId,
		scope: input.scope,
		bindingKey,
	})
})

const getOrCreateSecretBucket = Effect.fn(
	'secrets-service.getOrCreateSecretBucket',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	scope: SecretScope
	storageContext: StorageContext | null
	sessionExpiresAt: string | null
}) {
	const bindingKey = getSecretBindingKey(input.scope, input.storageContext)
	if (bindingKey == null) {
		// Caller asked for session/package scope without that binding in the
		// current storage context. Keep it off Sentry via McpCallerError.
		return yield* Effect.fail(
			new McpCallerError(
				`Secret scope "${input.scope}" is unavailable in this context.`,
			),
		)
	}
	const existing = yield* getSecretBucket({
		db: input.db,
		userId: input.userId,
		scope: input.scope,
		bindingKey,
	})
	if (existing) {
		const nextExpiresAt =
			input.scope === 'session'
				? (input.sessionExpiresAt ?? existing.expires_at)
				: null
		if (existing.expires_at !== nextExpiresAt) {
			yield* upsertSecretBucket({
				db: input.db,
				row: {
					...existing,
					expires_at: nextExpiresAt,
				},
			})
			return {
				...existing,
				expires_at: nextExpiresAt,
				updated_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
			}
		}
		return existing
	}
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const created = {
		id: crypto.randomUUID(),
		user_id: input.userId,
		scope: input.scope,
		binding_key: bindingKey,
		expires_at:
			input.scope === 'session' ? (input.sessionExpiresAt ?? null) : null,
		created_at: now,
		updated_at: now,
	}
	yield* upsertSecretBucket({
		db: input.db,
		row: created,
	})
	return created
})

function toSecretMetadata(input: {
	name: string
	scope: SecretScope
	description: string
	packageId: string | null
	allowedHosts: Array<string>
	allowedPackages: Array<string>
	createdAt: string
	updatedAt: string
	expiresAt: string | null
	placement?: CredentialFillPlacement | null
	placementOrigin?: CredentialPlacementOrigin | null
	disconnected?: boolean
}): SecretMetadata {
	return {
		name: input.name,
		scope: input.scope,
		description: input.description,
		packageId: input.packageId,
		allowedHosts: normalizeAllowedHosts(input.allowedHosts),
		allowedPackages: normalizeAllowedPackages(input.allowedPackages),
		createdAt: input.createdAt,
		updatedAt: input.updatedAt,
		expiresAt: input.expiresAt,
		ttlMs: secretTtlMs(input.expiresAt),
		placement: input.placement === undefined ? null : input.placement,
		placementOrigin:
			input.placementOrigin === undefined ? null : input.placementOrigin,
		disconnected: input.disconnected === true,
	}
}

/**
 * Set allowed hosts for one or more secrets in a shared scope. One bucket
 * lookup, one batched entry read, one D1 upsert batch, then per-secret audit
 * rows for hosts that actually changed (bulk host approvals used to await
 * setSecretAllowedHosts once per name).
 */
export const setSecretsAllowedHosts = Effect.fn(
	'secrets-service.setSecretsAllowedHosts',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	scope: SecretScope
	updates: Array<{ name: string; allowedHosts: Array<string> }>
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
}) {
	if (input.updates.length === 0) return [] as Array<SecretMetadata>

	const namedUpdates: Array<{ name: string; allowedHosts: Array<string> }> = []
	for (const update of input.updates) {
		const name = update.name.trim()
		if (!name) {
			return yield* Effect.fail(new McpCallerError('Secret name is required.'))
		}
		yield* Effect.try({
			try: () => assertSecretNameAllowed(name),
			catch: (error) => error,
		})
		namedUpdates.push({ name, allowedHosts: update.allowedHosts })
	}

	const bucket = yield* getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	if (!bucket) {
		return yield* Effect.fail(
			secretNotFoundError({
				name: namedUpdates[0]!.name,
				scope: input.scope,
			}),
		)
	}

	const entries = yield* Effect.forEach(
		namedUpdates,
		(update) =>
			getSecretEntry({
				db: input.env.APP_DB,
				bucketId: bucket.id,
				name: update.name,
			}),
		{ concurrency: 'unbounded' },
	)
	const prepared: Array<{
		name: string
		allowedHosts: Array<string>
		existingEntry: SecretEntryLookupRow
	}> = []
	for (let index = 0; index < namedUpdates.length; index += 1) {
		const update = namedUpdates[index]!
		const existingEntry = entries[index]
		if (!existingEntry) {
			return yield* Effect.fail(
				secretNotFoundError({ name: update.name, scope: input.scope }),
			)
		}
		prepared.push({ ...update, existingEntry })
	}

	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* upsertSecretEntriesAtomically({
		db: input.env.APP_DB,
		rows: prepared.map((entry) => ({
			...entry.existingEntry,
			allowed_hosts: stringifyAllowedHosts(entry.allowedHosts),
			updated_at: now,
		})),
	})

	const auditChanges: Array<CredentialAuditChange> = []
	if (input.scope === 'user') {
		for (const entry of prepared) {
			const hostsBefore = parseAllowedHosts(entry.existingEntry.allowed_hosts)
			const hostsAfter = parseAllowedHosts(
				stringifyAllowedHosts(entry.allowedHosts),
			)
			if (sameStringSet(hostsBefore, hostsAfter)) continue
			auditChanges.push({
				orgId: input.userId,
				credential: {
					id: entry.existingEntry.id,
					kind: 'secret',
					name: entry.name,
				},
				action: credentialAuditActions.hostsUpdated,
				details: {
					hosts: { before: hostsBefore, after: hostsAfter },
					fields: ['hosts'],
				},
			})
		}
	}
	if (auditChanges.length > 0) {
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, auditChanges),
		)
	}

	return prepared.map((entry) =>
		toSecretMetadata({
			name: entry.name,
			scope: input.scope,
			description: entry.existingEntry.description,
			packageId: input.scope === 'package' ? bucket.binding_key : null,
			allowedHosts: entry.allowedHosts,
			allowedPackages: parseAllowedPackages(
				entry.existingEntry.allowed_packages,
			),
			createdAt: entry.existingEntry.created_at,
			updatedAt: now,
			expiresAt: earliestSecretExpiresAt(
				entry.existingEntry.expires_at,
				bucket.expires_at,
			),
			placement: readCredentialFillPlacement(
				entry.existingEntry.placement_json,
			),
			placementOrigin: entry.existingEntry.placement_origin ?? null,
		}),
	)
})

export const setSecretAllowedHosts = Effect.fn(
	'secrets-service.setSecretAllowedHosts',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	scope: SecretScope
	allowedHosts: Array<string>
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
}) {
	const [updated] = yield* setSecretsAllowedHosts({
		env: input.env,
		userId: input.userId,
		scope: input.scope,
		updates: [{ name: input.name, allowedHosts: input.allowedHosts }],
		storageContext: input.storageContext,
		audit: input.audit,
	})
	if (!updated) {
		return yield* Effect.fail(
			new Error('Batch secret update returned no row for its one update.'),
		)
	}
	return updated
})

/**
 * Set allowed packages for one or more user secrets. One bucket lookup, one
 * batched entry read, one D1 upsert batch, then per-secret audit rows for
 * packages that actually changed (bulk package approvals used to await
 * setSecretAllowedPackages once per name).
 */
export const setSecretsAllowedPackages = Effect.fn(
	'secrets-service.setSecretsAllowedPackages',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	scope: SecretScope
	updates: Array<{ name: string; allowedPackages: Array<string> }>
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
}) {
	if (input.updates.length === 0) return [] as Array<SecretMetadata>
	if (input.scope !== 'user') {
		if (input.updates.some((update) => update.allowedPackages.length > 0)) {
			return yield* Effect.fail(
				new McpCallerError(
					'Package approvals are only supported for user secrets.',
				),
			)
		}
	}

	const namedUpdates: Array<{
		name: string
		allowedPackages: Array<string>
	}> = []
	for (const update of input.updates) {
		const name = update.name.trim()
		if (!name) {
			return yield* Effect.fail(new McpCallerError('Secret name is required.'))
		}
		yield* Effect.try({
			try: () => assertSecretNameAllowed(name),
			catch: (error) => error,
		})
		namedUpdates.push({ name, allowedPackages: update.allowedPackages })
	}

	const bucket = yield* getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	if (!bucket) {
		return yield* Effect.fail(
			secretNotFoundError({
				name: namedUpdates[0]!.name,
				scope: input.scope,
			}),
		)
	}

	const entries = yield* Effect.forEach(
		namedUpdates,
		(update) =>
			getSecretEntry({
				db: input.env.APP_DB,
				bucketId: bucket.id,
				name: update.name,
			}),
		{ concurrency: 'unbounded' },
	)
	const prepared: Array<{
		name: string
		allowedPackages: Array<string>
		existingEntry: SecretEntryLookupRow
	}> = []
	for (let index = 0; index < namedUpdates.length; index += 1) {
		const update = namedUpdates[index]!
		const existingEntry = entries[index]
		if (!existingEntry) {
			return yield* Effect.fail(
				secretNotFoundError({ name: update.name, scope: input.scope }),
			)
		}
		prepared.push({ ...update, existingEntry })
	}

	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* upsertSecretEntriesAtomically({
		db: input.env.APP_DB,
		rows: prepared.map((entry) => ({
			...entry.existingEntry,
			allowed_packages: stringifyAllowedPackages(entry.allowedPackages),
			updated_at: now,
		})),
	})

	const auditChanges: Array<CredentialAuditChange> = []
	if (input.scope === 'user') {
		for (const entry of prepared) {
			const packagesBefore = parseAllowedPackages(
				entry.existingEntry.allowed_packages,
			)
			const packagesAfter = parseAllowedPackages(
				stringifyAllowedPackages(entry.allowedPackages),
			)
			if (sameStringSet(packagesBefore, packagesAfter)) continue
			auditChanges.push({
				orgId: input.userId,
				credential: {
					id: entry.existingEntry.id,
					kind: 'secret',
					name: entry.name,
				},
				action: credentialAuditActions.allowedPackagesUpdated,
				details: {
					packages: listDelta(packagesBefore, packagesAfter),
					fields: ['allowed_packages'],
				},
			})
		}
	}
	if (auditChanges.length > 0) {
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, auditChanges),
		)
	}

	return prepared.map((entry) =>
		toSecretMetadata({
			name: entry.name,
			scope: input.scope,
			description: entry.existingEntry.description,
			packageId: input.scope === 'package' ? bucket.binding_key : null,
			allowedHosts: parseAllowedHosts(entry.existingEntry.allowed_hosts),
			allowedPackages: entry.allowedPackages,
			createdAt: entry.existingEntry.created_at,
			updatedAt: now,
			expiresAt: earliestSecretExpiresAt(
				entry.existingEntry.expires_at,
				bucket.expires_at,
			),
			placement: readCredentialFillPlacement(
				entry.existingEntry.placement_json,
			),
			placementOrigin: entry.existingEntry.placement_origin ?? null,
		}),
	)
})

export const setSecretAllowedPackages = Effect.fn(
	'secrets-service.setSecretAllowedPackages',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	scope: SecretScope
	allowedPackages: Array<string>
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
}) {
	const [updated] = yield* setSecretsAllowedPackages({
		env: input.env,
		userId: input.userId,
		scope: input.scope,
		updates: [{ name: input.name, allowedPackages: input.allowedPackages }],
		storageContext: input.storageContext,
		audit: input.audit,
	})
	if (!updated) {
		return yield* Effect.fail(
			new Error('Batch secret update returned no row for its one update.'),
		)
	}
	return updated
})

type UserSecretPackageGrantState = {
	secret: SecretMetadata
	savedPackage: {
		id: string
		kodyId: string
	}
	alreadyGranted: boolean
}

/**
 * Read-only lookup for a user secret + saved package grant. Does not mutate
 * `allowed_packages`. MCP `resourceLock` only inspects this; applying a grant is
 * website-only via `lockSecretToPackage` / `setSecretAllowedPackages`.
 */
export const inspectUserSecretPackageGrant = Effect.fn(
	'secrets-service.inspectUserSecretPackageGrant',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	packageId: string
}) {
	const packageId = input.packageId.trim()
	if (!packageId) {
		return yield* Effect.fail(new McpCallerError('Package id is required.'))
	}
	const savedPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.userId,
				packageId,
			}),
	)
	if (!savedPackage) {
		return yield* Effect.fail(
			new McpCallerError('Saved package not found for this user.'),
		)
	}
	const bucket = yield* getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: 'user',
		storageContext: null,
	})
	const name = input.name.trim()
	const existingEntry = bucket
		? yield* getSecretEntry({ db: input.env.APP_DB, bucketId: bucket.id, name })
		: null
	if (!bucket || !existingEntry) {
		return yield* Effect.fail(secretNotFoundError({ name, scope: 'user' }))
	}
	const currentPackages = parseAllowedPackages(existingEntry.allowed_packages)
	return {
		secret: toSecretMetadata({
			name,
			scope: 'user',
			description: existingEntry.description,
			packageId: null,
			allowedHosts: parseAllowedHosts(existingEntry.allowed_hosts),
			allowedPackages: currentPackages,
			createdAt: existingEntry.created_at,
			updatedAt: existingEntry.updated_at,
			expiresAt: earliestSecretExpiresAt(
				existingEntry.expires_at,
				bucket.expires_at,
			),
			placement: readCredentialFillPlacement(existingEntry.placement_json),
			placementOrigin: existingEntry.placement_origin ?? null,
		}),
		savedPackage: {
			id: savedPackage.id,
			kodyId: savedPackage.kodyId,
		},
		alreadyGranted: currentPackages.includes(packageId),
	} satisfies UserSecretPackageGrantState
})

/**
 * Tighten-only package grant on a user secret. Adds `packageId` to
 * `allowed_packages`. Additional grants accumulate. Removing a grant is
 * website-only. User-scope only — package secrets do not have this grant.
 * Account secret editor and `/account/secrets/approve` apply grants through
 * `setSecretAllowedPackages` (or this helper). MCP `resourceLock` must not.
 */
export const lockSecretToPackage = Effect.fn(
	'secrets-service.lockSecretToPackage',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	packageId: string
	audit: OrgAuditWriter | null
}) {
	const state = yield* inspectUserSecretPackageGrant(input)
	if (state.alreadyGranted) {
		return state.secret
	}
	return yield* setSecretAllowedPackages({
		env: input.env,
		userId: input.userId,
		name: input.name,
		scope: 'user',
		allowedPackages: [...state.secret.allowedPackages, state.savedPackage.id],
		audit: input.audit,
	})
})

function optInNeedsRow(
	optIn: FillPlacementOptIn | undefined,
): optIn is FillPlacementOptIn {
	return Boolean(optIn && (optIn.query || optIn.path || optIn.body))
}
