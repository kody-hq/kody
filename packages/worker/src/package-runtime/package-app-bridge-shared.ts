import { AsyncLocalStorage } from 'node:async_hooks'
import { restoreMcpCallerError } from '#worker/errors/caller-error.ts'
import type { RuntimeCallError } from '@kody-internal/shared/runtime-call-error.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import type { PackageAppVisitorNeed } from '#worker/package-registry/types.ts'
import type { FetchGatewayProps } from '#worker/fetch-gateway-props.ts'
import type { PackagePreviewRuntimeIdentity } from '#worker/package-previews/runtime-identity.ts'
import type { SealedPackagePreviewMocks } from '#worker/package-previews/mock-outbound.ts'
import type { CredentialNeed } from '#worker/credentials/credential-needs.ts'
import type { ExecutionSecretRedactor } from '#worker/secrets/execution-secret-redactor.ts'
import type { RunRecordLogInput } from '#worker/run-records/types.ts'
import type { PackageAppVisitAudience } from './package-app-visit-ticket.ts'
import { isPackagePreviewRunnable } from '#worker/package-previews/prod-review.ts'
import { getActivePackagePreview } from '#worker/package-previews/repo.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { PackageAppSiteAccessDeniedError } from '#mcp/capabilities/triggered-site-access.ts'
import { resolveDisplayName } from '#worker/identity/username.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type PackageAppRuntimeBridgeProps = {
	baseUrl: string
	anonymousPreviewShare?: boolean
	preview?: PackagePreviewRuntimeIdentity
	previewMocks?: SealedPackagePreviewMocks
	previewMockIntegrationApiBaseUrls?: Readonly<Record<string, string>>
	previewCredentialNeeds?: ReadonlyArray<CredentialNeed>
	/** The org that owns the app. */
	userId: OwnerId
	orgSlug: string | null
	/**
	 * Rematerialized per request, never cached on the template. A call that
	 * passes a visit ticket uses the ticket instead of this field.
	 */
	visitor: RuntimePackageAppVisitor | null
	email: string
	displayName: string
	packageId: string
	/** The app of the package this worker serves (`default` when absent). */
	appId?: string
	kodyId: string
	sourceId: string
	publishedCommit: string | null
	packageStorageGrantIds: Array<string>
	/**
	 * Granted buckets this app version may only read: its recorded app grant
	 * holds `package:read` without `package:write` (the app entry graph only
	 * uses `readOnlyPackageStorage()`). Every write to them is rejected, from
	 * any handle.
	 */
	readOnlyPackageStorageIds?: Array<string>
	/**
	 * Request-scoped credential-client binding shared with KodyFetchGateway.
	 * Minted per request, never stored on the cached template.
	 */
	credentialClientBinding: string
	/** Per-run HMAC key for package-scoped secret placeholders (GHSA-5fv3). */
	packageSecretRefKey: string
	/**
	 * Per-build capability held only in the app wrapper's module scope
	 * (GHSA-5fv3). `packageBoundCall` / `packageBoundFetch` act as a granted
	 * package only when called with it; package code cannot read it.
	 */
	packageBindingToken: string
	/** Gateway props for per-package bound fetches (`boundPackageId` added per call). */
	gatewayProps: FetchGatewayProps | null
	/**
	 * This request's visit ticket, when rematerialized. The wrapper still
	 * passes the ticket on every bound call so a warm isolate cannot reuse
	 * another visitor's ticket.
	 */
	visitTicket?: string | null
	/** Audience used to verify a visit ticket on this app and commit. */
	visitAudience?: PackageAppVisitAudience | null
	/**
	 * `kody.app.capabilities`: the only Kody capabilities that run as the
	 * app's runs-as person.
	 */
	declaredCapabilities: Array<string>
	/**
	 * Capabilities this published commit may call without declaring them
	 * (`package_app_capability_allowances`). Never carries to a new publish.
	 */
	capabilityAllowance?: Array<string>
	/** The app's package.json name and version, for not-declared errors. */
	appPackage?: { name: string; version: string | null }
	/**
	 * Imported package names by saved-package UUID (bundle metadata), so a
	 * not-declared error can name the package that made the call.
	 */
	dependencyPackageNames?: Record<string, string>
	/** `kody.app.visitorNeeds`, by key: each is its own consent scope. */
	visitorNeeds: Record<string, PackageAppVisitorNeed>
}

export function redactRunRecordLogs(
	logs: Array<RunRecordLogInput> | undefined,
	secretRedactor: ExecutionSecretRedactor,
): Array<RunRecordLogInput> | undefined {
	if (!logs) return logs
	return logs.map((entry) => {
		if (typeof entry === 'string') {
			return secretRedactor.redactLogMessage(entry)
		}
		return {
			...entry,
			message: secretRedactor.redactLogMessage(entry.message),
		}
	})
}

export function redactRunRecordError(
	error: unknown,
	secretRedactor: ExecutionSecretRedactor,
): unknown {
	if (error === undefined) return undefined
	return secretRedactor.redactUnknown(error)
}

export type AppStorageInput = {
	storageId: string
	visitTicket?: string | null
}

/**
 * `kody dev` is a true mock: every package secret is a placeholder and the
 * secret store is never read, so no real value can reach a local app or its
 * outbound requests. Third-party calls go to the mock server instead.
 */
export function isKodyDevMockSecrets(env: Env) {
	return env.KODY_DEV_MOCK_SECRETS?.trim() === 'true'
}

export function buildKodyDevMockSecret(alias: string) {
	return `kody-dev-mock-secret:${alias.trim()}`
}

export type PackageAppStorageTiming = {
	bridgeToDoMs: number
	doReadMs: number
}
export const packageAppStorageTiming = new AsyncLocalStorage<{
	timing?: PackageAppStorageTiming
}>()
export const packageAppLimiterTiming = new AsyncLocalStorage<{
	lease?: 'hit' | 'miss'
}>()

/**
 * A refusal of the app's hidden publisher profile, which its owner can fix.
 * Through a profile, a missing permission means the publisher lost it.
 */
export function isProfileDenial(error: unknown, profileBacked: boolean) {
	if (error instanceof Error && remoteProfileDenials.has(error)) return true
	if (error instanceof PackageAppSiteAccessDeniedError) return true
	if (!(error instanceof AuthorizationError)) return false
	if (error.code === 'profile_grant' || error.code === 'profile_inactive') {
		return true
	}
	return profileBacked && error.code === 'missing_permission'
}

const remoteProfileDenials = new WeakSet<Error>()

export function unwrapPackageAppCapabilityResult<T>(
	result:
		| { ok: true; value: T }
		| {
				ok: false
				error: unknown
				profileDenied: boolean
				callerError?: RuntimeCallError
		  },
): T {
	if (result.ok) return result.value
	const error = result.callerError
		? restoreMcpCallerError(result.callerError)
		: result.error
	if (result.profileDenied && error instanceof Error)
		remoteProfileDenials.add(error)
	throw error
}

/** A credential client result refused because the app's profile lacks it. */
export function isProfileDeniedCredentialResult(result: unknown) {
	if (!result || typeof result !== 'object' || !('ok' in result)) return false
	if (result.ok !== false || !('error' in result)) return false
	const error = result.error
	return (
		error !== null &&
		typeof error === 'object' &&
		'profileDenied' in error &&
		error.profileDenied === true
	)
}

/**
 * The visitor a package app acts as. An anonymous visitor (no request
 * context) is null; `servingUsername` then names the owning org's slug.
 */
/** The visitor's own account row, for their identity in a visit. */
export async function loadPackageAppVisitorPerson(
	db: D1Database,
	visitor: RuntimePackageAppVisitor,
) {
	const row = await db
		.prepare(
			`SELECT email, username, display_name, personal_org_id FROM users
			 WHERE stable_user_id = ?
			   AND suspended_at IS NULL
			   AND deleting_at IS NULL${andLiveDeletedAtSql()}
			 LIMIT 1`,
		)
		.bind(visitor.userId)
		.first<{
			email: string | null
			username: string
			display_name: string | null
			personal_org_id: string | null
		}>()
	if (!row) return null
	return {
		email: row.email?.trim() || null,
		displayName:
			row.display_name?.trim() ||
			resolveDisplayName({ email: row.email ?? '', username: row.username }),
		personalOrgId: row.personal_org_id?.trim() || null,
	}
}

export async function requirePackageAppPreview(input: {
	env: Env
	userId: OwnerId
	savedPackage: {
		id: string
		sourceId: string
		publishedCommit: string | null
	}
	preview: PackagePreviewRuntimeIdentity
}) {
	const row = await getActivePackagePreview({
		db: input.env.APP_DB,
		id: input.preview.id,
	})
	if (
		!row ||
		row.target !== (input.preview.target ?? 'mock') ||
		row.org_id !== input.userId ||
		row.source_package_id !== input.savedPackage.id ||
		row.source_id !== input.savedPackage.sourceId ||
		row.source_commit !== input.savedPackage.publishedCommit ||
		row.artifact_digest !== input.preview.artifactDigest ||
		!(await isPackagePreviewRunnable(input.env, row))
	) {
		throw new Error('Preview runtime is unavailable.')
	}
}
