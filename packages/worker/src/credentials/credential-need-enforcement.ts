/**
 * Credential-need enforcement (issue #3822, ADR 0068 amendment 2026-10-15;
 * issue #3836 phase 3).
 *
 * A package that stored a credential stamp may use only the credentials its
 * `kody.credentials` closure declares, including when its author runs it. The
 * global `credential-need-enforcement` flag is not that switch.
 *
 * A package with no stamp keeps the legacy path: the flag (off by default)
 * limits a run by anyone but its author, and implicit user-secret read stays.
 * Ad hoc code (no package id) is never limited. Placement stays fill-anywhere;
 * this is about declaration only.
 * Remove when: issue #3836 phase 3 enforces credential stamps on every package.
 */
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { getSecretProviderBinding } from '#mcp/secrets/secret-providers/repo.ts'
import { secretProviderIdPattern } from '#mcp/secrets/secret-providers/types.ts'
import type { SecretScope } from '#mcp/secrets/types.ts'
import { credentialNeedEnforcementFlagKey } from '#universal/feature-flags/registry.ts'
import {
	isFeatureGloballyEnabled,
	isMissingFeatureFlagsTable,
} from '#worker/feature-flags/service.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { toUnheldSourceView } from '#worker/repo/serving-commit.ts'
import {
	credentialSlotPrefixCoversName,
	type SavedPackageRecord,
} from '#worker/package-registry/types.ts'
import { memoizeCredentialEffect } from './credential-effect-cache.ts'
import { loadPublishedCredentialNeeds } from './credential-needs-closure.ts'
import {
	isSecretProviderNeed,
	normalizeSecretProviderNeedId,
	secretProviderSlotExample,
	type CredentialNeed,
} from './credential-needs.ts'
import { packageCarriesCredentialStamp } from './credential-stamp-presence.ts'

export const credentialNeedUndeclaredCode = 'credential_need_undeclared'

/** One credential use to check, in the words of the code that made it. */
export type CredentialNeedReference =
	| { use: 'secret'; name: string; scope: SecretScope | null }
	| { use: 'integration'; name: string }
	| {
			use: 'provider'
			provider: string
			/**
			 * The package the org's binding for `provider` names, filled in by
			 * {@link assertCredentialUsesDeclared}. Null when there is no binding.
			 */
			boundPackage?: string | null
	  }
	| { use: 'key'; key: string }

export class CredentialNeedUndeclaredError extends McpCallerError {
	readonly code = credentialNeedUndeclaredCode
	/** The kody.credentials key to declare. */
	readonly key: string
	/** The message without its leading code. */
	readonly detail: string
	constructor(input: { key: string; message: string }) {
		// The code leads the message so a fetch rejection, which carries only
		// the message, still says which error it is.
		super(`[${credentialNeedUndeclaredCode}] ${input.message}`)
		this.name = 'CredentialNeedUndeclaredError'
		this.key = input.key
		this.detail = input.message
	}
}

type Declarations = ReadonlyArray<CredentialNeed>

type EnforcedPackage =
	| { kind: 'exempt' }
	| {
			kind: 'enforced'
			/** Stamp enforcement applies to the author too. */
			stamped: boolean
			saved: SavedPackageRecord | null
			stored: Effect.Effect<Declarations, unknown>
			fresh: Effect.Effect<Declarations, unknown>
	  }

const enforcementByRequest = new WeakMap<
	RequestContext,
	Map<string, Effect.Effect<EnforcedPackage, unknown>>
>()

/** Package and session buckets are bound to the package by construction. */
function isPackageBoundScope(scope: SecretScope | null) {
	return scope === 'package' || scope === 'session'
}

function referenceKey(reference: CredentialNeedReference) {
	switch (reference.use) {
		case 'secret':
		case 'integration':
			return reference.name
		case 'provider':
			return reference.provider
		case 'key':
			return reference.key
		default: {
			const exhaustive: never = reference
			throw new Error(`Unhandled reference: ${String(exhaustive)}`)
		}
	}
}

/**
 * Declared slot kinds that may fill a use. Null means any kind. An omitted
 * kind fills any use.
 */
function fillingKinds(
	reference: CredentialNeedReference,
): ReadonlyArray<string> | null {
	switch (reference.use) {
		case 'secret':
			// secretJwtSign and {{secret:NAME}} read a secret. Seal leaves an
			// existing kind "signing" slot unchanged (credential(key).sign()
			// uses that kind), so a declared signing key still fills them.
			return ['secret', 'signing']
		case 'provider':
			return ['secret']
		case 'integration':
			return ['oauth']
		case 'key':
			return null
		default: {
			const exhaustive: never = reference
			throw new Error(`Unhandled reference: ${String(exhaustive)}`)
		}
	}
}

/** The declared need that fills `reference`, or null. */
export function findDeclaredNeed(
	reference: CredentialNeedReference,
	declarations: Declarations,
) {
	if (reference.use === 'provider') {
		// A kind "secret-provider" slot names the provider package, which must
		// be the package the org bound for this provider id. An older slot
		// keyed by the provider id still counts.
		const boundPackage = reference.boundPackage ?? null
		return (
			declarations.find((need) =>
				isSecretProviderNeed(need)
					? boundPackage != null && need.package === boundPackage
					: need.key === reference.provider &&
						(need.kind == null || need.kind === 'secret'),
			) ?? null
		)
	}
	const key = referenceKey(reference)
	const kinds = fillingKinds(reference)
	const fills = (need: CredentialNeed) =>
		// Saved-credential uses never resolve through a provider slot.
		!isSecretProviderNeed(need) &&
		(kinds === null || need.kind == null || kinds.includes(need.kind))
	const exact = declarations.find((need) => need.key === key && fills(need))
	if (exact) return exact
	// A `prefix: true` need also covers `<key>-<purpose>` names. Only uses
	// that name a credential match it: `credential(key)` resolves the need's
	// own mapping, so a longer key there would silently read the default
	// account. The longest matching key wins.
	if (reference.use !== 'secret' && reference.use !== 'integration') {
		return null
	}
	let covering: CredentialNeed | null = null
	for (const need of declarations) {
		if (need.prefix !== true || !fills(need)) continue
		if (!credentialSlotPrefixCoversName(need.key, key)) continue
		if (!covering || need.key.length > covering.key.length) covering = need
	}
	return covering
}

export function isCredentialReferenceDeclared(
	reference: CredentialNeedReference,
	declarations: Declarations,
) {
	if (reference.use === 'secret' && isPackageBoundScope(reference.scope)) {
		return true
	}
	return findDeclaredNeed(reference, declarations) !== null
}

function describeUse(reference: CredentialNeedReference) {
	switch (reference.use) {
		case 'secret':
			return `the secret "${reference.name}"`
		case 'integration':
			return `the integration "${reference.name}"`
		case 'provider':
			return `the vault provider "${reference.provider}"`
		case 'key':
			return `the credential key "${reference.key}"`
		default: {
			const exhaustive: never = reference
			throw new Error(`Unhandled reference: ${String(exhaustive)}`)
		}
	}
}

function providerFix(
	reference: Extract<CredentialNeedReference, { use: 'provider' }>,
	declarations: Declarations,
) {
	const declared = declarations
		.filter(isSecretProviderNeed)
		.map((need) => `"${need.package ?? ''}"`)
	const bound = reference.boundPackage
		? `the org binds provider "${reference.provider}" to package "${reference.boundPackage}"`
		: `the org has no binding for provider "${reference.provider}"`
	if (declared.length > 0) {
		return `It declares provider package ${declared.join(', ')}, but ${bound}. Bind the declared package on the secret-providers page, or republish with a kind "secret-provider" slot that names the bound package.`
	}
	return `Add a kody.credentials slot with kind "secret-provider" that names the provider package (the one bound for "${reference.provider}") to its package.json, for example ${secretProviderSlotExample(reference.boundPackage ?? undefined)}, and publish again.`
}

function undeclaredError(
	reference: CredentialNeedReference,
	saved: SavedPackageRecord | null,
	stamped: boolean,
	declarations: Declarations,
) {
	const key = referenceKey(reference)
	const subject = saved ? `Package ${saved.name}` : 'This package'
	const rule = stamped
		? 'A package with a credential stamp may use only the credentials it declares.'
		: 'A package run by anyone but its author may use only the credentials it declares.'
	const fix =
		reference.use === 'provider'
			? providerFix(reference, declarations)
			: `Add "${key}" to kody.credentials in its package.json (with a description) and publish again.${
					reference.use === 'key'
						? ''
						: ' If it names accounts as "<slot>-<purpose>", set prefix: true on that slot instead.'
				}`
	return new CredentialNeedUndeclaredError({
		key,
		message: `${subject} uses ${describeUse(reference)} without declaring it. ${rule} ${fix}`,
	})
}

const isAuthorsOwnPackage = Effect.fn(
	'credential-need-enforcement.isAuthorsOwnPackage',
)(function* (input: {
	env: Env
	request: RequestContext | null
	saved: SavedPackageRecord
}) {
	const person = input.request?.actor
	if (!person || input.saved.isInternetVisible) return false
	const personalOrgId = yield* legacy('loadPersonalOrgIdForPerson', () =>
		loadPersonalOrgIdForPerson(input.env.APP_DB, person.userId, input.request),
	)
	if (input.saved.userId !== personalOrgId) return false
	const unadoptedFork = yield* d1(
		'credential-need-enforcement.isAuthorsOwnPackage.first',
		() =>
			input.env.APP_DB.prepare(
				`SELECT 1 AS fork FROM community_forks
		WHERE forked_package_id = ? AND adopted_at IS NULL
		LIMIT 1`,
			)
				.bind(input.saved.id)
				.first<{ fork: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return !unadoptedFork
})

const loadEnforcedPackage = Effect.fn(
	'credential-need-enforcement.loadEnforcedPackage',
)(function* (input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string
}): Effect.fn.Return<EnforcedPackage, unknown> {
	// Needs are a fact about the package. An imported dependency lives in
	// another org than the run that is using it.
	const saved = yield* legacy('getSavedPackageByIdInAnyOrg', () =>
		getSavedPackageByIdInAnyOrg(input.env.APP_DB, input.packageId),
	)
	const empty = Effect.succeed([])
	const stamped = yield* packageCarriesCredentialStamp(input)
	if (!saved) {
		return {
			kind: 'enforced',
			stamped,
			saved: null,
			stored: empty,
			fresh: empty,
		}
	}
	// Author exemption is the legacy flag path. A stamp replaces it.
	// Remove when: no published package declares `ownerCredentialForVisitors`.
	if (!stamped && (yield* isAuthorsOwnPackage({ ...input, saved }))) {
		return { kind: 'exempt' }
	}
	// Declarations of the commit the app runs, not one held for approval.
	const source = yield* Effect.cached(
		Effect.gen(function* () {
			const row = yield* legacy('getEntitySourceById', () =>
				getEntitySourceById(input.env.APP_DB, saved.sourceId),
			)
			return row ? toUnheldSourceView(row) : null
		}),
	)
	const declarations = (fresh: boolean) =>
		Effect.cached(
			Effect.gen(function* () {
				return yield* loadPublishedCredentialNeeds({
					env: input.env,
					userId: saved.userId,
					sourceId: saved.sourceId,
					source: yield* source,
					fresh,
					request: input.request,
				})
			}),
		)
	return {
		kind: 'enforced',
		stamped,
		saved,
		stored: yield* declarations(false),
		fresh: yield* declarations(true),
	}
})

function enforcedPackageFor(input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string
}) {
	if (!input.request) return loadEnforcedPackage(input)
	let byPackage = enforcementByRequest.get(input.request)
	if (!byPackage) {
		byPackage = new Map()
		enforcementByRequest.set(input.request, byPackage)
	}
	const cacheKey = `${input.orgId}\n${input.packageId}`
	return memoizeCredentialEffect(
		byPackage,
		cacheKey,
		loadEnforcedPackage(input),
	)
}

const flagByRequest = new WeakMap<
	RequestContext,
	Map<string, Effect.Effect<boolean, unknown>>
>()

function isEnforcementOn(env: Env, request: RequestContext | null) {
	// Workers-unit D1 does not apply migrations, so a missing flag table is the
	// registry default (off).
	const load = legacy('isFeatureGloballyEnabled', () =>
		isFeatureGloballyEnabled(env.APP_DB, credentialNeedEnforcementFlagKey),
	).pipe(
		Effect.catch((error) =>
			isMissingFeatureFlagsTable(error)
				? Effect.succeed(false)
				: Effect.fail(error),
		),
	)
	if (!request) return load
	let flags = flagByRequest.get(request)
	if (!flags) {
		flags = new Map()
		flagByRequest.set(request, flags)
	}
	return memoizeCredentialEffect(flags, credentialNeedEnforcementFlagKey, load)
}

/**
 * Whether this package is limited to its declared credentials. A stored
 * credential stamp always limits it. Otherwise the global flag does, and the
 * author's own package stays exempt. Ad hoc code never is.
 */
export const isPackageCredentialUseLimited = Effect.fn(
	'credential-need-enforcement.isPackageCredentialUseLimited',
)(function* (input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string | null
}) {
	if (!input.packageId) return false
	const stamped = yield* packageCarriesCredentialStamp({
		...input,
		packageId: input.packageId,
	})
	if (!stamped && !(yield* isEnforcementOn(input.env, input.request))) {
		return false
	}
	const enforced = yield* enforcedPackageFor({
		...input,
		packageId: input.packageId,
	})
	return enforced.kind === 'enforced'
})

/** Fills `boundPackage` on provider uses from the org's provider bindings. */
const withBoundProviderPackages = Effect.fn(
	'credential-need-enforcement.withBoundProviderPackages',
)(function* (input: {
	env: Env
	orgId: string
	references: ReadonlyArray<CredentialNeedReference>
}): Effect.fn.Return<ReadonlyArray<CredentialNeedReference>, unknown> {
	if (!input.references.some((reference) => reference.use === 'provider')) {
		return input.references
	}
	const byProvider = new Map<string, Effect.Effect<string | null, unknown>>()
	const boundPackage = (provider: string) => {
		const id = normalizeSecretProviderNeedId(provider)
		return memoizeCredentialEffect(
			byProvider,
			id,
			Effect.fn('credential-need-enforcement.boundPackage')(function* () {
				if (!secretProviderIdPattern.test(id)) return null
				const binding = yield* legacy('getSecretProviderBinding', () =>
					getSecretProviderBinding(input.env.APP_DB, {
						userId: input.orgId,
						providerId: id,
					}),
				)
				if (!binding) return null
				const bound = yield* legacy('getSavedPackageByIdInAnyOrg', () =>
					getSavedPackageByIdInAnyOrg(input.env.APP_DB, binding.packageId),
				)
				return bound?.name ?? null
			})(),
		)
	}
	return yield* Effect.forEach(
		input.references,
		(reference) =>
			Effect.gen(function* () {
				return reference.use === 'provider'
					? {
							...reference,
							boundPackage: yield* boundPackage(reference.provider),
						}
					: reference
			}),
		{ concurrency: 'unbounded' },
	)
})

/**
 * Throws {@link CredentialNeedUndeclaredError} for the first use the stamped
 * package does not declare, and returns the declared need that fills each
 * checked use, by key (empty when the package is not limited). A use the
 * stored closure misses is checked again against a closure recomputed from the
 * package's imports, so a dependency that declared a need after this package
 * published still counts. Imports resolve only within the package's org, and
 * a dependency gains a need only through its owner's approval pause.
 */
export const assertCredentialUsesDeclared = Effect.fn(
	'credential-need-enforcement.assertCredentialUsesDeclared',
)(function* (input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string | null
	references: ReadonlyArray<CredentialNeedReference>
}): Effect.fn.Return<ReadonlyMap<string, CredentialNeed>, unknown> {
	const declared = new Map<string, CredentialNeed>()
	if (!input.packageId || input.references.length === 0) return declared
	const stamped = yield* packageCarriesCredentialStamp({
		...input,
		packageId: input.packageId,
	})
	if (!stamped && !(yield* isEnforcementOn(input.env, input.request))) {
		return declared
	}
	const enforced = yield* enforcedPackageFor({
		env: input.env,
		request: input.request,
		orgId: input.orgId,
		packageId: input.packageId,
	})
	if (enforced.kind === 'exempt') return declared
	const references = yield* withBoundProviderPackages({
		env: input.env,
		orgId: input.orgId,
		references: input.references,
	})
	const record = (
		reference: CredentialNeedReference,
		declarations: Declarations,
	) => {
		const need = findDeclaredNeed(reference, declarations)
		if (need) declared.set(referenceKey(reference), need)
		return isCredentialReferenceDeclared(reference, declarations)
	}
	const stored = yield* enforced.stored
	const missing = references.filter((reference) => !record(reference, stored))
	if (missing.length === 0) return declared
	const fresh = yield* enforced.fresh
	const undeclared = missing.find((reference) => !record(reference, fresh))
	if (undeclared) {
		return yield* Effect.fail(
			undeclaredError(undeclared, enforced.saved, enforced.stamped, fresh),
		)
	}
	return declared
})
