import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { parseStoredPlanName } from '#universal/plans.ts'
import { resolvePlanOverlay } from '#universal/second-agent-standard-gift.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	CloudflareCustomHostnamesClient,
	isCloudflareCustomHostnameGone,
	type CloudflareCustomHostnameResult,
	type CustomHostnameDnsRecord,
	type CustomHostnameSslMethod,
} from '#worker/package-app-custom-hostnames/cloudflare-custom-hostnames-client.ts'
import { checkRateLimit, releaseRateLimit } from '#worker/app/rate-limit.ts'
import {
	countOrgCustomHostnames,
	listOrgCustomHostnameRows,
	orgOwnsPackageIncludingDeleted,
} from '#worker/package-app-custom-hostnames/count-org.ts'
import {
	packageAppCustomHostnameAddRateLimit,
	packageAppCustomHostnameAddRateLimitKey,
	packageAppCustomHostnameMaxPerOrg,
} from '#worker/package-app-custom-hostnames/limits.ts'
import { packageAppCustomDomainsCnameTargetFromBaseUrl } from '#worker/package-app-custom-hostnames/cname-target.ts'
import { invalidateCachedPackageAppCustomHostname } from '#worker/package-app-custom-hostnames/lookup-cache.ts'
import { buildPackageAppCustomHostnameSetup } from '#worker/package-app-custom-hostnames/setup-instructions.ts'
import {
	isKodyReservedCustomHostname,
	listKodyRegistrableDomains,
} from '#worker/app-base-url.ts'
import {
	describePackageAppCustomDomainStatus,
	isPackageAppCustomDomainFailedStatus,
	type PackageAppCustomDomainRecordView,
	type PackageAppCustomDomainStatus,
	type PackageAppCustomDomainView,
} from '#universal/package-app-custom-domain-status.ts'
import { notifyOwnersOfCustomHostnameStatus } from '#worker/package-app-custom-hostnames/status-notice.ts'
import {
	isPackageAppCustomHostnameVerified,
	normalizeCustomHostname,
} from '#worker/package-app-custom-hostnames/lookup.ts'
import type {
	PackageAppCustomHostnameBindingKind,
	PackageAppCustomHostnameDnsRecord,
	PackageAppCustomHostnameRow,
} from '#worker/package-app-custom-hostnames/types.ts'

export class PackageAppCustomHostnameError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PackageAppCustomHostnameError'
	}
}

export type PackageAppCustomHostnameVerification = {
	ownership_verification: CustomHostnameDnsRecord | null
	ssl_validation_records: Array<CustomHostnameDnsRecord>
}

export type PackageAppCustomHostnamePublic = {
	id: string
	hostname: string
	binding_kind: PackageAppCustomHostnameBindingKind
	package_id: string | null
	org_id: string | null
	hostname_status: string
	ssl_status: string
	verified_at: string | null
	dns_missing_since: string | null
	verification: PackageAppCustomHostnameVerification
	/** pending / active / needs_attention with a plain-language reason. */
	status: PackageAppCustomDomainStatus
	needs_attention_at: string | null
	created_at: string
	updated_at: string
}

export type PackageAppCustomHostnameDnsHint = {
	type: 'CNAME'
	name: string
	target: string | null
}

type CustomHostnameRowSql = {
	id: string
	hostname: string
	binding_kind: string
	package_id: string | null
	org_id: string | null
	cloudflare_hostname_id: string | null
	cloudflare_zone_id: string | null
	hostname_status: string
	ssl_status: string
	verified_at: string | null
	dns_missing_since: string | null
	ownership_verification_json: string | null
	ssl_validation_records_json: string | null
	verification_errors_json?: string | null
	check_window_started_at?: string | null
	needs_attention_at?: string | null
	created_by_user_id: string | null
	created_at: string
	updated_at: string
}

function parseDnsRecord(
	value: unknown,
): PackageAppCustomHostnameDnsRecord | null {
	if (!value || typeof value !== 'object') return null
	const record = value as {
		type?: unknown
		name?: unknown
		value?: unknown
	}
	if (
		typeof record.type !== 'string' ||
		typeof record.name !== 'string' ||
		typeof record.value !== 'string'
	) {
		return null
	}
	return { type: record.type, name: record.name, value: record.value }
}

const decodeJsonUnknown = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Unknown),
)

function parseOwnershipVerificationJson(
	raw: string | null,
): PackageAppCustomHostnameDnsRecord | null {
	if (!raw?.trim()) return null
	const parsed = decodeJsonUnknown(raw)
	return Option.isSome(parsed) ? parseDnsRecord(parsed.value) : null
}

function parseSslValidationRecordsJson(
	raw: string | null,
): Array<PackageAppCustomHostnameDnsRecord> {
	if (!raw?.trim()) return []
	const parsed = decodeJsonUnknown(raw)
	if (Option.isNone(parsed) || !Array.isArray(parsed.value)) return []
	return parsed.value
		.map((entry) => parseDnsRecord(entry))
		.filter((entry): entry is PackageAppCustomHostnameDnsRecord =>
			Boolean(entry),
		)
}

function parseVerificationErrorsJson(raw: string | null | undefined) {
	if (!raw?.trim()) return []
	const parsed = decodeJsonUnknown(raw)
	if (Option.isNone(parsed) || !Array.isArray(parsed.value)) return []
	return parsed.value.filter(
		(entry): entry is string =>
			typeof entry === 'string' && entry.trim().length > 0,
	)
}

export function serializeVerificationErrors(errors: ReadonlyArray<string>) {
	return errors.length ? JSON.stringify(errors) : null
}

function serializeOwnershipVerification(
	record: PackageAppCustomHostnameDnsRecord | null,
): string | null {
	return record ? JSON.stringify(record) : null
}

function serializeSslValidationRecords(
	records: Array<PackageAppCustomHostnameDnsRecord>,
): string {
	return JSON.stringify(records)
}

function rowFromSql(row: CustomHostnameRowSql): PackageAppCustomHostnameRow {
	return {
		id: row.id,
		hostname: row.hostname,
		bindingKind: row.binding_kind as PackageAppCustomHostnameBindingKind,
		packageId: row.package_id,
		orgId: row.org_id,
		cloudflareHostnameId: row.cloudflare_hostname_id,
		cloudflareZoneId: row.cloudflare_zone_id,
		hostnameStatus: row.hostname_status,
		sslStatus: row.ssl_status,
		verifiedAt: row.verified_at,
		dnsMissingSince: row.dns_missing_since,
		ownershipVerification: parseOwnershipVerificationJson(
			row.ownership_verification_json,
		),
		sslValidationRecords: parseSslValidationRecordsJson(
			row.ssl_validation_records_json,
		),
		verificationErrors: parseVerificationErrorsJson(
			row.verification_errors_json,
		),
		checkWindowStartedAt: row.check_window_started_at ?? null,
		needsAttentionAt: row.needs_attention_at ?? null,
		createdByUserId: row.created_by_user_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

function verificationFromRow(
	row: PackageAppCustomHostnameRow,
): PackageAppCustomHostnameVerification {
	return {
		ownership_verification: row.ownershipVerification,
		ssl_validation_records: row.sslValidationRecords,
	}
}

function publicRow(
	row: PackageAppCustomHostnameRow,
): PackageAppCustomHostnamePublic {
	return {
		id: row.id,
		hostname: row.hostname,
		binding_kind: row.bindingKind,
		package_id: row.packageId,
		org_id: row.orgId,
		hostname_status: row.hostnameStatus,
		ssl_status: row.sslStatus,
		verified_at: row.verifiedAt,
		dns_missing_since: row.dnsMissingSince,
		verification: verificationFromRow(row),
		status: describePackageAppCustomDomainStatus(row),
		needs_attention_at: row.needsAttentionAt,
		created_at: row.createdAt,
		updated_at: row.updatedAt,
	}
}

function verificationFromCloudflare(
	cf: CloudflareCustomHostnameResult,
): PackageAppCustomHostnameVerification {
	return {
		ownership_verification: cf.ownershipVerification,
		ssl_validation_records: cf.sslValidationRecords,
	}
}

function createCloudflareClient(env: Env & { fetcher?: Fetcher }) {
	return new CloudflareCustomHostnamesClient({
		CLOUDFLARE_CUSTOM_HOSTNAMES_API_TOKEN:
			env.CLOUDFLARE_CUSTOM_HOSTNAMES_API_TOKEN,
		PACKAGE_APP_ZONE_ID: env.PACKAGE_APP_ZONE_ID,
		fetcher: env.fetcher,
	})
}

/**
 * Refuse hostnames the package-app runtime will never serve (Kody-owned
 * parent domains and `*.workers.dev`). Same predicate as
 * `resolveVerifiedCustomHostnameIfEnabled`, so registration and serving
 * cannot drift.
 */
export function assertCustomHostnameNotKodyReserved(
	env: Env,
	hostname: string,
) {
	if (!isKodyReservedCustomHostname({ env, hostname })) return
	const domains = listKodyRegistrableDomains(env).join(', ')
	throw new PackageAppCustomHostnameError(
		`${hostname} cannot be a custom domain. Kody never serves package apps on its own domains (${domains}) or on workers.dev, which keeps app code separate from Kody sign-in cookies. Use a hostname on a domain you own, such as apps.example.com.`,
	)
}

function setupFor(
	env: Env,
	row: { hostname: string; bindingKind: PackageAppCustomHostnameBindingKind },
	verification: PackageAppCustomHostnameVerification,
	options: { gone?: boolean } = {},
) {
	return buildPackageAppCustomHostnameSetup({
		hostname: row.hostname,
		bindingKind: row.bindingKind,
		gone: options.gone,
		cnameTarget: packageAppCustomDomainsCnameTargetFromBaseUrl(
			env.PACKAGE_APP_BASE_URL,
		),
		ownershipVerification: verification.ownership_verification,
		sslValidationRecords: verification.ssl_validation_records,
	})
}

/** Records in the camelCase shape the package page and org settings render. */
export function packageAppCustomDomainRecordViews(
	env: Env,
	row: {
		hostname: string
		ownershipVerification: PackageAppCustomHostnameDnsRecord | null
		sslValidationRecords: Array<PackageAppCustomHostnameDnsRecord>
	},
): Array<PackageAppCustomDomainRecordView> {
	// Only the records are used here, and they do not depend on the binding kind.
	return setupFor(
		env,
		{ hostname: row.hostname, bindingKind: 'app' },
		{
			ownership_verification: row.ownershipVerification,
			ssl_validation_records: row.sslValidationRecords,
		},
	).records.map((record) => ({
		type: record.type,
		name: record.name,
		relativeName: record.relative_name,
		value: record.value,
		purpose: record.purpose,
	}))
}

/**
 * App-level custom hostnames bound to one package, for the owner's package
 * page. Read-only; never calls Cloudflare.
 */
export const listPackageAppCustomDomainViewsForPackage = Effect.fn(
	'package-app-custom-hostnames.service.listPackageAppCustomDomainViewsForPackage',
)(function* (input: { env: Env; packageId: string }) {
	const rows = yield* d1('custom-hostnames.list-for-package', () =>
		input.env.APP_DB.prepare(
			`SELECT * FROM package_app_custom_hostnames
		 WHERE package_id = ? AND binding_kind = 'app'
		 ORDER BY created_at ASC`,
		)
			.bind(input.packageId)
			.all<CustomHostnameRowSql>(),
	)
	const views: Array<PackageAppCustomDomainView> = (rows.results ?? []).map(
		(sql) => {
			const row = rowFromSql(sql)
			return {
				id: row.id,
				hostname: row.hostname,
				bindingKind: row.bindingKind,
				status: describePackageAppCustomDomainStatus(row),
				records: packageAppCustomDomainRecordViews(input.env, row),
				verifiedAt: row.verifiedAt,
				lastCheckedAt: row.updatedAt,
			}
		},
	)
	return views
})

function dnsHint(env: Env, hostname: string): PackageAppCustomHostnameDnsHint {
	return {
		type: 'CNAME',
		name: hostname,
		target: packageAppCustomDomainsCnameTargetFromBaseUrl(
			env.PACKAGE_APP_BASE_URL,
		),
	}
}

/**
 * ADR 0071: paying orgs only. Free plans cannot claim custom domains.
 * Uses the same manual `plan` + `stripe_plan` overlay as entitlements (no
 * second-agent/referral gift overlays — those are personal-org only).
 * Stripe $0.10 metering for extras is still deferred; extras get a note.
 */
const readOrgPlanForCustomDomains = Effect.fn(
	'package-app-custom-hostnames.service.readOrgPlanForCustomDomains',
)(function* (db: D1Database, orgId: string) {
	const org = yield* d1('custom-hostnames.read-org-plan', () =>
		db
			.prepare(
				`SELECT plan, stripe_plan FROM orgs WHERE id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(orgId)
			.first<{ plan: string | null; stripe_plan: string | null }>(),
	)
	if (!org) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError('Organization not found.'),
		)
	}
	return resolvePlanOverlay(
		parseStoredPlanName(org.plan ?? 'free'),
		org.stripe_plan,
		null,
	).plan
})

/** Whether the org's plan allows adding custom domains (ADR 0071). */
export const orgPlanAllowsCustomDomains = Effect.fn(
	'package-app-custom-hostnames.service.orgPlanAllowsCustomDomains',
)(function* (db: D1Database, orgId: string) {
	return (yield* readOrgPlanForCustomDomains(db, orgId)) !== 'free'
})

const requirePaidOrgForCustomDomains = Effect.fn(
	'package-app-custom-hostnames.service.requirePaidOrgForCustomDomains',
)(function* (db: D1Database, orgId: string) {
	const plan = yield* readOrgPlanForCustomDomains(db, orgId)
	if (plan === 'free') {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError(
				'Custom domains require a paid organization plan. Paying orgs include one domain at no extra charge (ADR 0071).',
			),
		)
	}
	return plan
})

const billingNoteForAdd = Effect.fn(
	'package-app-custom-hostnames.service.billingNoteForAdd',
)(function* (db: D1Database, orgId: string) {
	const count = yield* countOrgCustomHostnames(db, orgId)
	if (count <= 1) return null
	return 'Paying orgs include one custom domain at no extra charge. Additional domains are $0.10/month each once billing is wired (ADR 0071); this environment does not charge yet.'
})

const loadOwnedCustomHostnameRow = Effect.fn(
	'package-app-custom-hostnames.service.loadOwnedCustomHostnameRow',
)(function* (input: {
	env: Env
	orgId: string
	hostname?: string
	id?: string
}) {
	const hostname = input.hostname
		? normalizeCustomHostname(input.hostname)
		: null
	const id = input.id?.trim() || null
	if (!hostname && !id) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError('Pass hostname or id.'),
		)
	}
	// Prefer id when present so Open API path params cannot be overridden by a
	// conflicting body hostname. Hostname-only remains for MCP.
	const row = id
		? yield* d1('custom-hostnames.get-by-id', () =>
				input.env.APP_DB.prepare(
					`SELECT * FROM package_app_custom_hostnames WHERE id = ?`,
				)
					.bind(id)
					.first<CustomHostnameRowSql>(),
			)
		: yield* d1('custom-hostnames.get-by-hostname', () =>
				input.env.APP_DB.prepare(
					`SELECT * FROM package_app_custom_hostnames WHERE hostname = ?`,
				)
					.bind(hostname)
					.first<CustomHostnameRowSql>(),
			)
	if (!row) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError('Custom hostname not found.'),
		)
	}
	if (id && hostname && row.hostname !== hostname) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError(
				'hostname does not match the custom hostname id.',
			),
		)
	}
	const owned =
		row.org_id === input.orgId ||
		(row.package_id != null &&
			(yield* orgOwnsPackageIncludingDeleted(input.env.APP_DB, {
				orgId: input.orgId,
				packageId: row.package_id,
			})))
	if (!owned) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError(
				'This custom hostname does not belong to the bound organization.',
			),
		)
	}
	return rowFromSql(row)
})

function deletedCloudflareHostnameResult(
	row: PackageAppCustomHostnameRow,
): CloudflareCustomHostnameResult {
	return {
		id: row.cloudflareHostnameId ?? row.id,
		hostname: row.hostname,
		hostnameStatus: 'deleted',
		sslStatus: row.sslStatus,
		ownershipVerification: null,
		sslValidationRecords: [],
		verificationErrors: [],
	}
}

const insertCustomHostnameRow = Effect.fn(
	'package-app-custom-hostnames.service.insertCustomHostnameRow',
)(function* (input: {
	env: Env
	id: string
	hostname: string
	bindingKind: PackageAppCustomHostnameBindingKind
	packageId: string | null
	orgId: string | null
	cloudflareHostnameId: string
	cloudflareZoneId: string | null
	hostnameStatus: string
	sslStatus: string
	ownershipVerification: PackageAppCustomHostnameDnsRecord | null
	sslValidationRecords: Array<PackageAppCustomHostnameDnsRecord>
	createdByUserId: string
	now: string
}) {
	const ownershipJson = serializeOwnershipVerification(
		input.ownershipVerification,
	)
	const sslRecordsJson = serializeSslValidationRecords(
		input.sslValidationRecords,
	)
	// One explicit-column INSERT for both bindings. Split app/org VALUES
	// clauses previously drifted (app omitted a placeholder for
	// check_window_started_at after migration 0175).
	switch (input.bindingKind) {
		case 'app':
		case 'org':
			break
		default: {
			input.bindingKind satisfies never
			return yield* Effect.fail(
				new PackageAppCustomHostnameError('binding_kind is invalid.'),
			)
		}
	}
	yield* d1('custom-hostnames.insert', () =>
		input.env.APP_DB.prepare(
			`INSERT INTO package_app_custom_hostnames (
				id, hostname, binding_kind, package_id, org_id,
				cloudflare_hostname_id, cloudflare_zone_id,
				hostname_status, ssl_status,
				ownership_verification_json, ssl_validation_records_json,
				created_by_user_id, created_at, updated_at,
				check_window_started_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
			.bind(
				input.id,
				input.hostname,
				input.bindingKind,
				input.packageId,
				input.orgId,
				input.cloudflareHostnameId,
				input.cloudflareZoneId,
				input.hostnameStatus,
				input.sslStatus,
				ownershipJson,
				sslRecordsJson,
				input.createdByUserId,
				input.now,
				input.now,
				input.now,
			)
			.run(),
	)
})

const compensateCloudflareDelete = Effect.fn(
	'package-app-custom-hostnames.service.compensateCloudflareDelete',
)(function* (input: {
	client: CloudflareCustomHostnamesClient
	cloudflareHostnameId: string
	hostname: string
}) {
	yield* input.client
		.deleteCustomHostname({
			id: input.cloudflareHostnameId,
		})
		.pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.error(
						'package_app_custom_hostnames compensating Cloudflare delete failed:',
						input.hostname,
						input.cloudflareHostnameId,
						getErrorMessage(error),
					)
				}),
			),
		)
})

function shouldStartDnsMissingGrace(input: {
	verifiedAt: string | null
	hostnameStatus: string
	sslStatus: string
}) {
	if (
		isPackageAppCustomHostnameVerified({
			hostnameStatus: input.hostnameStatus,
			sslStatus: input.sslStatus,
		})
	) {
		return false
	}
	if (input.verifiedAt) return true
	return input.hostnameStatus === 'moved' || input.hostnameStatus === 'deleted'
}

/**
 * Claim the first time a hostname goes active. Run it in the same
 * `db.batch()` as the status update so the claim and the row write commit
 * together; the statement changes one row for exactly one caller (sync or
 * the reconcile cron), which then owns the owner notice.
 */
export function prepareClaimPackageAppCustomHostnameActivation(input: {
	db: D1Database
	id: string
	nowIso: string
}): D1PreparedStatement {
	return input.db
		.prepare(
			`UPDATE package_app_custom_hostnames
			 SET verified_at = ?, needs_attention_at = NULL
			 WHERE id = ? AND verified_at IS NULL`,
		)
		.bind(input.nowIso, input.id)
}

/** Whether a claim statement from a `db.batch()` result changed its row. */
export function claimedInBatch(result: D1Result | undefined): boolean {
	return (result?.meta.changes ?? 0) > 0
}

const applyCloudflareStatus = Effect.fn(
	'package-app-custom-hostnames.service.applyCloudflareStatus',
)(function* (input: {
	env: Env
	row: PackageAppCustomHostnameRow
	cf: CloudflareCustomHostnameResult
	nowIso: string
}) {
	const verified = isPackageAppCustomHostnameVerified({
		hostnameStatus: input.cf.hostnameStatus,
		sslStatus: input.cf.sslStatus ?? input.row.sslStatus,
	})
	let dnsMissingSince = input.row.dnsMissingSince
	if (verified) {
		dnsMissingSince = null
	} else if (
		shouldStartDnsMissingGrace({
			verifiedAt: input.row.verifiedAt,
			hostnameStatus: input.cf.hostnameStatus,
			sslStatus: input.cf.sslStatus ?? input.row.sslStatus,
		})
	) {
		dnsMissingSince = dnsMissingSince ?? input.nowIso
	}
	const claimActivation = verified && !input.row.verifiedAt
	const verifiedAt =
		verified && !input.row.verifiedAt ? input.nowIso : input.row.verifiedAt
	const hostnameStatus = input.cf.hostnameStatus
	const sslStatus = input.cf.sslStatus ?? input.row.sslStatus
	const ownershipVerification = input.cf.ownershipVerification
	const sslValidationRecords = input.cf.sslValidationRecords
	const verificationErrors = input.cf.verificationErrors
	// A manual sync on a hostname that is still not active means the person
	// just changed DNS: clear needs-attention and restart the re-check window.
	// A terminal Cloudflare failure will not clear by waiting, so it keeps
	// (or gains) needs-attention instead; the person is already looking.
	const neverVerified = !verified && !input.row.verifiedAt
	const failed =
		neverVerified &&
		isPackageAppCustomDomainFailedStatus({ hostnameStatus, sslStatus })
	const restartWindow = neverVerified && !failed
	const checkWindowStartedAt = restartWindow
		? input.nowIso
		: input.row.checkWindowStartedAt
	const needsAttentionAt =
		verified || restartWindow
			? null
			: failed
				? (input.row.needsAttentionAt ?? input.nowIso)
				: input.row.needsAttentionAt
	const db = input.env.APP_DB
	const update = db
		.prepare(
			`UPDATE package_app_custom_hostnames
			 SET hostname_status = ?,
			     ssl_status = ?,
			     verified_at = COALESCE(verified_at, ?),
			     dns_missing_since = ?,
			     ownership_verification_json = ?,
			     ssl_validation_records_json = ?,
			     verification_errors_json = ?,
			     check_window_started_at = ?,
			     needs_attention_at = ?,
			     updated_at = ?
			 WHERE id = ?`,
		)
		.bind(
			hostnameStatus,
			sslStatus,
			verifiedAt,
			dnsMissingSince,
			serializeOwnershipVerification(ownershipVerification),
			serializeSslValidationRecords(sslValidationRecords),
			serializeVerificationErrors(verificationErrors),
			checkWindowStartedAt,
			needsAttentionAt,
			input.nowIso,
			input.row.id,
		)
	const results = claimActivation
		? yield* d1('custom-hostnames.apply-status-batch', () =>
				db.batch([
					prepareClaimPackageAppCustomHostnameActivation({
						db,
						id: input.row.id,
						nowIso: input.nowIso,
					}),
					update,
				]),
			)
		: [yield* d1('custom-hostnames.apply-status', () => update.run())]
	const firstActivation = claimActivation && claimedInBatch(results[0])
	const updated: PackageAppCustomHostnameRow = {
		...input.row,
		hostnameStatus,
		sslStatus,
		verifiedAt,
		dnsMissingSince,
		ownershipVerification,
		sslValidationRecords,
		verificationErrors,
		checkWindowStartedAt,
		needsAttentionAt,
		updatedAt: input.nowIso,
	}
	if (firstActivation) {
		yield* notifyOwnersOfCustomHostnameStatus({
			env: input.env,
			row: updated,
			event: 'active',
		})
	}
	return updated
})

const releaseRateLimitSafe = (db: D1Database, key: string) =>
	legacy('rate-limit.releaseRateLimit', () => releaseRateLimit(db, key)).pipe(
		Effect.catch(() => Effect.void),
	)

export const addPackageAppCustomHostname = Effect.fn(
	'package-app-custom-hostnames.service.addPackageAppCustomHostname',
)(function* (input: {
	env: Env
	orgId: string
	createdByUserId: string
	bindingKind: PackageAppCustomHostnameBindingKind
	hostname: string
	packageId?: string
	sslMethod?: CustomHostnameSslMethod
}) {
	yield* requirePaidOrgForCustomDomains(input.env.APP_DB, input.orgId)
	const hostname = normalizeCustomHostname(input.hostname)
	if (!hostname) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError('hostname is not a valid DNS name.'),
		)
	}
	yield* Effect.try({
		try: () => assertCustomHostnameNotKodyReserved(input.env, hostname),
		catch: (cause) => cause,
	})
	const existingCount = yield* countOrgCustomHostnames(
		input.env.APP_DB,
		input.orgId,
	)
	if (existingCount >= packageAppCustomHostnameMaxPerOrg) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError(
				`This organization already has ${packageAppCustomHostnameMaxPerOrg} custom domains (abuse limit). Remove one before adding another.`,
			),
		)
	}
	const now = DateTime.formatIso(yield* DateTime.now)
	const id = crypto.randomUUID()
	const sslMethod = input.sslMethod ?? 'http'
	let packageId: string | null = null
	let orgId: string | null = null

	// Validate binding before consuming the add rate-limit slot so bad
	// package_id attempts cannot exhaust the org's claim budget.
	switch (input.bindingKind) {
		case 'app': {
			const resolvedPackageId = input.packageId?.trim()
			if (!resolvedPackageId) {
				return yield* Effect.fail(
					new PackageAppCustomHostnameError(
						'package_id is required for an app-level custom hostname.',
					),
				)
			}
			const saved = yield* legacy('package-registry.getSavedPackageById', () =>
				getSavedPackageById(input.env.APP_DB, {
					userId: input.orgId,
					packageId: resolvedPackageId,
				}),
			)
			if (!saved) {
				return yield* Effect.fail(
					new PackageAppCustomHostnameError(
						'Package not found in this organization.',
					),
				)
			}
			if (!saved.isInternetVisible) {
				return yield* Effect.fail(
					new PackageAppCustomHostnameError(
						'App-level custom hostnames are only for internet-visible (public) package apps. Use an org-level domain for private apps.',
					),
				)
			}
			packageId = resolvedPackageId
			orgId = null
			break
		}
		case 'org': {
			packageId = null
			orgId = input.orgId
			break
		}
		default: {
			input.bindingKind satisfies never
			return yield* Effect.fail(
				new PackageAppCustomHostnameError('binding_kind is invalid.'),
			)
		}
	}

	const rateLimitKey = packageAppCustomHostnameAddRateLimitKey(input.orgId)
	const rateLimit = yield* legacy('rate-limit.checkRateLimit', () =>
		checkRateLimit(
			input.env.APP_DB,
			rateLimitKey,
			packageAppCustomHostnameAddRateLimit,
		),
	)
	if (!rateLimit.allowed) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError(
				`Too many custom domain claims. Try again in about ${rateLimit.retryAfterSeconds ?? packageAppCustomHostnameAddRateLimit.windowSeconds} seconds.`,
			),
		)
	}
	const client = yield* Effect.try({
		try: () => createCloudflareClient(input.env),
		catch: (cause) => cause,
	})
	const cf = yield* client
		.addCustomHostname({ hostname, sslMethod })
		.pipe(
			Effect.catch((error) =>
				releaseRateLimitSafe(input.env.APP_DB, rateLimitKey).pipe(
					Effect.andThen(Effect.fail(error)),
				),
			),
		)
	const cloudflareZoneId = input.env.PACKAGE_APP_ZONE_ID?.trim() ?? null
	yield* insertCustomHostnameRow({
		env: input.env,
		id,
		hostname,
		bindingKind: input.bindingKind,
		packageId,
		orgId,
		cloudflareHostnameId: cf.id,
		cloudflareZoneId,
		hostnameStatus: cf.hostnameStatus,
		sslStatus: cf.sslStatus ?? 'pending',
		ownershipVerification: cf.ownershipVerification,
		sslValidationRecords: cf.sslValidationRecords,
		createdByUserId: input.createdByUserId,
		now,
	}).pipe(
		Effect.catch((error) =>
			Effect.gen(function* () {
				yield* compensateCloudflareDelete({
					client,
					cloudflareHostnameId: cf.id,
					hostname,
				})
				yield* releaseRateLimitSafe(input.env.APP_DB, rateLimitKey)
				if (error instanceof PackageAppCustomHostnameError) {
					return yield* Effect.fail(error)
				}
				return yield* Effect.fail(
					new PackageAppCustomHostnameError(
						`Custom hostname could not be stored (${getErrorMessage(error)}).`,
					),
				)
			}),
		),
	)

	// Re-check after insert so concurrent adds cannot permanently exceed the
	// hard cap. Losers roll back CF + the row and refund the rate-limit slot.
	// If the recount itself fails, compensate both writes so we never leave a
	// claimed hostname without returning it to the caller.
	const postInsertCount = yield* countOrgCustomHostnames(
		input.env.APP_DB,
		input.orgId,
	).pipe(
		Effect.catch((error) =>
			Effect.gen(function* () {
				yield* d1('custom-hostnames.rollback-insert', () =>
					input.env.APP_DB.prepare(
						`DELETE FROM package_app_custom_hostnames WHERE id = ?`,
					)
						.bind(id)
						.run(),
				)
				invalidateCachedPackageAppCustomHostname(input.env.APP_DB, hostname)
				yield* compensateCloudflareDelete({
					client,
					cloudflareHostnameId: cf.id,
					hostname,
				})
				yield* releaseRateLimitSafe(input.env.APP_DB, rateLimitKey)
				return yield* Effect.fail(
					new PackageAppCustomHostnameError(
						`Custom hostname could not be confirmed after store (${getErrorMessage(error)}).`,
					),
				)
			}),
		),
	)
	if (postInsertCount > packageAppCustomHostnameMaxPerOrg) {
		yield* d1('custom-hostnames.rollback-over-cap', () =>
			input.env.APP_DB.prepare(
				`DELETE FROM package_app_custom_hostnames WHERE id = ?`,
			)
				.bind(id)
				.run(),
		)
		invalidateCachedPackageAppCustomHostname(input.env.APP_DB, hostname)
		yield* compensateCloudflareDelete({
			client,
			cloudflareHostnameId: cf.id,
			hostname,
		})
		yield* releaseRateLimitSafe(input.env.APP_DB, rateLimitKey)
		return yield* Effect.fail(
			new PackageAppCustomHostnameError(
				`This organization already has ${packageAppCustomHostnameMaxPerOrg} custom domains (abuse limit). Remove one before adding another.`,
			),
		)
	}

	const row = yield* d1('custom-hostnames.read-inserted', () =>
		input.env.APP_DB.prepare(
			`SELECT * FROM package_app_custom_hostnames WHERE id = ?`,
		)
			.bind(id)
			.first<CustomHostnameRowSql>(),
	)
	if (!row) {
		yield* compensateCloudflareDelete({
			client,
			cloudflareHostnameId: cf.id,
			hostname,
		})
		yield* releaseRateLimitSafe(input.env.APP_DB, rateLimitKey)
		return yield* Effect.fail(
			new PackageAppCustomHostnameError('Custom hostname row was not stored.'),
		)
	}
	invalidateCachedPackageAppCustomHostname(input.env.APP_DB, hostname)
	const billingNote = yield* billingNoteForAdd(input.env.APP_DB, input.orgId)
	const verification = verificationFromCloudflare(cf)
	return {
		hostname: publicRow(rowFromSql(row)),
		dns: dnsHint(input.env, hostname),
		verification,
		setup: setupFor(
			input.env,
			{ hostname, bindingKind: input.bindingKind },
			verification,
		),
		billing_note: billingNote,
	}
})

export const listPackageAppCustomHostnames = Effect.fn(
	'package-app-custom-hostnames.service.listPackageAppCustomHostnames',
)(function* (input: { env: Env; orgId: string }) {
	const rows = yield* listOrgCustomHostnameRows<CustomHostnameRowSql>(
		input.env.APP_DB,
		input.orgId,
	)
	return {
		hostnames: rows.map((row) => publicRow(rowFromSql(row))),
	}
})

export const syncPackageAppCustomHostname = Effect.fn(
	'package-app-custom-hostnames.service.syncPackageAppCustomHostname',
)(function* (input: {
	env: Env
	orgId: string
	hostname?: string
	id?: string
	now?: Date
}) {
	const row = yield* loadOwnedCustomHostnameRow(input)
	const cfId = row.cloudflareHostnameId?.trim()
	if (!cfId) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError(
				'This custom hostname has no Cloudflare hostname id to sync.',
			),
		)
	}
	const nowIso = input.now
		? input.now.toISOString()
		: DateTime.formatIso(yield* DateTime.now)
	const client = yield* Effect.try({
		try: () => createCloudflareClient(input.env),
		catch: (cause) => cause,
	})
	const cfOrGone = yield* client.getCustomHostname({ id: cfId })
	const cf = isCloudflareCustomHostnameGone(cfOrGone)
		? deletedCloudflareHostnameResult(row)
		: cfOrGone
	const updated = yield* applyCloudflareStatus({
		env: input.env,
		row,
		cf,
		nowIso,
	})
	invalidateCachedPackageAppCustomHostname(input.env.APP_DB, updated.hostname)
	const verification: PackageAppCustomHostnameVerification =
		isCloudflareCustomHostnameGone(cfOrGone)
			? {
					ownership_verification: null,
					ssl_validation_records: [],
				}
			: verificationFromCloudflare(cf)
	return {
		hostname: publicRow(updated),
		dns: dnsHint(input.env, updated.hostname),
		verification,
		setup: setupFor(input.env, updated, verification, {
			gone: isCloudflareCustomHostnameGone(cfOrGone),
		}),
	}
})

export const removePackageAppCustomHostnameRow = Effect.fn(
	'package-app-custom-hostnames.service.removePackageAppCustomHostnameRow',
)(function* (input: { env: Env; row: PackageAppCustomHostnameRow }) {
	if (input.row.cloudflareHostnameId?.trim()) {
		const client = yield* Effect.try({
			try: () => createCloudflareClient(input.env),
			catch: (cause) => cause,
		})
		yield* client.deleteCustomHostname({ id: input.row.cloudflareHostnameId })
	}
	yield* d1('custom-hostnames.delete-row', () =>
		input.env.APP_DB.prepare(
			`DELETE FROM package_app_custom_hostnames WHERE id = ?`,
		)
			.bind(input.row.id)
			.run(),
	)
	invalidateCachedPackageAppCustomHostname(input.env.APP_DB, input.row.hostname)
})

/**
 * Operator takedown (abuse, phishing): remove a custom hostname from
 * Cloudflare for SaaS and the DB regardless of which org owns it. Callers
 * must be site admins and record an audit reason.
 */
export const adminRemovePackageAppCustomHostname = Effect.fn(
	'package-app-custom-hostnames.service.adminRemovePackageAppCustomHostname',
)(function* (input: { env: Env; hostname: string }) {
	const hostname = normalizeCustomHostname(input.hostname)
	if (!hostname) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError('hostname is invalid.'),
		)
	}
	const sqlRow = yield* d1('custom-hostnames.admin-get-by-hostname', () =>
		input.env.APP_DB.prepare(
			`SELECT * FROM package_app_custom_hostnames WHERE hostname = ?`,
		)
			.bind(hostname)
			.first<CustomHostnameRowSql>(),
	)
	if (!sqlRow) {
		return yield* Effect.fail(
			new PackageAppCustomHostnameError('Custom hostname not found.'),
		)
	}
	const row = rowFromSql(sqlRow)
	yield* removePackageAppCustomHostnameRow({ env: input.env, row })
	return {
		ok: true as const,
		id: row.id,
		hostname: row.hostname,
		binding_kind: row.bindingKind,
		org_id: row.orgId,
		package_id: row.packageId,
		hostname_status: row.hostnameStatus,
	}
})

export const deletePackageAppCustomHostname = Effect.fn(
	'package-app-custom-hostnames.service.deletePackageAppCustomHostname',
)(function* (input: {
	env: Env
	orgId: string
	hostname?: string
	id?: string
}) {
	const row = yield* loadOwnedCustomHostnameRow(input)
	yield* removePackageAppCustomHostnameRow({
		env: input.env,
		row,
	})
	return { ok: true as const, id: row.id, hostname: row.hostname }
})

export const listPackageAppCustomHostnamesForReconcile = Effect.fn(
	'package-app-custom-hostnames.service.listPackageAppCustomHostnamesForReconcile',
)(function* (db: D1Database, input: { limit: number; afterId?: string }) {
	const after = input.afterId ?? ''
	const rows = yield* d1('custom-hostnames.list-for-reconcile', () =>
		db
			.prepare(
				`SELECT * FROM package_app_custom_hostnames
			 WHERE id > ?
			 ORDER BY id ASC
			 LIMIT ?`,
			)
			.bind(after, input.limit)
			.all<CustomHostnameRowSql>(),
	)
	return (rows.results ?? []).map(rowFromSql)
})
