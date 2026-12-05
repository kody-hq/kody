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
import { loadPublishedCredentialNeeds } from './credential-needs-closure.ts'
import {
	isSecretProviderNeed,
	normalizeSecretProviderNeedId,
	secretProviderSlotExample,
	type CredentialNeed,
} from './credential-needs.ts'
import {
	orgRequiresCredentialDeclarations,
	packageCarriesCredentialStamp,
} from './credential-stamp-presence.ts'
import { pendingCredentialApprovalUrl } from './pending-credential-approval-url.ts'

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
	readonly approvalUrl?: string
	constructor(input: { key: string; message: string; approvalUrl?: string }) {
		// The code leads the message so a fetch rejection, which carries only
		// the message, still says which error it is.
		super(
			`[${credentialNeedUndeclaredCode}] ${input.message}${input.approvalUrl ? ` Review the pending change at ${input.approvalUrl}.` : ''}`,
		)
		this.name = 'CredentialNeedUndeclaredError'
		this.key = input.key
		this.detail = input.message
		this.approvalUrl = input.approvalUrl
	}
}

type Declarations = ReadonlyArray<CredentialNeed>

type EnforcedPackage =
	| { kind: 'exempt' }
	| {
			kind: 'enforced'
			mode: DeclarationMode
			saved: SavedPackageRecord | null
			stored: () => Promise<Declarations>
			fresh: () => Promise<Declarations>
	  }

const enforcementByRequest = new WeakMap<
	RequestContext,
	Map<string, Promise<EnforcedPackage>>
>()
const flagByRequest = new WeakMap<RequestContext, Promise<boolean>>()

type DeclarationMode = 'activated' | 'stamped' | 'legacy'

function memo<T>(load: () => Promise<T>) {
	let promise: Promise<T> | null = null
	return () => (promise ??= load())
}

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
	mode: DeclarationMode,
	declarations: Declarations,
	approvalUrl?: string,
) {
	const key = referenceKey(reference)
	const subject = saved ? `Package ${saved.name}` : 'This package'
	const rule =
		mode === 'activated'
			? 'Packages in this org may use only the credentials they declare.'
			: mode === 'stamped'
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
		approvalUrl,
	})
}

async function isAuthorsOwnPackage(input: {
	env: Env
	request: RequestContext | null
	saved: SavedPackageRecord
}) {
	const person = input.request?.actor
	if (!person || input.saved.isInternetVisible) return false
	const personalOrgId = await loadPersonalOrgIdForPerson(
		input.env.APP_DB,
		person.userId,
		input.request,
	)
	if (input.saved.userId !== personalOrgId) return false
	const unadoptedFork = await input.env.APP_DB.prepare(
		`SELECT 1 AS fork FROM community_forks
		WHERE forked_package_id = ? AND adopted_at IS NULL
		LIMIT 1`,
	)
		.bind(input.saved.id)
		.first<{ fork: number }>()
	return !unadoptedFork
}

async function loadEnforcedPackage(input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string
	mode: DeclarationMode
}): Promise<EnforcedPackage> {
	// Needs are a fact about the package. An imported dependency lives in
	// another org than the run that is using it.
	const saved = await getSavedPackageByIdInAnyOrg(
		input.env.APP_DB,
		input.packageId,
	)
	const empty = async (): Promise<Declarations> => []
	const { mode } = input
	if (!saved) {
		return {
			kind: 'enforced',
			mode,
			saved: null,
			stored: empty,
			fresh: empty,
		}
	}
	// Author exemption is the legacy flag path. A stamp replaces it.
	// Remove when: no published package declares `ownerCredentialForVisitors`.
	if (mode === 'legacy' && (await isAuthorsOwnPackage({ ...input, saved }))) {
		return { kind: 'exempt' }
	}
	// Declarations of the commit the app runs, not one held for approval.
	const source = memo(async () => {
		const row = await getEntitySourceById(input.env.APP_DB, saved.sourceId)
		return row ? toUnheldSourceView(row) : null
	})
	const declarations = (fresh: boolean) =>
		memo(async () =>
			loadPublishedCredentialNeeds({
				env: input.env,
				userId: saved.userId,
				sourceId: saved.sourceId,
				source: await source(),
				fresh,
				request: input.request,
			}),
		)
	return {
		kind: 'enforced',
		mode,
		saved,
		stored: declarations(false),
		fresh: declarations(true),
	}
}

function enforcedPackageFor(input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string
	mode: DeclarationMode
}) {
	if (!input.request) return loadEnforcedPackage(input)
	let byPackage = enforcementByRequest.get(input.request)
	if (!byPackage) {
		byPackage = new Map()
		enforcementByRequest.set(input.request, byPackage)
	}
	const cacheKey = `${input.orgId}\n${input.packageId}`
	let loaded = byPackage.get(cacheKey)
	if (!loaded) {
		loaded = loadEnforcedPackage(input).catch((error: unknown) => {
			byPackage.delete(cacheKey)
			throw error
		})
		byPackage.set(cacheKey, loaded)
	}
	return loaded
}

async function declarationMode(input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string
}): Promise<DeclarationMode> {
	if (await orgRequiresCredentialDeclarations(input)) return 'activated'
	return (await packageCarriesCredentialStamp(input)) ? 'stamped' : 'legacy'
}

function isEnforcementOn(env: Env, request: RequestContext | null) {
	// Workers-unit D1 does not apply migrations, so a missing flag table is the
	// registry default (off).
	const load = () =>
		isFeatureGloballyEnabled(
			env.APP_DB,
			credentialNeedEnforcementFlagKey,
		).catch((error: unknown) => {
			if (isMissingFeatureFlagsTable(error)) return false
			throw error
		})
	if (!request) return load()
	let enabled = flagByRequest.get(request)
	if (!enabled) {
		enabled = load().catch((error: unknown) => {
			flagByRequest.delete(request)
			throw error
		})
		flagByRequest.set(request, enabled)
	}
	return enabled
}

/**
 * Activated orgs always limit packages to declared credentials. Legacy orgs
 * use the package stamp, then the global flag with its author exemption.
 * Ad hoc code is not limited by package declarations.
 * Remove when: unified permission coverage reports legacy: 0. Keep activated declaration checks.
 */
export async function isPackageCredentialUseLimited(input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string | null
}) {
	if (!input.packageId) return false
	const mode = await declarationMode({
		...input,
		packageId: input.packageId,
	})
	if (mode === 'legacy' && !(await isEnforcementOn(input.env, input.request))) {
		return false
	}
	const enforced = await enforcedPackageFor({
		...input,
		packageId: input.packageId,
		mode,
	})
	return enforced.kind === 'enforced'
}

/** Fills `boundPackage` on provider uses from the org's provider bindings. */
async function withBoundProviderPackages(input: {
	env: Env
	orgId: string
	references: ReadonlyArray<CredentialNeedReference>
}): Promise<ReadonlyArray<CredentialNeedReference>> {
	if (!input.references.some((reference) => reference.use === 'provider')) {
		return input.references
	}
	const byProvider = new Map<string, Promise<string | null>>()
	const boundPackage = (provider: string) => {
		const id = normalizeSecretProviderNeedId(provider)
		let loaded = byProvider.get(id)
		if (!loaded) {
			loaded = (async () => {
				if (!secretProviderIdPattern.test(id)) return null
				const binding = await getSecretProviderBinding(input.env.APP_DB, {
					userId: input.orgId,
					providerId: id,
				})
				if (!binding) return null
				const bound = await getSavedPackageByIdInAnyOrg(
					input.env.APP_DB,
					binding.packageId,
				)
				return bound?.name ?? null
			})()
			byProvider.set(id, loaded)
		}
		return loaded
	}
	return Promise.all(
		input.references.map(async (reference) =>
			reference.use === 'provider'
				? { ...reference, boundPackage: await boundPackage(reference.provider) }
				: reference,
		),
	)
}

/**
 * Throws {@link CredentialNeedUndeclaredError} for the first use the stamped
 * package does not declare, and returns the declared need that fills each
 * checked use, by key (empty when the package is not limited). A use the
 * stored closure misses is checked again against a closure recomputed from the
 * package's imports, so a dependency that declared a need after this package
 * published still counts. Imports resolve only within the package's org, and
 * a dependency gains a need only through its owner's approval pause.
 */
export async function assertCredentialUsesDeclared(input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string | null
	references: ReadonlyArray<CredentialNeedReference>
}): Promise<ReadonlyMap<string, CredentialNeed>> {
	const declared = new Map<string, CredentialNeed>()
	if (!input.packageId || input.references.length === 0) return declared
	const mode = await declarationMode({
		...input,
		packageId: input.packageId,
	})
	if (mode === 'legacy' && !(await isEnforcementOn(input.env, input.request))) {
		return declared
	}
	const enforced = await enforcedPackageFor({
		env: input.env,
		request: input.request,
		orgId: input.orgId,
		packageId: input.packageId,
		mode,
	})
	if (enforced.kind === 'exempt') return declared
	const references = await withBoundProviderPackages({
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
	const stored = await enforced.stored()
	const missing = references.filter((reference) => !record(reference, stored))
	if (missing.length === 0) return declared
	const fresh = await enforced.fresh()
	const undeclared = missing.find((reference) => !record(reference, fresh))
	if (undeclared) {
		const approvalUrl = await pendingCredentialApprovalUrl({
			env: input.env,
			saved: enforced.saved,
		})
		throw undeclaredError(
			undeclared,
			enforced.saved,
			enforced.mode,
			fresh,
			approvalUrl,
		)
	}
	return declared
}
