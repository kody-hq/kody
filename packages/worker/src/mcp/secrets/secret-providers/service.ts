import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { findSecretForUse, resolveSecret } from '#mcp/secrets/service.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import type { StorageContext } from '#mcp/storage.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	inheritRequest,
	type RequestSource,
} from '#worker/request-context/request-context.ts'
import { buildSecretProviderPackageApprovalUrl } from './approval-url.ts'
import {
	isCanonicalProviderRef,
	tryCanonicalizeProviderRef,
} from './canonicalize.ts'
import { readDeclaredSecretProviderId } from './declared-provider.ts'
import {
	credentialAuditActions,
	recordCredentialAudit,
	type CredentialDetailField,
} from '#worker/credentials/credential-audit.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	createBrokenProviderRefMessage,
	createMissingProviderBindingMessage,
	createMissingProviderDoorSecretMessage,
	createProviderErrorMessage,
	createProviderNoWebsitesMessage,
	createProviderPackageMismatchMessage,
	createProviderPackageNotGrantedMessage,
	SecretProviderError,
	SecretProviderGrantDeniedError,
} from './errors.ts'
import { normalizeProviderHosts } from './hosts.ts'
import {
	clearProviderSecretCacheForBinding,
	readProviderSecretCache,
	writeProviderSecretCache,
} from './cache.ts'
import {
	deleteSecretProviderBinding,
	deleteSecretProviderGrant,
	getSecretProviderBinding,
	getSecretProviderGrant,
	insertSecretProviderGrant,
	listSecretProviderBindings,
	listSecretProviderGrantsForPackage,
	listSecretProviderGrantsForUser,
	upsertSecretProviderBinding,
} from './repo.ts'
import {
	maxSecretProviderConfigKeys,
	maxSecretProviderConfigValueLength,
	maxSecretProviderRefLength,
	secretProviderIdPattern,
	type ResolvedProviderSecret,
	type SecretProviderBindingRecord,
	type SecretProviderConfig,
	type SecretProviderInvokeInput,
	type SealedProviderCanonicalizeResult,
	type SealedProviderResolveResult,
} from './types.ts'

export type SecretProviderInvoker = (
	input: SecretProviderInvokeInput & {
		env: Env
		baseUrl: string
		ownerUserId: string
		request: RequestSource
		savedPackage: SavedPackageRecord
	},
) => Effect.Effect<
	SealedProviderCanonicalizeResult | SealedProviderResolveResult,
	unknown
>

export function normalizeProviderId(providerId: string) {
	const trimmed = providerId.trim().toLowerCase()
	if (!secretProviderIdPattern.test(trimmed)) {
		throw new SecretProviderError(
			`Secret provider id "${providerId}" is invalid.`,
		)
	}
	return trimmed
}

function normalizeProviderRef(ref: string) {
	const trimmed = ref.trim()
	if (!trimmed || trimmed.length > maxSecretProviderRefLength) {
		throw new SecretProviderError(createBrokenProviderRefMessage('unknown'))
	}
	return trimmed
}

export function normalizeSecretProviderConfig(
	config: Record<string, unknown> | null | undefined,
): SecretProviderConfig {
	if (!config) return {}
	const normalized: SecretProviderConfig = {}
	for (const [rawKey, value] of Object.entries(config)) {
		const key = rawKey.trim()
		if (!key || typeof value !== 'string') {
			throw new SecretProviderError(
				'Secret provider config values must be strings.',
			)
		}
		if (value.length > maxSecretProviderConfigValueLength) {
			throw new SecretProviderError(
				'Secret provider config values are too long.',
			)
		}
		normalized[key] = value
		if (Object.keys(normalized).length > maxSecretProviderConfigKeys) {
			throw new SecretProviderError(
				`Secret provider config may have at most ${maxSecretProviderConfigKeys} keys.`,
			)
		}
	}
	return normalized
}

const requireOwnedPackage = Effect.fn(
	'secret-providers-service.requireOwnedPackage',
)(function* (input: { db: D1Database; userId: OwnerId; packageId: string }) {
	const savedPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(input.db, {
				userId: input.userId,
				packageId: input.packageId,
			}),
	)
	if (!savedPackage) {
		return yield* Effect.fail(
			new McpCallerError('Saved package not found for this user.'),
		)
	}
	return savedPackage
})

const requireBoundProvider = Effect.fn(
	'secret-providers-service.requireBoundProvider',
)(function* (input: { db: D1Database; userId: OwnerId; providerId: string }) {
	const binding = yield* getSecretProviderBinding(input.db, {
		userId: input.userId,
		providerId: input.providerId,
	})
	if (!binding) {
		return yield* Effect.fail(
			new SecretProviderError(
				createMissingProviderBindingMessage(input.providerId),
			),
		)
	}
	return binding
})

export const bindSecretProvider = Effect.fn(
	'secret-providers-service.bindSecretProvider',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	providerId: string
	packageId: string
	doorSecretName?: string
	doorCredentialId?: string
	config?: Record<string, unknown> | null
	audit: OrgAuditWriter | null
}) {
	const providerId = yield* Effect.try({
		try: () => normalizeProviderId(input.providerId),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const selectedId = input.doorCredentialId?.trim()
	const selectedName = input.doorSecretName?.trim()
	if (Boolean(selectedId) === Boolean(selectedName)) {
		return yield* Effect.fail(
			new SecretProviderError('Select one door-key credential.'),
		)
	}
	const savedPackage = yield* requireOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
	})
	const declaredId = yield* readDeclaredSecretProviderId({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		savedPackage,
	})
	if (declaredId !== providerId) {
		return yield* Effect.fail(
			new SecretProviderError(
				createProviderPackageMismatchMessage({
					providerId,
					packageName: savedPackage.kodyId,
				}),
			),
		)
	}
	const doorLookup = yield* findSecretForUse({
		env: input.env,
		userId: input.userId,
		name: selectedName ?? '',
		credentialId: selectedId,
		scope: 'user',
		storageContext: null,
	})
	const doorSecret = doorLookup.found
	if (!doorSecret.found || !doorSecret.credentialId || !doorLookup.storedName) {
		return yield* Effect.fail(
			new SecretProviderError(
				createMissingProviderDoorSecretMessage({
					providerId,
					doorSecretName: selectedName ?? 'Selected credential',
				}),
			),
		)
	}
	const doorSecretName = doorLookup.storedName
	const config = yield* Effect.try({
		try: () => normalizeSecretProviderConfig(input.config),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const before = input.audit
		? yield* getSecretProviderBinding(input.env.APP_DB, {
				userId: input.userId,
				providerId,
			})
		: null
	yield* upsertSecretProviderBinding(input.env.APP_DB, {
		userId: input.userId,
		providerId,
		packageId: savedPackage.id,
		doorSecretName,
		doorCredentialId: doorSecret.credentialId,
		configJson: JSON.stringify(config),
	})
	clearProviderSecretCacheForBinding({
		userId: input.userId,
		providerId,
	})
	yield* auditVaultBind({
		db: input.env.APP_DB,
		audit: input.audit,
		orgId: input.userId,
		providerId,
		before,
	})
	return {
		providerId,
		packageId: savedPackage.id,
		kodyId: savedPackage.kodyId,
		doorSecretName,
		doorCredentialId: doorSecret.credentialId,
		config,
	}
})

const auditVaultBind = Effect.fn('secret-providers-service.auditVaultBind')(
	function* (input: {
		db: D1Database
		audit: OrgAuditWriter | null
		orgId: OwnerId
		providerId: string
		before: SecretProviderBindingRecord | null
	}) {
		if (!input.audit) return
		const after = yield* getSecretProviderBinding(input.db, {
			userId: input.orgId,
			providerId: input.providerId,
		})
		if (!after?.credentialId) return
		const credential = {
			id: after.credentialId,
			kind: 'vault' as const,
			name: input.providerId,
		}
		if (!input.before) {
			yield* legacy('credentials.recordCredentialAudit', () =>
				recordCredentialAudit(input.audit, {
					orgId: input.orgId,
					credential,
					action: credentialAuditActions.created,
					details: { fields: [] },
				}),
			)
			return
		}
		const fields: Array<CredentialDetailField> = []
		if (
			input.before.packageId !== after.packageId ||
			input.before.doorCredentialId !== after.doorCredentialId ||
			JSON.stringify(input.before.config) !== JSON.stringify(after.config)
		) {
			fields.push('config')
		}
		if (fields.length === 0) return
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, {
				orgId: input.orgId,
				credential,
				action: credentialAuditActions.detailsUpdated,
				details: { fields },
			}),
		)
	},
)

export const unbindSecretProvider = Effect.fn(
	'secret-providers-service.unbindSecretProvider',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	providerId: string
	audit: OrgAuditWriter | null
}) {
	const providerId = yield* Effect.try({
		try: () => normalizeProviderId(input.providerId),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const before = input.audit
		? yield* getSecretProviderBinding(input.env.APP_DB, {
				userId: input.userId,
				providerId,
			})
		: null
	yield* deleteSecretProviderBinding(input.env.APP_DB, {
		userId: input.userId,
		providerId,
	})
	if (before?.credentialId) {
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, {
				orgId: input.userId,
				credential: {
					id: before.credentialId,
					kind: 'vault',
					name: providerId,
				},
				action: credentialAuditActions.deleted,
				details: { fields: [] },
			}),
		)
	}
	clearProviderSecretCacheForBinding({
		userId: input.userId,
		providerId,
	})
	return { providerId }
})

export const listBoundSecretProviders = Effect.fn(
	'secret-providers-service.listBoundSecretProviders',
)(function* (input: { env: Pick<Env, 'APP_DB'>; userId: OwnerId }) {
	return yield* listSecretProviderBindings(input.env.APP_DB, {
		userId: input.userId,
	})
})

export const grantSecretProviderToPackage = Effect.fn(
	'secret-providers-service.grantSecretProviderToPackage',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	providerId: string
	ref: string
	packageId: string
	audit: OrgAuditWriter | null
}) {
	const providerId = yield* Effect.try({
		try: () => normalizeProviderId(input.providerId),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const canonicalRef = yield* Effect.try({
		try: () => requireLocalCanonicalRef(providerId, input.ref),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	yield* requireBoundProvider({
		db: input.env.APP_DB,
		userId: input.userId,
		providerId,
	})
	const savedPackage = yield* requireOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
	})
	const existingGrant = input.audit
		? yield* getSecretProviderGrant(input.env.APP_DB, {
				userId: input.userId,
				providerId,
				canonicalRef,
				packageId: savedPackage.id,
			})
		: null
	yield* insertSecretProviderGrant(input.env.APP_DB, {
		userId: input.userId,
		providerId,
		canonicalRef,
		packageId: savedPackage.id,
	})
	if (input.audit && !existingGrant) {
		yield* auditVaultGrant({
			db: input.env.APP_DB,
			audit: input.audit,
			orgId: input.userId,
			providerId,
			packages: { added: [savedPackage.id], removed: [] },
		})
	}
	return {
		providerId,
		canonicalRef,
		packageId: savedPackage.id,
		kodyId: savedPackage.kodyId,
	}
})

const auditVaultGrant = Effect.fn('secret-providers-service.auditVaultGrant')(
	function* (input: {
		db: D1Database
		audit: OrgAuditWriter
		orgId: OwnerId
		providerId: string
		packages: { added: Array<string>; removed: Array<string> }
	}) {
		const binding = yield* getSecretProviderBinding(input.db, {
			userId: input.orgId,
			providerId: input.providerId,
		})
		if (!binding?.credentialId) return
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, {
				orgId: input.orgId,
				credential: {
					id: binding.credentialId,
					kind: 'vault',
					name: input.providerId,
				},
				action: credentialAuditActions.allowedPackagesUpdated,
				details: { packages: input.packages, fields: ['allowed_packages'] },
			}),
		)
	},
)

export const revokeSecretProviderGrant = Effect.fn(
	'secret-providers-service.revokeSecretProviderGrant',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	providerId: string
	ref: string
	packageId: string
	audit: OrgAuditWriter | null
}) {
	const providerId = yield* Effect.try({
		try: () => normalizeProviderId(input.providerId),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const canonicalRef = yield* Effect.try({
		try: () => requireLocalCanonicalRef(providerId, input.ref),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const savedPackage = yield* requireOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
	})
	const existingGrant = input.audit
		? yield* getSecretProviderGrant(input.env.APP_DB, {
				userId: input.userId,
				providerId,
				canonicalRef,
				packageId: savedPackage.id,
			})
		: null
	yield* deleteSecretProviderGrant(input.env.APP_DB, {
		userId: input.userId,
		providerId,
		canonicalRef,
		packageId: savedPackage.id,
	})
	if (input.audit && existingGrant) {
		yield* auditVaultGrant({
			db: input.env.APP_DB,
			audit: input.audit,
			orgId: input.userId,
			providerId,
			packages: { added: [], removed: [savedPackage.id] },
		})
	}
})

export const inspectSecretProviderPackageGrant = Effect.fn(
	'secret-providers-service.inspectSecretProviderPackageGrant',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	providerId: string
	ref: string
	packageId: string
}) {
	const providerId = yield* Effect.try({
		try: () => normalizeProviderId(input.providerId),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const canonicalRef = yield* Effect.try({
		try: () => requireLocalCanonicalRef(providerId, input.ref),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	yield* requireBoundProvider({
		db: input.env.APP_DB,
		userId: input.userId,
		providerId,
	})
	const savedPackage = yield* requireOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
	})
	const grant = yield* getSecretProviderGrant(input.env.APP_DB, {
		userId: input.userId,
		providerId,
		canonicalRef,
		packageId: savedPackage.id,
	})
	return {
		providerId,
		canonicalRef,
		alreadyGranted: grant != null,
		savedPackage: {
			id: savedPackage.id,
			kodyId: savedPackage.kodyId,
		},
	}
})

export const listSecretProviderGrants = Effect.fn(
	'secret-providers-service.listSecretProviderGrants',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageId: string
}) {
	return yield* listSecretProviderGrantsForPackage(input.env.APP_DB, input)
})

export const listAccountSecretProviderGrants = Effect.fn(
	'secret-providers-service.listAccountSecretProviderGrants',
)(function* (input: { env: Pick<Env, 'APP_DB'>; userId: OwnerId }) {
	return yield* listSecretProviderGrantsForUser(input.env.APP_DB, {
		userId: input.userId,
	})
})

function requireLocalCanonicalRef(providerId: string, ref: string) {
	const canonicalRef =
		tryCanonicalizeProviderRef(normalizeProviderRef(ref)) ??
		(isCanonicalProviderRef(ref) ? ref.trim() : null)
	if (!canonicalRef) {
		throw new SecretProviderError(createBrokenProviderRefMessage(providerId))
	}
	return canonicalRef
}

/**
 * Vault storage read. Only `resolveCredential` calls this; it reads the
 * binding and checks Use on it first, then passes that same binding.
 * `authorityPackageId` is the stamped package (attested or claimed), whose
 * provider grant is checked here.
 */
export const resolveProviderSecret = Effect.fn(
	'secret-providers-service.resolveProviderSecret',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	/** The fetching run; the provider export inherits it. */
	request: RequestContext
	provider: string
	/** The org's binding for `provider`, or null when it has none. */
	binding: SecretProviderBindingRecord | null
	ref: string
	storageContext?: StorageContext | null
	authorityPackageId?: string | null
	invokeProvider: SecretProviderInvoker
}) {
	const providerId = yield* Effect.try({
		try: () => normalizeProviderId(input.provider),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const rawRef = yield* Effect.try({
		try: () => normalizeProviderRef(input.ref),
		catch: (cause) =>
			cause instanceof Error ? cause : new SecretProviderError(String(cause)),
	})
	const authorityPackageId = input.authorityPackageId?.trim() || null
	const ownerUserId = input.userId
	const binding = input.binding
	if (!binding || binding.providerId !== providerId) {
		return yield* Effect.fail(
			new SecretProviderError(createMissingProviderBindingMessage(providerId)),
		)
	}
	const providerPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(input.env.APP_DB, {
				userId: ownerUserId,
				packageId: binding.packageId,
			}),
	)
	if (!providerPackage) {
		return yield* Effect.fail(
			new SecretProviderError(createMissingProviderBindingMessage(providerId)),
		)
	}
	const declaredId = yield* readDeclaredSecretProviderId({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: ownerUserId,
		savedPackage: providerPackage,
	})
	if (declaredId !== providerId) {
		return yield* Effect.fail(
			new SecretProviderError(
				createProviderPackageMismatchMessage({
					providerId,
					packageName: providerPackage.kodyId,
				}),
			),
		)
	}
	const canonicalRef = yield* resolveCanonicalProviderRef({
		env: input.env,
		baseUrl: input.baseUrl,
		ownerUserId,
		request: inheritRequest(input.request),
		providerId,
		rawRef,
		binding,
		providerPackage,
		invokeProvider: input.invokeProvider,
	})
	if (authorityPackageId) {
		yield* assertProviderGrant({
			db: input.env.APP_DB,
			baseUrl: input.baseUrl,
			ownerUserId,
			callerUserId: input.userId,
			providerId,
			canonicalRef,
			packageId: authorityPackageId,
		})
	}
	const cached = yield* readProviderSecretCache({
		userId: ownerUserId,
		providerId,
		canonicalRef,
	})
	if (cached) {
		return {
			provider: providerId,
			ref: rawRef,
			canonicalRef,
			value: cached.value,
			hosts: cached.hosts,
		} satisfies ResolvedProviderSecret
	}
	const doorSecret = yield* resolveSecret({
		env: input.env,
		userId: ownerUserId,
		name: binding.doorSecretName,
		credentialId: binding.doorCredentialId ?? undefined,
		scope: 'user',
		storageContext: null,
	})
	if (!doorSecret.found || typeof doorSecret.value !== 'string') {
		return yield* Effect.fail(
			new SecretProviderError(
				createMissingProviderDoorSecretMessage({
					providerId,
					doorSecretName: binding.doorSecretName,
				}),
			),
		)
	}
	const resolved = yield* input
		.invokeProvider({
			env: input.env,
			baseUrl: input.baseUrl,
			ownerUserId,
			request: inheritRequest(input.request),
			savedPackage: providerPackage,
			action: 'resolve',
			providerId,
			ref: rawRef,
			canonicalRef,
			doorSecretName: binding.doorSecretName,
			doorSecretValue: doorSecret.value,
			config: binding.config,
		})
		.pipe(
			Effect.flatMap((result) =>
				Effect.try({
					try: () => parseSealedResolveResult(providerId, result),
					catch: (error) => error,
				}),
			),
			Effect.mapError((error) =>
				error instanceof SecretProviderError
					? error
					: new SecretProviderError(createProviderErrorMessage(providerId), {
							cause: error,
						}),
			),
		)
	const hosts = normalizeProviderHosts(resolved.hosts)
	if (hosts.length === 0) {
		return yield* Effect.fail(
			new SecretProviderError(createProviderNoWebsitesMessage(providerId)),
		)
	}
	yield* writeProviderSecretCache({
		userId: ownerUserId,
		providerId,
		canonicalRef,
		value: resolved.value,
		hosts,
	})
	return {
		provider: providerId,
		ref: rawRef,
		canonicalRef,
		value: resolved.value,
		hosts,
	} satisfies ResolvedProviderSecret
})

const resolveCanonicalProviderRef = Effect.fn(
	'secret-providers-service.resolveCanonicalProviderRef',
)(function* (input: {
	env: Env
	baseUrl: string
	ownerUserId: OwnerId
	request: RequestSource
	providerId: string
	rawRef: string
	binding: SecretProviderBindingRecord
	providerPackage: SavedPackageRecord
	invokeProvider: SecretProviderInvoker
}) {
	const local = tryCanonicalizeProviderRef(input.rawRef)
	if (local) return local
	const doorSecret = yield* resolveSecret({
		env: input.env,
		userId: input.ownerUserId,
		name: input.binding.doorSecretName,
		credentialId: input.binding.doorCredentialId ?? undefined,
		scope: 'user',
		storageContext: null,
	})
	if (!doorSecret.found || typeof doorSecret.value !== 'string') {
		return yield* Effect.fail(
			new SecretProviderError(
				createMissingProviderDoorSecretMessage({
					providerId: input.providerId,
					doorSecretName: input.binding.doorSecretName,
				}),
			),
		)
	}
	return yield* input
		.invokeProvider({
			env: input.env,
			baseUrl: input.baseUrl,
			ownerUserId: input.ownerUserId,
			request: input.request,
			savedPackage: input.providerPackage,
			action: 'canonicalize',
			providerId: input.providerId,
			ref: input.rawRef,
			canonicalRef: null,
			doorSecretName: input.binding.doorSecretName,
			doorSecretValue: doorSecret.value,
			config: input.binding.config,
		})
		.pipe(
			Effect.flatMap((result) => {
				const canonicalRef =
					'canonicalRef' in result && typeof result.canonicalRef === 'string'
						? (tryCanonicalizeProviderRef(result.canonicalRef) ??
							(isCanonicalProviderRef(result.canonicalRef)
								? result.canonicalRef.trim()
								: null))
						: null
				if (!canonicalRef) {
					return Effect.fail(
						new SecretProviderError(
							createBrokenProviderRefMessage(input.providerId),
						),
					)
				}
				return Effect.succeed(canonicalRef)
			}),
			Effect.mapError((error) =>
				error instanceof SecretProviderError
					? error
					: new SecretProviderError(
							createBrokenProviderRefMessage(input.providerId),
							{ cause: error },
						),
			),
		)
})

const assertProviderGrant = Effect.fn(
	'secret-providers-service.assertProviderGrant',
)(function* (input: {
	db: D1Database
	baseUrl: string
	ownerUserId: string
	callerUserId: string
	providerId: string
	canonicalRef: string
	packageId: string
}) {
	const grant = yield* getSecretProviderGrant(input.db, {
		userId: input.ownerUserId,
		providerId: input.providerId,
		canonicalRef: input.canonicalRef,
		packageId: input.packageId,
	})
	if (grant) return
	const savedPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(input.db, {
				userId: input.ownerUserId,
				packageId: input.packageId,
			}),
	)
	const packageName = savedPackage?.kodyId ?? input.packageId
	const approvalUrl = buildSecretProviderPackageApprovalUrl({
		baseUrl: input.baseUrl,
		providerId: input.providerId,
		canonicalRef: input.canonicalRef,
		packageId: input.packageId,
		kodyId: savedPackage?.kodyId ?? null,
	})
	return yield* Effect.fail(
		new SecretProviderGrantDeniedError(
			createProviderPackageNotGrantedMessage({
				providerId: input.providerId,
				canonicalRef: input.canonicalRef,
				packageName,
				approvalUrl,
			}),
		),
	)
})

function parseSealedResolveResult(
	providerId: string,
	result: SealedProviderCanonicalizeResult | SealedProviderResolveResult,
): SealedProviderResolveResult {
	if (!('value' in result) || typeof result.value !== 'string') {
		throw new SecretProviderError(createProviderErrorMessage(providerId))
	}
	if (!Array.isArray(result.hosts)) {
		throw new SecretProviderError(createProviderErrorMessage(providerId))
	}
	const hosts = result.hosts.filter((host) => typeof host === 'string')
	return { value: result.value, hosts }
}

export { getSecretProviderBinding }
