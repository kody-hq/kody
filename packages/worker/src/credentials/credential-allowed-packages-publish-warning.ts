/**
 * Non-blocking publish/save warnings when a package declares a need whose name matches a user-scope
 * Key and that Key's allowed-packages list is
 * non-empty and does not include this package.
 *
 * Kody denies those uses at runtime for every package, including
 * self-authored and adopted ones (see `assertPackageCanAccessResolvedSecret`,
 * issue #4129), so the warning tells the owner how to approve or move the use
 * before it fails.
 *
 * Does not change fill, access, publish, or save behavior.
 */
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	type PackageCredentialSlotKind,
	type PackageCredentialSlot,
	credentialSlotPrefixCoversName,
	packageCredentialSlotKindValues,
} from '#worker/package-registry/types.ts'
import {
	getSavedPackageById,
	listSavedPackagesByIds,
} from '#worker/package-registry/repo.ts'
import { buildSecretPackageApprovalUrl } from '#worker/secrets/package-approval-url.ts'
import { resolveSecretPageOrgSlug } from '#worker/secrets/package-access.ts'
import { findSecret, listSecrets } from '#worker/secrets/service.ts'
import { normalizeRepoWorkspacePath } from '#worker/repo/manifest.ts'

type AllowedPackagesListEntry =
	| { kind: 'package'; id: string; displayName: string }
	| { kind: 'not-a-package-id'; value: string }

export type CredentialAllowedPackagesPublishWarning = {
	credentialName: string
	allowedEntries: Array<AllowedPackagesListEntry>
	packageDisplayName: string
	approvalUrl: string
}

const packageCredentialKinds: ReadonlySet<string> = new Set(
	packageCredentialSlotKindValues,
)

/**
 * Pure message for one mismatched credential. Never includes credential values.
 */
function formatCredentialAllowedPackagesPublishWarning(
	input: CredentialAllowedPackagesPublishWarning,
): string {
	const allowedList = formatAllowedPackagesList(input.allowedEntries)
	return `Credential "${input.credentialName}" is allowed only for ${allowedList}, not ${input.packageDisplayName}, so Kody denies ${input.packageDisplayName} when it uses this credential, whether it runs on its own, through another package, or in a one-off execute run. To allow it, approve: ${input.approvalUrl}. Or move this credential use into a package that is already allowed.`
}

function formatAllowedPackagesList(
	entries: ReadonlyArray<AllowedPackagesListEntry>,
): string {
	if (entries.length === 0) return '(empty list)'
	return entries
		.map((entry) => {
			switch (entry.kind) {
				case 'package':
					return entry.displayName
				case 'not-a-package-id':
					return `${entry.value} (not a package id; fix the list)`
				default: {
					const exhaustive: never = entry
					throw new Error(`Unhandled allowed list entry: ${String(exhaustive)}`)
				}
			}
		})
		.join(', ')
}

function formatCredentialAllowedPackagesPublishWarnings(
	warnings: ReadonlyArray<CredentialAllowedPackagesPublishWarning>,
): string | null {
	if (warnings.length === 0) return null
	return warnings
		.map(formatCredentialAllowedPackagesPublishWarning)
		.join('\n\n')
}

function resolveAllowedPackagesListEntries(input: {
	allowedPackages: ReadonlyArray<string>
	packagesById: ReadonlyMap<
		string,
		{ id: string; name: string; kodyId: string }
	>
}): Array<AllowedPackagesListEntry> {
	return input.allowedPackages.map((value) => {
		const saved = input.packagesById.get(value)
		if (saved) {
			return {
				kind: 'package' as const,
				id: saved.id,
				displayName: saved.name || saved.kodyId || saved.id,
			}
		}
		return { kind: 'not-a-package-id' as const, value }
	})
}

/**
 * Non-blocking publish/save notice for declared needs matching Keys whose
 * allowed-packages list excludes this package. Null when there is nothing to warn
 * about (empty list, package already allowed, or no matching declared Keys).
 */
export async function buildCredentialAllowedPackagesPublishWarningNotice(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	baseUrl: string
	userId: OwnerId
	orgSlug?: string | null
	packageId: string
	packageDisplayName: string
	kodyId: string
	files: Record<string, string>
	sourceRoot?: string | null
	slots?: Record<string, PackageCredentialSlot> | undefined
}): Promise<string | null> {
	try {
		const warnings = await buildCredentialAllowedPackagesPublishWarnings(input)
		return formatCredentialAllowedPackagesPublishWarnings(warnings)
	} catch (error) {
		reportHandledError(
			'build-credential-allowed-packages-publish-warning-notice',
			error,
		)
		// Non-blocking: any warning failure leaves the save/publish result unchanged.
		return null
	}
}

/**
 * Resolve the saved package then build the notice. Lookup
 * failures leave the notice unevaluated (undefined), unlike an evaluated
 * result with no warning (null).
 */
export async function loadCredentialAllowedPackagesPublishWarningNotice(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	baseUrl: string
	userId: OwnerId
	orgSlug?: string | null
	packageId: string
	files: Record<string, string>
	sourceRoot?: string | null
	slots?: Record<string, PackageCredentialSlot> | undefined
}): Promise<string | null | undefined> {
	try {
		const savedPackage = await getSavedPackageById(input.env.APP_DB, {
			userId: input.userId,
			packageId: input.packageId,
		})
		if (!savedPackage) return undefined
		const warnings = await evaluateCredentialAllowedPackagesPublishWarnings({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			orgSlug: input.orgSlug,
			packageId: savedPackage.id,
			packageDisplayName: savedPackage.name,
			kodyId: savedPackage.kodyId,
			files: input.files,
			sourceRoot: input.sourceRoot,
			slots: input.slots,
		})
		if (warnings === undefined) return undefined
		return formatCredentialAllowedPackagesPublishWarnings(warnings)
	} catch (error) {
		reportHandledError(
			'load-credential-allowed-packages-publish-warning-notice',
			error,
		)
		return undefined
	}
}

/**
 * Scope a repo-rooted file map to the package source root.
 *
 * Contract: pass `sourceRoot` only when `files` is keyed from the repo root.
 * With a non-empty root this returns only paths under `root/` (stripped), or
 * `{}` when none match — never falls back to the unscoped map. Already
 * package-relative trees must omit `sourceRoot` (same as
 * `package-relative files` without a root).
 */
export function filesForPackageSourceRoot(
	files: Record<string, string>,
	sourceRoot?: string | null,
): Record<string, string> {
	const root = normalizeRepoWorkspacePath(sourceRoot ?? '')
		.replace(/^(?:\.\/)+/, '')
		.replace(/\/+$/, '')
	if (!root || root === '.') return files
	return Object.fromEntries(
		Object.entries(files)
			.filter(([path]) => path.startsWith(`${root}/`))
			.map(([path, content]) => [path.slice(root.length + 1), content]),
	)
}

type CredentialAllowedPackagesPublishWarningsInput = {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	baseUrl: string
	userId: OwnerId
	orgSlug?: string | null
	packageId: string
	packageDisplayName: string
	kodyId: string
	files: Record<string, string>
	sourceRoot?: string | null
	slots?: Record<string, PackageCredentialSlot> | undefined
}

export async function buildCredentialAllowedPackagesPublishWarnings(
	input: CredentialAllowedPackagesPublishWarningsInput,
): Promise<Array<CredentialAllowedPackagesPublishWarning>> {
	try {
		return (await evaluateCredentialAllowedPackagesPublishWarnings(input)) ?? []
	} catch (error) {
		reportHandledError(
			'build-credential-allowed-packages-publish-warnings',
			error,
		)
		return []
	}
}

async function evaluateCredentialAllowedPackagesPublishWarnings(
	input: CredentialAllowedPackagesPublishWarningsInput,
): Promise<Array<CredentialAllowedPackagesPublishWarning> | undefined> {
	const scopedFiles = filesForPackageSourceRoot(input.files, input.sourceRoot)
	const slots =
		input.slots ?? readDeclaredCredentialSlots(scopedFiles['package.json'])
	const secretSlots = Object.entries(slots ?? {}).filter(
		([, slot]) => slot.kind == null || slot.kind === 'secret',
	)
	if (secretSlots.length === 0) return []

	const storageContext = {
		sessionId: null,
		appId: null,
		packageId: input.packageId,
		storageId: null,
	}
	const secretNames = new Set(secretSlots.map(([name]) => name))
	const prefixes = secretSlots
		.filter(([, slot]) => slot.prefix === true)
		.map(([name]) => name)
	if (prefixes.length > 0) {
		const keys = await listSecrets({
			env: input.env,
			userId: input.userId,
			scope: 'user',
			storageContext,
		})
		for (const { name, kind } of keys) {
			if (
				(kind == null || kind === 'secret') &&
				prefixes.some((prefix) => credentialSlotPrefixCoversName(prefix, name))
			) {
				secretNames.add(name)
			}
		}
	}
	const mismatched: Array<{
		name: string
		allowedPackages: Array<string>
	}> = []
	for (const name of secretNames) {
		const found = await findSecret({
			env: input.env,
			userId: input.userId,
			name,
			scope: 'user',
			storageContext,
		})
		if (!found.found || found.scope !== 'user') continue
		if (found.allowedPackages.length === 0) continue
		if (found.allowedPackages.includes(input.packageId)) continue
		mismatched.push({ name, allowedPackages: found.allowedPackages })
	}
	if (mismatched.length === 0) return []

	const allowedIds = [
		...new Set(mismatched.flatMap((entry) => entry.allowedPackages)),
	]
	const packages = await listSavedPackagesByIds(input.env.APP_DB, {
		userId: input.userId,
		packageIds: allowedIds,
	})
	const packagesById = new Map(
		packages.map((saved) => [
			saved.id,
			{ id: saved.id, name: saved.name, kodyId: saved.kodyId },
		]),
	)

	const orgSlug = await resolveSecretPageOrgSlug({
		db: input.env.APP_DB,
		userId: input.userId,
		orgSlug: input.orgSlug,
	})
	if (!orgSlug) return undefined

	return mismatched.map((entry) => ({
		credentialName: entry.name,
		allowedEntries: resolveAllowedPackagesListEntries({
			allowedPackages: entry.allowedPackages,
			packagesById,
		}),
		packageDisplayName: input.packageDisplayName,
		approvalUrl: buildSecretPackageApprovalUrl({
			baseUrl: input.baseUrl,
			orgSlug,
			name: entry.name,
			scope: 'user',
			packageId: input.packageId,
			kodyId: input.kodyId,
			storageContext,
		}),
	}))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value)
}

function isPackageCredentialKind(
	value: string,
): value is PackageCredentialSlotKind {
	return packageCredentialKinds.has(value)
}

function readDeclaredCredentialSlots(
	manifestSource: string | undefined,
): Record<string, PackageCredentialSlot> | undefined {
	if (manifestSource == null) return undefined
	let parsed: unknown
	try {
		parsed = JSON.parse(manifestSource)
	} catch {
		return undefined
	}
	if (!isPlainObject(parsed) || !isPlainObject(parsed.kody)) return undefined
	const credentials = parsed.kody.credentials
	if (!isPlainObject(credentials)) return undefined
	const slots: Record<string, PackageCredentialSlot> = {}
	for (const [name, slot] of Object.entries(credentials)) {
		const declared = credentialSlotFromManifest(slot)
		if (declared) slots[name] = declared
	}
	return Object.keys(slots).length > 0 ? slots : undefined
}

function credentialSlotFromManifest(
	slot: unknown,
): PackageCredentialSlot | null {
	if (!isPlainObject(slot)) return null
	const description =
		typeof slot.description === 'string' && slot.description.trim().length > 0
			? slot.description
			: null
	if (description == null) return null
	const declared: PackageCredentialSlot = { description }
	if (typeof slot.kind === 'string') {
		if (!isPackageCredentialKind(slot.kind)) return null
		declared.kind = slot.kind
	}
	if (typeof slot.provider === 'string' && slot.provider.trim().length > 0) {
		declared.provider = slot.provider
	}
	if (typeof slot.multiple === 'boolean') declared.multiple = slot.multiple
	if (slot.prefix === true) declared.prefix = true
	return declared
}
