import {
	isPackageAppHostNonLeafFirstSegment,
	packageAppHostLegacyMountSegment,
} from '@kody-internal/shared/package-app-host-paths.ts'
import {
	buildPackageAppSubdomainOrigin,
	isDnsSafeUsername,
} from '@kody-internal/shared/public-urls.ts'
import { parseLegacyHosts } from '#worker/app-legacy-redirect.ts'
import { getUsernameFormatValidationError } from '#worker/identity/username.ts'
import type { SearchMatch } from '#mcp/tools/search-format.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	canSeeResource,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { readListingAheadFlag } from '#universal/community-listing-ahead.ts'
import { applySavedPackageForkListingAncestry } from '#worker/community/fork-listing-relation.ts'
import {
	getSavedPackageWithCommunityProvenanceById,
	resolveSavedPackageRefWithCommunityProvenance,
} from '#worker/package-registry/repo.ts'
import {
	getPackageNameLeaf,
	getPackageNameScope,
	isScopedPackageName,
} from '#worker/package-registry/package-name.ts'
import {
	kodyPackageIdPattern,
	type SavedPackageRecord,
} from '#worker/package-registry/types.ts'

const savedPackageIdPattern =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type PackageIdentityLookup =
	| {
			kind: 'package-id'
			value: string
			authoritative: boolean
	  }
	| {
			kind: 'kody-id'
			value: string
			authoritative: boolean
	  }

type ParsedPackageIdentity =
	| { kind: 'not-package-identity' }
	| { kind: 'invalid-package-identity' }
	| PackageIdentityLookup

export type PackageIdentitySearchResolution =
	| { recognized: false }
	| {
			recognized: true
			match: Extract<SearchMatch, { type: 'package' }> | null
	  }

function safelyDecodePathSegment(value: string) {
	try {
		return decodeURIComponent(value)
	} catch {
		return null
	}
}

function parsePackageUrl(input: {
	query: string
	baseUrl: string
	packageAppOrigins: Array<string>
	username: string | null
}): ParsedPackageIdentity {
	const looksLikeUrl =
		input.query.startsWith('/') ||
		/^[a-z][a-z\d+.-]*:/i.test(input.query) ||
		input.query.startsWith('//')
	if (!looksLikeUrl) return { kind: 'not-package-identity' }

	let baseUrl: URL
	let url: URL
	try {
		baseUrl = new URL(input.baseUrl)
		url = new URL(input.query, baseUrl)
	} catch {
		return input.query.includes('/packages/')
			? { kind: 'invalid-package-identity' }
			: { kind: 'not-package-identity' }
	}
	// Hosted package apps are served from their own domain in production, so the
	// URL a user copies out of the address bar is on that host, not the app host.
	// Canonical and dual-served legacy package-app origins are this deployment's
	// own origins; anything else is another site's URL and must not resolve to
	// one of this user's packages.
	// Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.

	const parts = url.pathname.split('/').filter(Boolean)

	// Per-user subdomain form: `https://{username}.<package-app host>/{kodyId}`
	// (legacy `/packages/{kodyId}` still recognized). Deep links with a rest
	// path are not package identity — same rule as username-path mounts.
	// Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
	for (const packageAppOrigin of input.packageAppOrigins) {
		const packageAppBase = new URL(packageAppOrigin)
		const hostname = url.hostname.toLowerCase()
		if (
			hostname !== packageAppBase.hostname &&
			hostname.endsWith(`.${packageAppBase.hostname}`)
		) {
			const legacyMount =
				parts.length === 2 && parts[0] === packageAppHostLegacyMountSegment
			const shortMount =
				parts.length === 1 &&
				!isPackageAppHostNonLeafFirstSegment(parts[0] ?? '')
			if (!legacyMount && !shortMount) {
				return { kind: 'not-package-identity' }
			}
			const label = hostname.slice(0, -(packageAppBase.hostname.length + 1))
			const kodyId = safelyDecodePathSegment(
				(legacyMount ? parts[1] : parts[0]) ?? '',
			)
			if (
				label.includes('.') ||
				!isDnsSafeUsername(label) ||
				url.origin !==
					buildPackageAppSubdomainOrigin({
						packageAppOrigin,
						username: label,
					}) ||
				url.username.length > 0 ||
				url.password.length > 0 ||
				!kodyId ||
				!kodyPackageIdPattern.test(kodyId) ||
				label !== input.username
			) {
				return { kind: 'invalid-package-identity' }
			}
			return { kind: 'kody-id', value: kodyId, authoritative: true }
		}
	}
	const isAccountPackagePath =
		parts.length === 3 && parts[0] === 'account' && parts[1] === 'packages'
	const isHostedPackagePath =
		parts.length === 3 && parts[0]?.startsWith('@') && parts[1] === 'packages'
	if (!isAccountPackagePath && !isHostedPackagePath) {
		return { kind: 'not-package-identity' }
	}
	// The package-app origin only serves `/@{username}/packages/*`; account pages
	// live on the app origin alone.
	const isOwnOrigin =
		url.origin === baseUrl.origin ||
		(isHostedPackagePath && input.packageAppOrigins.includes(url.origin))
	if (!isOwnOrigin || url.username.length > 0 || url.password.length > 0) {
		return { kind: 'invalid-package-identity' }
	}

	if (isAccountPackagePath) {
		const packageId = safelyDecodePathSegment(parts[2] ?? '')
		return packageId && savedPackageIdPattern.test(packageId)
			? { kind: 'package-id', value: packageId, authoritative: true }
			: { kind: 'invalid-package-identity' }
	}

	const pathOwner = safelyDecodePathSegment(parts[0]?.slice(1) ?? '')
	// `/@me/...` on the app origin redirects to the viewer's own handle.
	const owner =
		url.origin === baseUrl.origin && pathOwner?.toLowerCase() === 'me'
			? input.username
			: pathOwner
	const kodyId = safelyDecodePathSegment(parts[2] ?? '')
	if (
		!owner ||
		!kodyId ||
		getUsernameFormatValidationError(owner) ||
		!kodyPackageIdPattern.test(kodyId) ||
		owner !== input.username
	) {
		return { kind: 'invalid-package-identity' }
	}
	return { kind: 'kody-id', value: kodyId, authoritative: true }
}

function listSearchPackageAppOrigins(input: {
	packageAppBaseUrl?: string | null
	packageAppLegacyHosts?: string | null
}) {
	const origins: Array<string> = []
	if (input.packageAppBaseUrl) {
		try {
			origins.push(new URL(input.packageAppBaseUrl).origin)
		} catch {
			// Invalid configured origin is ignored here; callers that need a
			// production failure already go through getPackageAppOriginConfigurationError.
		}
	}
	for (const hostname of parseLegacyHosts(input.packageAppLegacyHosts)) {
		const origin = `https://${hostname}`
		if (!origins.includes(origin)) origins.push(origin)
	}
	return origins
}

export function parsePackageSearchIdentity(input: {
	query: string
	baseUrl: string
	/** Origin hosted package apps are served from, when it is a separate host. */
	packageAppBaseUrl?: string | null
	/** Comma-separated dual-served package-app apex hosts. */
	packageAppLegacyHosts?: string | null
	username: string | null
}): ParsedPackageIdentity {
	const query = input.query.trim()
	if (!query) return { kind: 'not-package-identity' }

	const parsedUrl = parsePackageUrl({
		query,
		baseUrl: input.baseUrl,
		packageAppOrigins: listSearchPackageAppOrigins(input),
		username: input.username,
	})
	if (parsedUrl.kind !== 'not-package-identity') return parsedUrl
	if (savedPackageIdPattern.test(query)) {
		return { kind: 'package-id', value: query, authoritative: true }
	}
	if (kodyPackageIdPattern.test(query)) {
		return { kind: 'kody-id', value: query, authoritative: false }
	}
	if (isScopedPackageName(query)) {
		const scope = getPackageNameScope(query)
		const leaf = getPackageNameLeaf(query)
		if (!leaf || !kodyPackageIdPattern.test(leaf)) {
			return { kind: 'not-package-identity' }
		}
		if (
			input.username &&
			scope &&
			scope.toLowerCase() !== input.username.toLowerCase()
		) {
			return { kind: 'not-package-identity' }
		}
		return {
			kind: 'kody-id',
			value: leaf,
			authoritative: Boolean(input.username),
		}
	}
	return { kind: 'not-package-identity' }
}

function toPackageSearchMatch(
	record: SavedPackageRecord,
): Extract<SearchMatch, { type: 'package' }> {
	return {
		type: 'package',
		packageId: record.id,
		kodyId: record.kodyId,
		name: record.name,
		title: record.name,
		description: record.description,
		tags: record.tags,
		hasApp: record.hasApp,
		hidden: record.hidden,
		readmeSnippet: null,
		actionMatches: [],
		...(readListingAheadFlag(record) === true
			? { listingAhead: true as const }
			: {}),
	}
}

/** Same visibility rule as ranked package rows in search-loaders. */
async function callerCanSeePackage(input: {
	env?: Env
	request?: RequestContext | null
	record: { id: string; userId: string }
}) {
	if (!input.request) return true
	if (!input.env) return false
	const access = await computeEffectivePermissions({
		env: input.env,
		request: input.request,
	})
	return canSeeResource(access, packageResource(input.record))
}

export async function resolvePackageIdentitySearch(input: {
	db: D1Database
	env?: Env
	userId: string | null
	query: string
	baseUrl: string
	packageAppBaseUrl?: string | null
	packageAppLegacyHosts?: string | null
	username: string | null
	includeHiddenPackages: boolean
	/** The search request; a package it cannot see reads as missing. */
	request?: RequestContext | null
}): Promise<PackageIdentitySearchResolution> {
	const identity = parsePackageSearchIdentity(input)
	if (identity.kind === 'not-package-identity') return { recognized: false }
	if (identity.kind === 'invalid-package-identity' || !input.userId) {
		return { recognized: true, match: null }
	}

	const loaded =
		identity.kind === 'package-id'
			? await getSavedPackageWithCommunityProvenanceById(input.db, {
					userId: input.userId,
					packageId: identity.value,
				})
			: await resolveSavedPackageRefWithCommunityProvenance(input.db, {
					userId: input.userId,
					ref: identity.value,
					match: 'slug',
				})
	const [record] =
		loaded && input.env
			? await applySavedPackageForkListingAncestry({
					env: input.env,
					records: [loaded],
				})
			: [loaded]
	if (
		!record ||
		!(await callerCanSeePackage({
			env: input.env,
			request: input.request,
			record,
		}))
	) {
		return identity.authoritative
			? { recognized: true, match: null }
			: { recognized: false }
	}
	if (record.hidden && !input.includeHiddenPackages) {
		return { recognized: true, match: null }
	}
	return { recognized: true, match: toPackageSearchMatch(record) }
}
