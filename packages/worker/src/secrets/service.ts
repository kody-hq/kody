import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	addedListItems,
	temporaryListGrantStatements,
	type TemporaryChange,
	temporaryAuditDetails,
} from '#worker/credentials/temporary-grants.ts'
import {
	earliestSecretExpiresAt,
	isSecretExpired,
	nextSecretExpiresAt,
	secretTtlMs,
} from '@kody-internal/shared/secret-expires-at.ts'
import { bumpUsableCredentialsGeneration } from '#worker/credentials/credential-read-generation.ts'
import { readCredentialInject } from '#worker/credentials/credential-fields.ts'
import { UnsupportedCredentialInjectError } from '#worker/credentials/credential-request.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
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
} from '#worker/secrets/allowed-hosts.ts'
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
import type { StorageContext } from '#worker/storage-context.ts'
import {
	clearSecretValueEntry,
	deleteSecretEntry,
	getSecretBucket,
	getSecretEntry,
	getSecretEntryById,
	updateSecretPackageLists,
	getStoredCredentialEntry,
	listPackageScopeSecretMetadata,
	listSecretBucketsByScope,
	listSecretMetadataForBucket,
	listUserScopeSecretMetadata,
	prepareUpsertCredentialSecretEntryStatement,
	renameSecretEntry,
	type StoredCredentialApproval,
	updateApprovedUserSecretEntriesForPackageAtomically,
	updateSecretHostLists,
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
import { isDisconnectedSecretEncryptedValue } from '#worker/secrets/disconnected.ts'
import { readVaultItemConfig } from '#worker/secrets/vault-item-config.ts'
import { prepareUpdateSecretEntryPlacementStatement } from '#worker/secrets/update-secret-placement.ts'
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
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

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
	expectedApproval?: StoredCredentialApproval | null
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
async function secretValueChanged(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	encryptedValue: string
	nextValue: string
}) {
	if (isDisconnectedSecretEncryptedValue(input.encryptedValue)) return true
	try {
		const previous = await decryptSecretValue(
			input.env,
			input.encryptedValue,
			userSecretContext(input.userId),
		)
		return previous !== input.nextValue
	} catch (error) {
		reportHandledError('secret-value-changed-decrypt', error)
		return true
	}
}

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

async function readUserSecretEntryId(input: {
	db: D1Database
	bucketId: string
	name: string
}) {
	const entry = await getSecretEntry(input)
	return entry?.id ?? null
}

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

function credentialApprovalConflict() {
	return new McpCallerError(
		'The credential approval changed concurrently. Retry the save.',
		{
			retryAfterSeconds: 1,
		},
	)
}

export async function saveSecret(
	input: SaveSecretInput,
): Promise<SecretMetadata> {
	const name = input.name.trim()
	if (!name) {
		throw new McpCallerError('Secret name is required.')
	}
	assertSecretNameAllowed(name)
	const value = input.value.trim()
	if (!value) {
		throw new McpCallerError('Secret value is required.')
	}
	assertNotSealedTokenValue(value)
	const description = input.description?.trim() ?? ''
	const credential = input.credential ?? null
	if (credential && input.scope !== 'user') {
		throw new McpCallerError(
			'Credential fields apply only to user-scope secrets.',
		)
	}
	const bucket = await getOrCreateSecretBucket({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
		sessionExpiresAt: input.sessionExpiresAt ?? null,
	})
	const existingEntry = await getSecretEntry({
		db: input.env.APP_DB,
		bucketId: bucket.id,
		name,
	})
	const expectedApproval = credential?.expectedApproval
	const guarded = expectedApproval !== undefined
	if (guarded && existingEntry?.id !== expectedApproval?.id) {
		throw credentialApprovalConflict()
	}
	if (input.createOnly && existingEntry) {
		throw new McpCallerError(
			'A credential already uses this name. Choose a new name.',
		)
	}
	const existingConfig = guarded
		? expectedApproval?.config_json
		: existingEntry?.config_json
	if (readVaultItemConfig(existingConfig ?? null)) {
		throw new McpCallerError(
			'This Key is backed by a vault item. Create a new Key to use another item.',
		)
	}
	// With credential fields, the caller validated the value for its new kind.
	if (!credential) assertValueFitsStoredKind(existingEntry, value)
	if (existingEntry == null) {
		await assertWithinEntitlement({
			db: input.env.APP_DB,
			userId: input.userId,
			email: input.userEmail,
			resource: 'secrets',
		})
	}
	const encryptedValue = await encryptSecretValue(
		input.env,
		value,
		userSecretContext(input.userId),
	)
	const allowedHostsJson = credential?.allowedHosts
		? JSON.stringify(credential.allowedHosts)
		: (existingEntry?.allowed_hosts ?? '[]')
	await assertWithinStorageBytesEntitlement({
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
	})
	// Audit rows land after HMAC rotation so an audit failure cannot skip it.
	const pendingAudits: Array<{
		writer: OrgAuditWriter | null
		change: CredentialAuditChange
	}> = []
	let previousPlaintext: string | null = null
	if (existingEntry) {
		try {
			previousPlaintext = await decryptSecretValue(
				input.env,
				existingEntry.encrypted_value,
				userSecretContext(input.userId),
			)
		} catch (error) {
			reportHandledError('save-secret-previous-decrypt', error)
			previousPlaintext = null
		}
	}
	const now = new Date().toISOString()
	const entryExpiresAt = nextSecretExpiresAt({
		existing: existingEntry?.expires_at,
		requested: input.expiresAt,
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
		const { changed } = await runAppDbBatchWithOrgAudit({
			appDb: input.env.APP_DB,
			audit: credential.audit.writer,
			statements: [
				prepareUpsertCredentialSecretEntryStatement({
					db: input.env.APP_DB,
					row,
					createOnly: input.createOnly,
					preserveAllowedHosts: credential.allowedHosts === null,
					expectedApproval,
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
								onlyIfChanged: guarded,
								...(input.fillPlacementOptInSource
									? { source: input.fillPlacementOptInSource }
									: {}),
							}),
						]
					: []),
			],
			event: credential.audit.event(credentialId),
			onlyIfChanged: guarded,
		})
		if (guarded && !changed) throw credentialApprovalConflict()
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
			const resolved = await resolvePackageSecretPlacement({
				env: input.env as Env,
				userId: input.userId,
				baseUrl: input.baseUrl,
				packageId: bucket.binding_key,
				secretName: name,
			})
			placementOnInsert = resolved.placement
			placementOriginOnInsert = resolved.origin
			if (resolved.declarationStatus === 'unread') {
				await auditPlacementDeclarationUnread({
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
				? await resolveManifestPlacementRepair({
						env: input.env,
						userId: input.userId,
						baseUrl: input.baseUrl,
						packageId: bucket.binding_key,
						secretName: name,
					})
				: null
		await upsertSecretEntry({
			db: input.env.APP_DB,
			row,
			preserveAllowedHosts: true,
			...('placementOnInsert' in input || placementOnInsert !== undefined
				? {
						placementOnInsert: placementOnInsert ?? null,
						placementOriginOnInsert: placementOriginOnInsert ?? null,
					}
				: {}),
			...(repairedPlacement
				? {
						alsoRun: [
							prepareUpdateSecretEntryPlacementStatement({
								db: input.env.APP_DB,
								bucketId: bucket.id,
								name,
								placement: repairedPlacement.placement,
								origin: 'manifest',
								updatedAt: now,
							}),
						],
					}
				: {}),
		})
		// Also for an existing row: a website save of an unchanged code-set
		// placement is still the owner's opt-in.
		const optInOnInsert = input.fillPlacementOptInOnInsert
		if (optInNeedsRow(optInOnInsert)) {
			const insertedId = await readUserSecretEntryId({
				db: input.env.APP_DB,
				bucketId: bucket.id,
				name,
			})
			if (insertedId) {
				await ownerFillPlacementOptInStatement({
					db: input.env.APP_DB,
					credentialId: insertedId,
					optIn: optInOnInsert,
				}).run()
			}
		}
		if (auditsOrgCredential) {
			const credentialId =
				existingEntry?.id ??
				(await readUserSecretEntryId({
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
			await auditPlacementDeclarationRepaired({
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
		await rotateWebhookHmacSecretsForSecretValueChange({
			env: input.env,
			userId: input.userId,
			secretName: name,
			credentialId: existingEntry?.id,
			previousPlaintext,
			nextPlaintext: value,
			now,
			...(input.scope === 'package' ? { packageId: bucket.binding_key } : {}),
		})
	}
	for (const pending of pendingAudits) {
		await recordCredentialAudit(pending.writer, pending.change)
	}
	if (existingEntry == null && input.scope === 'user') {
		await stampFirstSecret(
			input.env.APP_DB,
			{ stableUserId: input.userId, at: now },
			input.env,
		)
	}
	bumpUsableCredentialsGeneration(input.env.APP_DB)
	return toSecretMetadata({
		name,
		kind: credential?.kind ?? existingEntry?.kind ?? 'secret',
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
}

async function auditPlacementDeclarationUnread(input: {
	env: Pick<Env, 'APP_DB'> & Partial<Pick<Env, 'AUDIT_DB'>>
	userId: OwnerId
	packageId: string
	secretName: string
	reason: string
}) {
	const auditDb = auditDatabaseFromEnv(input.env)
	if (!auditDb) return
	try {
		await logOrgAuditEvent({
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
		})
	} catch (error: unknown) {
		console.warn('credential-placement-audit-failed', {
			action: 'credential.placement_declaration_unread',
			error: error instanceof Error ? error.message : String(error),
		})
	}
}

/**
 * The manifest placement for an existing package secret whose placement is an
 * untouched default, or null when the manifest declares none.
 */
async function resolveManifestPlacementRepair(input: {
	env: SecretWriteEnv
	userId: OwnerId
	baseUrl: string
	packageId: string
	secretName: string
}): Promise<{ placement: CredentialFillPlacement | null } | null> {
	const resolved = await resolvePackageSecretPlacement({
		env: input.env as Env,
		userId: input.userId,
		baseUrl: input.baseUrl,
		packageId: input.packageId,
		secretName: input.secretName,
	})
	return resolved.declarationStatus === 'applied'
		? { placement: resolved.placement }
		: null
}

async function auditPlacementDeclarationRepaired(input: {
	env: Pick<Env, 'APP_DB'> & Partial<Pick<Env, 'AUDIT_DB'>>
	userId: OwnerId
	packageId: string
	secretName: string
	credentialId: string
}) {
	const auditDb = auditDatabaseFromEnv(input.env)
	if (!auditDb) return
	try {
		await logOrgAuditEvent({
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
		})
	} catch (error: unknown) {
		console.warn('credential-placement-audit-failed', {
			action: 'credential.placement_declaration_repaired',
			error: error instanceof Error ? error.message : String(error),
		})
	}
}

export async function updateUserSecretForPackage(input: {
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
	const [saved] = await updateUserSecretsForPackageAtomically({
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
		throw new McpCallerError(
			`User secret "${input.name.trim()}" no longer exists or is not approved for package "${input.packageId.trim()}".`,
		)
	}
	return saved
}

/**
 * Persist multiple secrets in one D1 batch. Callers that rotate OAuth refresh
 * tokens must pass the refresh-token entry before the access-token entry.
 * Package contexts must call `assertCanSetSecrets` before any provider request
 * that consumes a rotating refresh token; the package write path also
 * fail-closes in SQL if any secret lacks the grant.
 */
export async function setSecretsAtomically(input: {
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
}): Promise<Array<SecretMetadata>> {
	if (input.secrets.length === 0) {
		throw new Error('At least one secret is required.')
	}

	const storageContext = input.storageContext ?? null
	const packageId = storageContext?.packageId?.trim() ?? ''
	const scopes = new Set(input.secrets.map((secret) => secret.scope))
	if (scopes.size !== 1) {
		throw new Error('Atomic secret writes must share a single scope.')
	}
	const scope = input.secrets[0]?.scope
	if (!scope) {
		throw new Error('At least one secret is required.')
	}

	if (scope === 'user' && packageId) {
		if (input.secrets.some((secret) => secret.expiresAt !== undefined)) {
			throw new McpCallerError(
				'Package runtimes cannot change user secret expiry. Set expires_at from the account page or secretSet outside a package.',
			)
		}
		for (const secret of input.secrets) {
			const name = secret.name.trim()
			if (!name) throw new McpCallerError('Secret name is required.')
			// findSecret (not resolveSecret): a disconnected row still exists and
			// reconnect must fill that same credential, not look like a create.
			const existing = await findSecret({
				env: input.env,
				userId: input.userId,
				name,
				scope: 'user',
				storageContext,
			})
			if (!existing.found) {
				throw new McpCallerError(
					'Package runtimes cannot create user-scoped secrets. Create the secret from the account page and approve the package first.',
				)
			}
		}
		return updateUserSecretsForPackageAtomically({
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

	return saveSecretsAtomically({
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
}

export async function updateUserSecretsForPackageAtomically(input: {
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
}): Promise<Array<SecretMetadata>> {
	const packageId = input.packageId.trim()
	if (!packageId) throw new Error('Package id is required.')
	if (input.secrets.length === 0) {
		throw new Error('At least one secret is required.')
	}

	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: 'user',
		storageContext: null,
	})
	if (!bucket) {
		throw secretNotFoundError({
			name: input.secrets[0]!.name.trim(),
			scope: 'user',
		})
	}

	const now = new Date().toISOString()
	const prepared: Array<{
		name: string
		description: string
		encryptedValue: string
		existingEntry: NonNullable<Awaited<ReturnType<typeof getSecretEntry>>>
		valueChanged: boolean
	}> = []
	let requestedStorageBytes = 0

	for (const secret of input.secrets) {
		const name = secret.name.trim()
		if (!name) throw new McpCallerError('Secret name is required.')
		assertSecretNameAllowed(name)
		const value = secret.value.trim()
		if (!value) throw new McpCallerError('Secret value is required.')
		assertNotSealedTokenValue(value)
		const existingEntry = await getSecretEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			name,
		})
		if (!existingEntry) throw secretNotFoundError({ name, scope: 'user' })
		assertValueFitsStoredKind(existingEntry, value)
		const description = secret.description?.trim() ?? existingEntry.description
		const encryptedValue = await encryptSecretValue(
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
			valueChanged: await secretValueChanged({
				env: input.env,
				userId: input.userId,
				encryptedValue: existingEntry.encrypted_value,
				nextValue: value,
			}),
		})
	}

	await assertWithinStorageBytesEntitlement({
		db: input.env.APP_DB,
		env: input.env,
		userId: input.userId,
		email: input.userEmail,
		requested: requestedStorageBytes,
	})

	try {
		await updateApprovedUserSecretEntriesForPackageAtomically({
			db: input.env.APP_DB,
			userId: input.userId,
			packageId,
			updates: prepared.map((entry) => ({
				name: entry.name,
				description: entry.description,
				encryptedValue: entry.encryptedValue,
				updatedAt: now,
			})),
		})
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		if (message.includes('package cannot mutate one or more secrets')) {
			const names = prepared.map((entry) => entry.name).join(', ')
			throw new McpCallerError(
				`User secret(s) "${names}" no longer exist or are not approved for package "${packageId}".`,
			)
		}
		throw error
	}

	for (const entry of prepared) {
		let previousPlaintext: string | null = null
		try {
			previousPlaintext = await decryptSecretValue(
				input.env,
				entry.existingEntry.encrypted_value,
				userSecretContext(input.userId),
			)
		} catch (error) {
			reportHandledError(
				'update-user-secrets-for-package-previous-decrypt',
				error,
			)
			continue
		}
		const nextValue = input.secrets.find(
			(secret) => secret.name.trim() === entry.name,
		)?.value
		if (!nextValue || previousPlaintext === nextValue.trim()) continue
		await rotateWebhookHmacSecretsForSecretValueChange({
			env: input.env,
			userId: input.userId,
			secretName: entry.name,
			credentialId: entry.existingEntry.id,
			previousPlaintext,
			nextPlaintext: nextValue.trim(),
			now,
		})
	}
	await recordCredentialAudit(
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
	)

	bumpUsableCredentialsGeneration(input.env.APP_DB)
	return prepared.map((entry) =>
		toSecretMetadata({
			name: entry.name,
			kind: entry.existingEntry.kind,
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
}

async function saveSecretsAtomically(input: {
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
}): Promise<Array<SecretMetadata>> {
	const bucket = await getOrCreateSecretBucket({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
		sessionExpiresAt: null,
	})
	const now = new Date().toISOString()
	const prepared: Array<{
		name: string
		description: string
		encryptedValue: string
		expiresAt: string | null
		existingEntry: Awaited<ReturnType<typeof getSecretEntry>>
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
		if (!name) throw new McpCallerError('Secret name is required.')
		assertSecretNameAllowed(name)
		const value = secret.value.trim()
		if (!value) throw new McpCallerError('Secret value is required.')
		assertNotSealedTokenValue(value)
		const description = secret.description?.trim() ?? ''
		const existingEntry = await getSecretEntry({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			name,
		})
		assertValueFitsStoredKind(existingEntry, value)
		if (existingEntry == null) {
			newSecretCount += 1
		}
		const encryptedValue = await encryptSecretValue(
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
			const resolved = await resolvePackageSecretPlacement({
				env: input.env as Env,
				userId: input.userId,
				baseUrl: input.baseUrl,
				packageId: packageIdForPlacement,
				secretName: name,
			})
			placementOnInsert = resolved.placement
			placementOriginOnInsert = resolved.origin
			if (resolved.declarationStatus === 'unread') {
				await auditPlacementDeclarationUnread({
					env: input.env,
					userId: input.userId,
					packageId: packageIdForPlacement,
					secretName: name,
					reason: resolved.unreadReason ?? 'unread',
				})
			}
		}
		prepared.push({
			name,
			description,
			encryptedValue,
			expiresAt: nextSecretExpiresAt({
				existing: existingEntry?.expires_at,
				requested: secret.expiresAt,
			}),
			existingEntry,
			valueChanged: existingEntry
				? await secretValueChanged({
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
		await assertWithinEntitlement({
			db: input.env.APP_DB,
			userId: input.userId,
			email: input.userEmail,
			resource: 'secrets',
			requested: newSecretCount,
		})
	}
	await assertWithinStorageBytesEntitlement({
		db: input.env.APP_DB,
		env: input.env,
		userId: input.userId,
		email: input.userEmail,
		requested: requestedStorageBytes,
	})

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
		const repaired = await resolveManifestPlacementRepair({
			env: input.env,
			userId: input.userId,
			baseUrl: input.baseUrl,
			packageId: packageIdForPlacement,
			secretName: entry.name,
		})
		if (!repaired) continue
		placementRepairs.push(
			prepareUpdateSecretEntryPlacementStatement({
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

	await upsertSecretEntriesAtomically({
		db: input.env.APP_DB,
		alsoRun: placementRepairs,
		preserveAllowedHosts: true,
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
				(await readUserSecretEntryId({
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
		await auditPlacementDeclarationRepaired({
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
			let previousPlaintext: string | null = null
			try {
				previousPlaintext = await decryptSecretValue(
					input.env,
					entry.existingEntry.encrypted_value,
					userSecretContext(input.userId),
				)
			} catch (error) {
				reportHandledError('save-secrets-atomically-previous-decrypt', error)
				continue
			}
			const trimmedNext = nextValue.trim()
			if (previousPlaintext === trimmedNext) continue
			await rotateWebhookHmacSecretsForSecretValueChange({
				env: input.env,
				userId: input.userId,
				secretName: entry.name,
				credentialId: entry.existingEntry?.id,
				previousPlaintext,
				nextPlaintext: trimmedNext,
				now,
				...(input.scope === 'package' ? { packageId: bucket.binding_key } : {}),
			})
		}
	}
	// After HMAC rotation, so an audit failure cannot skip it.
	await recordCredentialAudit(input.audit, auditChanges)
	if (input.scope === 'user' && newSecretCount > 0) {
		await stampFirstSecret(
			input.env.APP_DB,
			{ stableUserId: input.userId, at: now },
			input.env,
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
}

export async function listSecrets(
	input: ListSecretsInput,
): Promise<Array<ListedSecret>> {
	const buckets = await getAccessibleBuckets({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope ?? null,
		storageContext: input.storageContext ?? null,
	})
	const results = await Promise.all(
		buckets.map((bucket) =>
			listSecretMetadataForBucket({
				db: input.env.APP_DB,
				bucket,
			}),
		),
	)
	const listed = results
		.flat()
		.filter((row) => !isReservedSecretName(row.name))
		.map((row) => ({
			credentialId: row.id,
			...toSecretMetadata({
				name: row.name,
				kind: row.kind,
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
}

export type FoundSecret = Omit<ResolvedSecret, 'value'>

async function findSecretEntry(input: ResolveSecretInput) {
	const { credentialId } = input
	if (!credentialId) assertSecretNameAllowed(input.name)
	const scopes = input.scope
		? [input.scope]
		: resolveSecretScopeOrder(input.storageContext ?? null)
	const scopeResults = await Promise.allSettled(
		scopes.map(async (scope) => {
			const bucket = await getExistingBucketForScope({
				db: input.env.APP_DB,
				userId: input.userId,
				scope,
				storageContext: input.storageContext ?? null,
			})
			if (!bucket) return null
			const lookup = { db: input.env.APP_DB, bucketId: bucket.id }
			const entry = credentialId
				? await getSecretEntryById({ ...lookup, credentialId })
				: await getSecretEntry({ ...lookup, name: input.name })
			if (!entry) return null
			if (credentialId && isReservedSecretName(entry.name)) return null
			if (!input.includeExpired && isSecretExpired(entry.expires_at)) {
				return null
			}
			return { scope, entry }
		}),
	)
	// Preserve sequential precedence semantics: a lower-precedence failure must
	// not mask a higher-precedence hit, and a failure at the winning scope still
	// surfaces as an error.
	for (const result of scopeResults) {
		if (result.status === 'rejected') throw result.reason
		if (result.value) return result.value
	}
	return null
}

/**
 * Whether a secret exists, and its scope and allowlists, without decrypting
 * the value. Existence and policy checks use this; only `resolveCredential`
 * and account management read values.
 */
export async function findSecret(
	input: ResolveSecretInput,
): Promise<FoundSecret> {
	const found = await findSecretEntry(input)
	if (!found) {
		return {
			found: false,
			credentialId: null,
			scope: null,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
			placementOrigin: null,
		}
	}
	return {
		found: true,
		credentialId: found.entry.id,
		scope: found.scope,
		allowedHosts: parseAllowedHosts(found.entry.allowed_hosts),
		allowedPackages: parseAllowedPackages(found.entry.allowed_packages),
		placement: readCredentialFillPlacement(found.entry.placement_json),
		placementOrigin: found.entry.placement_origin ?? null,
	}
}

async function findUsableSecretEntry(
	input: ResolveSecretInput & { allowSigning?: boolean },
) {
	const found = await findSecretEntry(input)
	if (
		!found ||
		(found.entry.kind !== 'secret' &&
			!(
				input.allowSigning &&
				input.credentialId &&
				found.entry.kind === 'signing'
			)) ||
		readVaultItemConfig(found.entry.config_json) ||
		isDisconnectedSecretEncryptedValue(found.entry.encrypted_value)
	)
		return null
	return found
}

export async function findSecretUseMetadata(input: ResolveSecretInput) {
	const found = await findUsableSecretEntry(input)
	if (!found) return null
	return {
		credentialId: found.entry.id,
		scope: found.scope,
		allowedHosts: parseAllowedHosts(found.entry.allowed_hosts),
		allowedPackages: parseAllowedPackages(found.entry.allowed_packages),
		placement: readCredentialFillPlacement(found.entry.placement_json),
		injectJson: found.entry.inject_json,
	}
}

/**
 * One lookup for `resolveCredential`: the metadata it authorizes on, and a
 * `readValue` that decrypts only when the door calls it after authorizing.
 * Looks up stored secrets. A mapped webhook lookup can opt in to a stored
 * signing credential by ID.
 */
export async function findSecretForUse(
	input: ResolveSecretInput & { allowSigning?: boolean },
): Promise<{
	found: FoundSecret
	storedName?: string
	injectJson?: string
	readValue: () => Promise<ResolvedSecret>
}> {
	const found = await findUsableSecretEntry(input)
	if (!found) {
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
		return { found: metadata, readValue: async () => missing }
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
		readValue: async () => {
			if (!readCredentialInject(found.entry.inject_json)) {
				throw new UnsupportedCredentialInjectError()
			}
			return {
				...metadata,
				value: await decryptSecretValue(
					input.env,
					found.entry.encrypted_value,
					userSecretContext(input.userId),
				),
			}
		},
	}
}

/** The stored columns a credential revision digests; ciphertext, never a value. */
export type StoredCredentialRevisionFields = {
	encryptedValue: string
	configJson: string | null
	allowedHostsJson: string
	injectJson: string
}

/** A change to the value, exchange, hosts, or inject changes the revision. */
export async function storedCredentialRevision(
	fields: StoredCredentialRevisionFields,
) {
	return await sha256Hex(
		JSON.stringify([
			fields.encryptedValue,
			fields.configJson,
			fields.allowedHostsJson,
			fields.injectJson,
		]),
	)
}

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
export async function findStoredCredentialForUse(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	ownerId: OwnerId
	credentialId: string
}): Promise<{
	found: StoredCredential
	readValue: () => Promise<string>
} | null> {
	const row = await getStoredCredentialEntry({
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
	return {
		found: {
			credentialId: row.id,
			packageId: row.package_id,
			ownerId: input.ownerId,
			name: row.name,
			kind: row.kind,
			allowedHosts: parseAllowedHosts(row.allowed_hosts),
			injectJson: row.inject_json,
			configJson: row.config_json,
			placement: readCredentialFillPlacement(row.placement_json),
			revision: await storedCredentialRevision(revisionFields),
			revisionFields,
		},
		readValue: () => {
			if (readVaultItemConfig(row.config_json)) {
				throw new McpCallerError(
					'A vault-backed Key is available only to scoped fetch.',
				)
			}
			return decryptSecretValue(
				input.env,
				row.encrypted_value,
				userSecretContext(input.ownerId),
			)
		},
	}
}

export async function resolveSecret(
	input: ResolveSecretInput,
): Promise<ResolvedSecret> {
	const found = await findSecretEntry(input)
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
		}
	}
	return {
		found: true,
		credentialId: found.entry.id,
		value: await decryptSecretValue(
			input.env,
			found.entry.encrypted_value,
			userSecretContext(input.userId),
		),
		scope: found.scope,
		allowedHosts: parseAllowedHosts(found.entry.allowed_hosts),
		allowedPackages: parseAllowedPackages(found.entry.allowed_packages),
		placement: readCredentialFillPlacement(found.entry.placement_json),
		placementOrigin: found.entry.placement_origin ?? null,
	}
}

export async function deleteSecret(input: DeleteSecretInput) {
	assertSecretNameAllowed(input.name)
	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	if (!bucket) return false
	const existing =
		input.scope === 'user' && input.audit
			? await getSecretEntry({
					db: input.env.APP_DB,
					bucketId: bucket.id,
					name: input.name.trim(),
				})
			: null
	const deleted = await deleteSecretEntry({
		db: input.env.APP_DB,
		userId: input.userId,
		bucketId: bucket.id,
		name: input.name,
	})
	if (deleted && existing) {
		await recordCredentialAudit(input.audit, {
			orgId: input.userId,
			credential: { id: existing.id, kind: 'secret', name: existing.name },
			action: credentialAuditActions.deleted,
			details: { fields: [] },
		})
	}
	if (deleted) bumpUsableCredentialsGeneration(input.env.APP_DB)
	return deleted
}

/**
 * Disconnect: clear the secret value, keep the credential row (id, placement,
 * hosts, grants). Reconnect with secretSet fills the value back into the same
 * row so placement is preserved. Distinct from deleteSecret.
 */
export async function disconnectSecret(input: DeleteSecretInput) {
	assertSecretNameAllowed(input.name)
	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	if (!bucket) return false
	const existing = await getSecretEntry({
		db: input.env.APP_DB,
		bucketId: bucket.id,
		name: input.name.trim(),
	})
	if (!existing) return false
	if (isDisconnectedSecretEncryptedValue(existing.encrypted_value)) {
		return true
	}
	const cleared = await clearSecretValueEntry({
		db: input.env.APP_DB,
		bucketId: bucket.id,
		name: input.name.trim(),
		updatedAt: new Date().toISOString(),
	})
	if (cleared && input.scope === 'user') {
		await recordCredentialAudit(input.audit, {
			orgId: input.userId,
			credential: { id: existing.id, kind: 'secret', name: existing.name },
			action: credentialAuditActions.disconnected,
			details: { fields: ['connected'] },
		})
	}
	if (cleared) bumpUsableCredentialsGeneration(input.env.APP_DB)
	return cleared
}

/**
 * Rename a secret in its current scope/binding without changing its credential
 * id. Matching is case-sensitive (same as resolve/list), so Henry → henry is a
 * real rename. Throws when the source is missing or the destination is taken.
 */
export async function renameSecret(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	scope: SecretScope
	fromName: string
	toName: string
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
}): Promise<SecretMetadata> {
	const fromName = input.fromName.trim()
	const toName = input.toName.trim()
	if (!fromName || !toName) {
		throw new McpCallerError('Secret name is required.')
	}
	assertSecretNameAllowed(fromName)
	assertSecretNameAllowed(toName)
	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	const existing = bucket
		? await getSecretEntry({
				db: input.env.APP_DB,
				bucketId: bucket.id,
				name: fromName,
			})
		: null
	if (!bucket || !existing) {
		throw secretNotFoundError({ name: fromName, scope: input.scope })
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
	const taken = await getSecretEntry({
		db: input.env.APP_DB,
		bucketId: bucket.id,
		name: toName,
	})
	if (taken) {
		throw new McpCallerError(
			`A secret named "${toName}" already exists in ${input.scope} scope.`,
		)
	}
	const now = new Date().toISOString()
	const renamed = await renameSecretEntry({
		db: input.env.APP_DB,
		bucketId: bucket.id,
		fromName,
		toName,
		updatedAt: now,
	})
	if (!renamed) {
		throw new Error('Secret rename updated no row after the source was found.')
	}
	const updated = await getSecretEntry({
		db: input.env.APP_DB,
		bucketId: bucket.id,
		name: toName,
	})
	if (!updated || updated.name !== toName) {
		throw new Error('Secret rename did not persist the new name.')
	}
	if (input.scope === 'user') {
		await recordCredentialAudit(input.audit, {
			orgId: input.userId,
			credential: { id: updated.id, kind: 'secret', name: toName },
			action: credentialAuditActions.renamed,
			details: { previousName: fromName, fields: ['name'] },
		})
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
}

/** A secret's metadata without writing it; throws when it does not exist. */
export async function readSecretMetadata(
	input: SecretOwnerContext & {
		env: Pick<Env, 'APP_DB'>
		name: string
		scope: SecretScope
	},
): Promise<SecretMetadata> {
	const name = input.name.trim()
	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	const entry = bucket
		? await getSecretEntry({ db: input.env.APP_DB, bucketId: bucket.id, name })
		: null
	if (!bucket || !entry) {
		throw secretNotFoundError({ name, scope: input.scope })
	}
	return toSecretMetadata({
		name,
		scope: input.scope,
		description: entry.description,
		kind: entry.kind,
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
}

export async function updateSecret(
	input: UpdateSecretInput,
): Promise<SecretMetadata> {
	const name = input.name.trim()
	if (!name) {
		throw new McpCallerError('Secret name is required.')
	}
	assertSecretNameAllowed(name)
	const hasValueUpdate = input.value != null
	const nextValue = input.value?.trim() ?? null
	if (
		!hasValueUpdate &&
		input.description == null &&
		input.expiresAt === undefined
	) {
		throw new McpCallerError(
			'Provide a new secret value, description, or expires_at to update.',
		)
	}
	if (hasValueUpdate && !nextValue) {
		throw new McpCallerError('Secret value must not be empty.')
	}
	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	const existingEntry = bucket
		? await getSecretEntry({ db: input.env.APP_DB, bucketId: bucket.id, name })
		: null
	if (!bucket || !existingEntry) {
		throw secretNotFoundError({
			name,
			scope: input.scope,
			hint: 'Updating without a value only changes the description or expires_at of an existing secret; pass a non-empty `value` to create it. Check the scope, or call secretList to see saved secrets.',
		})
	}
	const nextDescription =
		input.description == null
			? existingEntry.description
			: input.description.trim()
	if (nextValue) assertValueFitsStoredKind(existingEntry, nextValue)
	let previousPlaintext: string | null = null
	if (hasValueUpdate) {
		try {
			previousPlaintext = await decryptSecretValue(
				input.env,
				existingEntry.encrypted_value,
				userSecretContext(input.userId),
			)
		} catch (error) {
			reportHandledError('update-secret-previous-decrypt', error)
			previousPlaintext = null
		}
	}
	const now = new Date().toISOString()
	const entryExpiresAt = nextSecretExpiresAt({
		existing: existingEntry.expires_at,
		requested: input.expiresAt,
	})
	const valueChanged =
		hasValueUpdate &&
		(previousPlaintext === null || previousPlaintext !== nextValue)
	await upsertSecretEntry({
		db: input.env.APP_DB,
		preserveAllowedHosts: true,
		row: {
			bucket_id: bucket.id,
			name,
			description: nextDescription,
			encrypted_value: hasValueUpdate
				? await encryptSecretValue(
						input.env,
						nextValue!,
						userSecretContext(input.userId),
					)
				: existingEntry.encrypted_value,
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
		await rotateWebhookHmacSecretsForSecretValueChange({
			env: input.env,
			userId: input.userId,
			secretName: name,
			credentialId: existingEntry.id,
			previousPlaintext,
			nextPlaintext: nextValue!,
			now,
			...(input.scope === 'package' ? { packageId: bucket.binding_key } : {}),
		})
	}
	// After HMAC rotation, so an audit failure cannot skip it.
	if (updateAudit) await recordCredentialAudit(input.audit, updateAudit)
	bumpUsableCredentialsGeneration(input.env.APP_DB)
	return toSecretMetadata({
		name,
		scope: input.scope,
		description: nextDescription,
		kind: existingEntry.kind,
		packageId: input.scope === 'package' ? bucket.binding_key : null,
		allowedHosts: parseAllowedHosts(existingEntry.allowed_hosts),
		allowedPackages: parseAllowedPackages(existingEntry.allowed_packages),
		createdAt: existingEntry.created_at,
		updatedAt: now,
		expiresAt: earliestSecretExpiresAt(entryExpiresAt, bucket.expires_at),
		placement: readCredentialFillPlacement(existingEntry.placement_json),
		placementOrigin: existingEntry.placement_origin ?? null,
	})
}

export async function listUserSecretsForSearch(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
}) {
	const rows = await listUserScopeSecretMetadata({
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
}

export async function listPackageSecretsByPackageIds(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageIds: Array<string>
}) {
	const rows = await listPackageScopeSecretMetadata({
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
}

async function getAccessibleBuckets(input: {
	db: D1Database
	userId: OwnerId
	scope: SecretScope | null
	storageContext: StorageContext | null
}) {
	const scopes = input.scope
		? [input.scope]
		: resolveSecretListScopeOrder(input.storageContext)
	const buckets = await Promise.all(
		scopes.map((scope) =>
			listAccessibleBucketsForScope({
				db: input.db,
				userId: input.userId,
				scope,
				storageContext: input.storageContext,
			}),
		),
	)
	return buckets.flat()
}

async function listAccessibleBucketsForScope(input: {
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
		return listSecretBucketsByScope({
			db: input.db,
			userId: input.userId,
			scope: 'package',
		})
	}
	const bucket = await getExistingBucketForScope(input)
	return bucket ? [bucket] : []
}

async function getExistingBucketForScope(input: {
	db: D1Database
	userId: OwnerId
	scope: SecretScope
	storageContext: StorageContext | null
}) {
	const bindingKey = getSecretBindingKey(input.scope, input.storageContext)
	if (bindingKey == null) return null
	return getSecretBucket({
		db: input.db,
		userId: input.userId,
		scope: input.scope,
		bindingKey,
	})
}

async function getOrCreateSecretBucket(input: {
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
		throw new McpCallerError(
			`Secret scope "${input.scope}" is unavailable in this context.`,
		)
	}
	const existing = await getSecretBucket({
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
			await upsertSecretBucket({
				db: input.db,
				row: {
					...existing,
					expires_at: nextExpiresAt,
				},
			})
			return {
				...existing,
				expires_at: nextExpiresAt,
				updated_at: new Date().toISOString(),
			}
		}
		return existing
	}
	const now = new Date().toISOString()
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
	await upsertSecretBucket({
		db: input.db,
		row: created,
	})
	return created
}

function toSecretMetadata(input: {
	name: string
	kind?: StoredCredentialKind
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
		...(input.kind && input.kind !== 'secret' && { kind: input.kind }),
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
export async function setSecretsAllowedHosts(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	scope: SecretScope
	updates: Array<{
		name: string
		allowedHosts: Array<string>
		removedHosts?: Array<string>
	}>
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
	/** The hosts this change adds expire then. */
	temporary?: TemporaryChange | null
}): Promise<Array<SecretMetadata>> {
	if (input.updates.length === 0) return []

	const namedUpdates: typeof input.updates = []
	for (const update of input.updates) {
		const name = update.name.trim()
		if (!name) {
			throw new McpCallerError('Secret name is required.')
		}
		assertSecretNameAllowed(name)
		namedUpdates.push({ ...update, name })
	}

	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	if (!bucket) {
		throw secretNotFoundError({
			name: namedUpdates[0]!.name,
			scope: input.scope,
		})
	}

	const now = new Date().toISOString()
	const entries = await updateSecretHostLists({
		db: input.env.APP_DB,
		bucketId: bucket.id,
		updatedAt: now,
		updates: namedUpdates.map((update) => ({
			name: update.name,
			hostsJson: stringifyAllowedHosts(update.allowedHosts),
			...(update.removedHosts && {
				removedHostsJson: stringifyAllowedHosts(update.removedHosts),
			}),
		})),
		temporary: input.temporary,
	})
	const missingIndex = entries.findIndex((entry) => !entry.before)
	if (missingIndex !== -1) {
		throw secretNotFoundError({
			name: namedUpdates[missingIndex]!.name,
			scope: input.scope,
		})
	}
	const prepared = namedUpdates.map((update, index) => {
		const entry = entries[index]
		if (!entry?.before || !entry.after) {
			throw secretNotFoundError({ name: update.name, scope: input.scope })
		}
		return {
			name: update.name,
			existingEntry: entry.before,
			updatedEntry: entry.after,
		}
	})

	const temporaryHostsByCredential = new Map<string, Array<string>>()
	if (input.temporary) {
		for (const entry of prepared) {
			const added = addedListItems(
				parseAllowedHosts(entry.existingEntry.allowed_hosts),
				parseAllowedHosts(entry.updatedEntry.allowed_hosts),
			)
			if (added.length === 0) continue
			temporaryHostsByCredential.set(entry.existingEntry.id, added)
		}
	}

	const auditChanges: Array<CredentialAuditChange> = []
	if (input.scope === 'user') {
		for (const entry of prepared) {
			const hostsBefore = parseAllowedHosts(entry.existingEntry.allowed_hosts)
			const hostsAfter = parseAllowedHosts(entry.updatedEntry.allowed_hosts)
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
					...temporaryAuditDetails(
						input.temporary,
						'hosts',
						temporaryHostsByCredential.get(entry.existingEntry.id),
					),
				},
			})
		}
	}
	if (auditChanges.length > 0) {
		await recordCredentialAudit(input.audit, auditChanges)
	}

	return prepared.map((entry) =>
		toSecretMetadata({
			name: entry.name,
			scope: input.scope,
			description: entry.existingEntry.description,
			packageId: input.scope === 'package' ? bucket.binding_key : null,
			allowedHosts: parseAllowedHosts(entry.updatedEntry.allowed_hosts),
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
}

export async function setSecretAllowedHosts(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	scope: SecretScope
	allowedHosts: Array<string>
	removedHosts?: Array<string>
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
	temporary?: TemporaryChange | null
}) {
	const [updated] = await setSecretsAllowedHosts({
		env: input.env,
		userId: input.userId,
		scope: input.scope,
		updates: [
			{
				name: input.name,
				allowedHosts: input.allowedHosts,
				removedHosts: input.removedHosts,
			},
		],
		storageContext: input.storageContext,
		audit: input.audit,
		temporary: input.temporary,
	})
	if (!updated) {
		throw new Error('Batch secret update returned no row for its one update.')
	}
	return updated
}

/**
 * Set allowed packages for one or more user secrets. One bucket lookup, one
 * batched entry read, one D1 upsert batch, then per-secret audit rows for
 * packages that actually changed (bulk package approvals used to await
 * setSecretAllowedPackages once per name).
 */
export async function setSecretsAllowedPackages(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	scope: SecretScope
	updates: Array<{
		name: string
		allowedPackages: Array<string>
		/** The list the caller built `allowedPackages` from, when it read one. */
		previousPackages?: Array<string>
	}>
	expectedCredentialId?: string
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
	/** The packages this change adds expire then. */
	temporary?: TemporaryChange | null
}): Promise<Array<ListedSecret>> {
	if (input.updates.length === 0) return []
	if (input.scope !== 'user') {
		if (input.updates.some((update) => update.allowedPackages.length > 0)) {
			throw new McpCallerError(
				'Package approvals are only supported for user secrets.',
			)
		}
	}

	const namedUpdates: Array<{
		name: string
		allowedPackages: Array<string>
		previousPackages?: Array<string>
	}> = []
	for (const update of input.updates) {
		const name = update.name.trim()
		if (!name) {
			throw new McpCallerError('Secret name is required.')
		}
		assertSecretNameAllowed(name)
		namedUpdates.push({ ...update, name })
	}

	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: input.scope,
		storageContext: input.storageContext ?? null,
	})
	if (!bucket) {
		throw secretNotFoundError({
			name: namedUpdates[0]!.name,
			scope: input.scope,
		})
	}

	const entries = await Promise.all(
		namedUpdates.map((update) =>
			getSecretEntry({
				db: input.env.APP_DB,
				bucketId: bucket.id,
				name: update.name,
			}),
		),
	)
	const prepared = namedUpdates.map((update, index) => {
		const existingEntry = entries[index]
		if (!existingEntry) {
			throw secretNotFoundError({ name: update.name, scope: input.scope })
		}
		// A list built from an older read could bring back an expired package.
		if (
			update.previousPackages &&
			!sameStringSet(
				update.previousPackages,
				parseAllowedPackages(existingEntry.allowed_packages),
			)
		) {
			throw new McpCallerError('Credential changed. Reload and try again.')
		}
		return { ...update, existingEntry }
	})

	const now = new Date().toISOString()
	// The packages each update adds, recorded as temporary in the same batch
	// as the write when the person gave them an expiration.
	const temporaryPackagesByCredential = new Map<string, Array<string>>()
	const { temporary } = input
	const grants = temporary
		? prepared.flatMap((entry) => {
				const added = addedListItems(
					parseAllowedPackages(entry.existingEntry.allowed_packages),
					parseAllowedPackages(stringifyAllowedPackages(entry.allowedPackages)),
				)
				if (added.length === 0) return []
				temporaryPackagesByCredential.set(entry.existingEntry.id, added)
				return [
					temporaryListGrantStatements({
						db: input.env.APP_DB,
						credential: entry.existingEntry.id,
						dimension: 'package',
						values: added,
						temporary,
					}),
				]
			})
		: []
	// Detail edits target one stable credential.
	if (
		input.expectedCredentialId !== undefined &&
		(prepared.length !== 1 ||
			prepared[0]?.existingEntry.id !== input.expectedCredentialId)
	) {
		throw new McpCallerError('Credential changed. Reload and try again.')
	}
	// Only the list is written, and only over the list read above. A stale
	// list could otherwise bring back a package that just expired.
	if (
		!(await updateSecretPackageLists({
			db: input.env.APP_DB,
			bucketId: bucket.id,
			updates: prepared.map((entry) => ({
				id: entry.existingEntry.id,
				name: entry.name,
				previous: entry.existingEntry.allowed_packages,
				next: stringifyAllowedPackages(entry.allowedPackages),
			})),
			updatedAt: now,
			around: grants,
		}))
	) {
		throw new McpCallerError('Credential changed. Reload and try again.')
	}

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
					...temporaryAuditDetails(
						input.temporary,
						'packages',
						temporaryPackagesByCredential.get(entry.existingEntry.id),
					),
				},
			})
		}
	}
	if (auditChanges.length > 0) {
		await recordCredentialAudit(input.audit, auditChanges)
	}

	return prepared.map((entry) => ({
		credentialId: entry.existingEntry.id,
		...toSecretMetadata({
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
	}))
}

export async function setSecretAllowedPackages(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	scope: SecretScope
	allowedPackages: Array<string>
	expectedCredentialId?: string
	storageContext?: StorageContext | null
	audit: OrgAuditWriter | null
	temporary?: TemporaryChange | null
}) {
	const [updated] = await setSecretsAllowedPackages({
		env: input.env,
		userId: input.userId,
		scope: input.scope,
		updates: [{ name: input.name, allowedPackages: input.allowedPackages }],
		...(input.expectedCredentialId !== undefined
			? { expectedCredentialId: input.expectedCredentialId }
			: {}),
		storageContext: input.storageContext,
		audit: input.audit,
		temporary: input.temporary,
	})
	if (!updated) {
		throw new Error('Batch secret update returned no row for its one update.')
	}
	return updated
}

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
export async function inspectUserSecretPackageGrant(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	packageId: string
}): Promise<UserSecretPackageGrantState> {
	const packageId = input.packageId.trim()
	if (!packageId) {
		throw new McpCallerError('Package id is required.')
	}
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.userId,
		packageId,
	})
	if (!savedPackage) {
		throw new McpCallerError('Saved package not found for this user.')
	}
	const bucket = await getExistingBucketForScope({
		db: input.env.APP_DB,
		userId: input.userId,
		scope: 'user',
		storageContext: null,
	})
	const name = input.name.trim()
	const existingEntry = bucket
		? await getSecretEntry({ db: input.env.APP_DB, bucketId: bucket.id, name })
		: null
	if (!bucket || !existingEntry) {
		throw secretNotFoundError({ name, scope: 'user' })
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
	}
}

/**
 * Tighten-only package grant on a user secret. Adds `packageId` to
 * `allowed_packages`. Additional grants accumulate. Removing a grant is
 * website-only. User-scope only — package secrets do not have this grant.
 * Account secret editor and `/account/secrets/approve` apply grants through
 * `setSecretAllowedPackages` (or this helper). MCP `resourceLock` must not.
 */
export async function lockSecretToPackage(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	packageId: string
	audit: OrgAuditWriter | null
}): Promise<SecretMetadata> {
	const state = await inspectUserSecretPackageGrant(input)
	if (state.alreadyGranted) {
		return state.secret
	}
	const { credentialId: _credentialId, ...secret } =
		await setSecretAllowedPackages({
			env: input.env,
			userId: input.userId,
			name: input.name,
			scope: 'user',
			allowedPackages: [...state.secret.allowedPackages, state.savedPackage.id],
			audit: input.audit,
		})
	return secret
}

function optInNeedsRow(
	optIn: FillPlacementOptIn | undefined,
): optIn is FillPlacementOptIn {
	return Boolean(optIn && (optIn.query || optIn.path || optIn.body))
}
