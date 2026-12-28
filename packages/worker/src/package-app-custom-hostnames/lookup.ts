import {
	normalizePackageAppId,
	packageAppStateId,
} from '@kody-internal/shared/package-app-id.ts'
import { allInChunks } from '#worker/d1-chunked-reads.ts'
import {
	getPackageNameLeaf,
	getPackageNameScope,
} from '#worker/package-registry/package-name.ts'
import {
	getUsernameFormatValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import type {
	PackageAppCustomHostnameBindingKind,
	PackageAppCustomHostnameLookup,
	VerifiedAppCustomHostname,
	VerifiedOrgCustomHostname,
} from '#worker/package-app-custom-hostnames/types.ts'

/**
 * Lowercase a customer hostname from a Host header or request URL.
 * Returns null when the value is not a dotted hostname we can store or look up.
 */
export function normalizeCustomHostname(host: string): string | null {
	let value = host.trim().toLowerCase()
	if (!value || value.startsWith('[')) return null
	const portSeparator = value.lastIndexOf(':')
	if (portSeparator > -1 && /^\d+$/.test(value.slice(portSeparator + 1))) {
		value = value.slice(0, portSeparator)
	}
	value = value.replace(/\.+$/, '')
	if (!value || value.length > 253) return null
	if (!value.includes('.') || value.includes('..')) return null
	if (!/^[a-z0-9.-]+$/.test(value)) return null
	const labels = value.split('.')
	if (
		labels.some(
			(label) => !label || label.startsWith('-') || label.endsWith('-'),
		)
	) {
		return null
	}
	return value
}

/** Serve only when Cloudflare reports both the hostname and its certificate active. */
export function isPackageAppCustomHostnameVerified(row: {
	hostnameStatus: string
	sslStatus: string
}): boolean {
	return row.hostnameStatus === 'active' && row.sslStatus === 'active'
}

export type PackageAppCustomHostnameCandidate = {
	hostname: string
	hostnameStatus: string
	sslStatus: string
}

/**
 * Primary custom hostname for Open app / public hosted URLs.
 *
 * Only fully verified rows (hostname and certificate both `active`). Pending
 * and needs-attention hostnames never win. When more than one verified
 * hostname exists, pick the lexicographically smallest hostname so the choice
 * is stable across syncs.
 */
export function pickPrimaryVerifiedAppCustomHostname(
	candidates: ReadonlyArray<PackageAppCustomHostnameCandidate>,
): string | null {
	const verified = candidates
		.filter((row) => isPackageAppCustomHostnameVerified(row))
		.map((row) => row.hostname.trim().toLowerCase())
		.filter(Boolean)
		.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
	return verified[0] ?? null
}

export function isVerifiedAppCustomHostname(
	row: PackageAppCustomHostnameLookup,
): row is VerifiedAppCustomHostname {
	return (
		row.bindingKind === 'app' &&
		row.verified &&
		row.packageId !== null &&
		row.username !== null &&
		row.kodyId !== null
	)
}

export function isVerifiedOrgCustomHostname(
	row: PackageAppCustomHostnameLookup,
): row is VerifiedOrgCustomHostname {
	return (
		row.bindingKind === 'org' &&
		row.verified &&
		row.orgId !== null &&
		row.username !== null
	)
}

type HostnameLookupSqlRow = {
	hostname: string
	binding_kind: string
	package_id: string | null
	app_id?: string | null
	org_id: string | null
	hostname_status: string
	ssl_status: string
	package_name: string | null
	owner_handle: string | null
	live_owner_org_id: string | null
	org_slug: string | null
}

function parseBindingKind(
	value: string,
): PackageAppCustomHostnameBindingKind | null {
	switch (value) {
		case 'app':
		case 'org':
			return value
		default:
			return null
	}
}

function lookupFromRow(
	row: HostnameLookupSqlRow,
): PackageAppCustomHostnameLookup | null {
	const bindingKind = parseBindingKind(row.binding_kind)
	if (!bindingKind) return null
	const verified = isPackageAppCustomHostnameVerified({
		hostnameStatus: row.hostname_status,
		sslStatus: row.ssl_status,
	})
	switch (bindingKind) {
		case 'app': {
			if (!row.package_id || !row.package_name || !row.live_owner_org_id) {
				return null
			}
			const username =
				row.owner_handle?.trim().toLowerCase() ||
				getPackageNameScope(row.package_name)?.toLowerCase() ||
				null
			if (!username) return null
			return {
				hostname: row.hostname,
				bindingKind,
				packageId: row.package_id,
				appId: row.app_id ?? null,
				orgId: null,
				username,
				// Lowercase to match lookupVerifiedAppCustomHostnameForPackage
				// and handoff path binding.
				kodyId: getPackageNameLeaf(row.package_name).toLowerCase(),
				hostnameStatus: row.hostname_status,
				sslStatus: row.ssl_status,
				verified,
			}
		}
		case 'org': {
			if (!row.org_id) return null
			const username = row.org_slug?.trim().toLowerCase() || null
			if (!username) return null
			return {
				hostname: row.hostname,
				bindingKind,
				packageId: null,
				appId: null,
				orgId: row.org_id,
				username,
				kodyId: null,
				hostnameStatus: row.hostname_status,
				sslStatus: row.ssl_status,
				verified,
			}
		}
		default: {
			bindingKind satisfies never
			return null
		}
	}
}

const hostnameLookupSql = `SELECT
	ch.hostname AS hostname,
	ch.binding_kind AS binding_kind,
	ch.package_id AS package_id,
	ch.app_id AS app_id,
	ch.org_id AS org_id,
	ch.hostname_status AS hostname_status,
	ch.ssl_status AS ssl_status,
	sp.name AS package_name,
	live_owner.slug AS owner_handle,
	live_owner.id AS live_owner_org_id,
	live_org.slug AS org_slug
FROM package_app_custom_hostnames ch
LEFT JOIN saved_packages sp
	ON ch.binding_kind = 'app'
	AND sp.id = ch.package_id${andLiveDeletedAtSql('sp')}
LEFT JOIN orgs live_owner
	ON live_owner.id = sp.user_id${andActiveOrgSql('live_owner')}
LEFT JOIN orgs live_org
	ON ch.binding_kind = 'org'
	AND live_org.id = ch.org_id${andActiveOrgSql('live_org')}
WHERE ch.hostname = ?
LIMIT 1`

/**
 * Resolve one stored hostname. App bindings join the live package and the
 * owner org slug (`orgs.id` = `saved_packages.user_id`). Returns null when
 * the hostname is unknown or an app binding has no live package owner.
 */
export async function lookupPackageAppCustomHostname(input: {
	db: D1Database
	hostname: string
}): Promise<PackageAppCustomHostnameLookup | null> {
	const hostname = normalizeCustomHostname(input.hostname)
	if (!hostname) return null
	const row = await input.db
		.prepare(hostnameLookupSql)
		.bind(hostname)
		.first<HostnameLookupSqlRow>()
	if (!row) return null
	return lookupFromRow(row)
}

function verifiedPackageLookupSql(
	username: string,
	kodyId: string,
	scoped = false,
	/** SQL for the app id; `''` is the package's primary app. */
	appId = "''",
) {
	return `SELECT
	ch.hostname AS hostname,
	ch.binding_kind AS binding_kind,
	ch.package_id AS package_id,
	ch.app_id AS app_id,
	ch.org_id AS org_id,
	ch.hostname_status AS hostname_status,
	ch.ssl_status AS ssl_status,
	sp.name AS package_name,
	live_owner.slug AS owner_handle,
	live_owner.id AS live_owner_org_id,
	NULL AS org_slug
FROM package_app_custom_hostnames ch
INNER JOIN saved_packages sp
	ON sp.id = ch.package_id${andLiveDeletedAtSql('sp')}
INNER JOIN orgs live_owner
	ON live_owner.id = sp.user_id
	AND live_owner.slug = ${username}${andActiveOrgSql('live_owner')}
WHERE ch.binding_kind = 'app'
	AND ch.hostname_status = 'active'
	AND ch.ssl_status = 'active'
	AND lower(substr(sp.name, instr(sp.name, '/') + 1)) = ${kodyId}
	AND COALESCE(ch.app_id, '') = ${appId}
	${scoped ? 'AND sp.id = ? AND sp.user_id = ?' : ''}
ORDER BY ch.hostname ASC`
}

export async function listPackageAppLocationRows(input: {
	db: D1Database
	packageIds: Array<string>
	customHostnames: boolean
}) {
	const name = 'trim(dependency.name)'
	const username = `lower(trim(substr(${name}, 2, instr(${name}, '/') - 2)))`
	const leaf = `lower(trim(substr(${name}, instr(${name}, '/') + 1)))`
	return await allInChunks<
		{
			id: string
			name: string
			has_app: number
			hostname: string | null
		},
		string
	>(input.db, input.packageIds, 90, (ids) =>
		input.db
			.prepare(
				`SELECT dependency.id, dependency.name, dependency.has_app,
				${
					input.customHostnames
						? `CASE WHEN dependency.has_app = 1 THEN (
					SELECT hostname FROM (${verifiedPackageLookupSql(username, leaf)} LIMIT 1)
				) END`
						: 'NULL'
				} AS hostname
			FROM saved_packages dependency
			WHERE dependency.id IN (${ids.map(() => '?').join(', ')})${andLiveDeletedAtSql('dependency')}`,
			)
			.bind(...ids),
	)
}

type PackageHostnameLookupInput = {
	db: D1Database
	username: string
	kodyId: string
	/** Named app the hostname must be bound to; omitted is the primary app. */
	appId?: string | null
}

type PackageHostnameScope = { packageId: string; ownerId: string }

function prepareVerifiedHostnameLookup(
	input: PackageHostnameLookupInput,
	sql: string,
	primary: boolean,
	scope?: PackageHostnameScope,
	/** Bound after the package: only the app-binding SQL has the placeholder. */
	appId?: string,
) {
	const username = normalizeUsername(input.username)
	const kodyId = input.kodyId.trim().toLowerCase()
	if (!username || getUsernameFormatValidationError(username) || !kodyId) {
		return null
	}
	return input.db
		.prepare(primary ? `${sql} LIMIT 1` : sql)
		.bind(
			username,
			kodyId,
			...(appId === undefined ? [] : [appId]),
			...(scope ? [scope.packageId, scope.ownerId] : []),
		)
}

/**
 * Primary verified app-level custom hostname for the package an app-origin URL
 * names (`/@username/packages/{kodyId}`).
 * {@link pickPrimaryVerifiedAppCustomHostname}
 */
export async function lookupVerifiedAppCustomHostnameForPackage(
	input: PackageHostnameLookupInput & { scope?: PackageHostnameScope },
): Promise<VerifiedAppCustomHostname | null> {
	const statement = prepareVerifiedHostnameLookup(
		input,
		verifiedPackageLookupSql('?', '?', input.scope !== undefined, '?'),
		true,
		input.scope,
		packageAppStateId(normalizePackageAppId(input.appId)),
	)
	const row = await statement?.first<HostnameLookupSqlRow>()
	if (!row) return null
	const lookup = lookupFromRow(row)
	if (!lookup || !isVerifiedAppCustomHostname(lookup)) return null
	return lookup
}

export async function listVerifiedAppCustomHostnamesForPackage(
	input: PackageHostnameLookupInput,
): Promise<Array<VerifiedAppCustomHostname>> {
	const statement = prepareVerifiedHostnameLookup(
		input,
		verifiedPackageLookupSql('?', '?', false, '?'),
		false,
		undefined,
		packageAppStateId(normalizePackageAppId(input.appId)),
	)
	const rows = await statement?.all<HostnameLookupSqlRow>()
	return (rows?.results ?? [])
		.map(lookupFromRow)
		.filter(
			(mapping): mapping is VerifiedAppCustomHostname =>
				mapping !== null && isVerifiedAppCustomHostname(mapping),
		)
}

const verifiedOrgLookupSql = `SELECT
	ch.hostname AS hostname,
	ch.binding_kind AS binding_kind,
	ch.package_id AS package_id,
	ch.app_id AS app_id,
	ch.org_id AS org_id,
	ch.hostname_status AS hostname_status,
	ch.ssl_status AS ssl_status,
	NULL AS package_name,
	NULL AS owner_handle,
	NULL AS live_owner_org_id,
	live_org.slug AS org_slug
FROM package_app_custom_hostnames ch
INNER JOIN orgs live_org
	ON live_org.id = ch.org_id
	AND live_org.slug = ?${andActiveOrgSql('live_org')}
INNER JOIN saved_packages sp
	ON sp.user_id = ch.org_id${andLiveDeletedAtSql('sp')}
	AND lower(substr(sp.name, instr(sp.name, '/') + 1)) = ?
WHERE ch.binding_kind = 'org'
	AND ch.hostname_status = 'active'
	AND ch.ssl_status = 'active'
ORDER BY ch.hostname ASC`

/**
 * First verified org-level custom hostname in lexical order for the named
 * live package and owner. The caller decides whether to use an app binding
 * instead.
 */
export async function lookupVerifiedOrgCustomHostnameForPackage(
	input: PackageHostnameLookupInput,
): Promise<VerifiedOrgCustomHostname | null> {
	const statement = prepareVerifiedHostnameLookup(
		input,
		verifiedOrgLookupSql,
		true,
	)
	const row = await statement?.first<HostnameLookupSqlRow>()
	if (!row) return null
	const lookup = lookupFromRow(row)
	if (!lookup || !isVerifiedOrgCustomHostname(lookup)) return null
	return lookup
}

export async function listVerifiedOrgCustomHostnamesForPackage(
	input: PackageHostnameLookupInput,
): Promise<Array<VerifiedOrgCustomHostname>> {
	const statement = prepareVerifiedHostnameLookup(
		input,
		verifiedOrgLookupSql,
		false,
	)
	const rows = await statement?.all<HostnameLookupSqlRow>()
	return (rows?.results ?? [])
		.map(lookupFromRow)
		.filter(
			(mapping): mapping is VerifiedOrgCustomHostname =>
				mapping !== null && isVerifiedOrgCustomHostname(mapping),
		)
}
