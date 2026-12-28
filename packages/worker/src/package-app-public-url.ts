import {
	buildPackageAppCustomHostnameUrl,
	resolveHostedPackageAppLocation,
	resolveHostedPackageAppUrl,
} from '@kody-internal/shared/public-urls.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import {
	listPackageAppLocationRows,
	lookupVerifiedAppCustomHostnameForPackage,
} from '#worker/package-app-custom-hostnames/lookup.ts'
import {
	getUsernameFormatValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import {
	getPackageNameLeaf,
	getPackageNameScope,
} from '#worker/package-registry/package-name.ts'

type PackageAppLocationEnv = Pick<Env, 'APP_DB'> &
	Parameters<typeof getPackageAppBaseUrl>[0]['env']
type PackageHostnameScope = NonNullable<
	Parameters<typeof lookupVerifiedAppCustomHostnameForPackage>[0]['scope']
>

/**
 * Where a browser should open a hosted package app when it does not need a
 * kody.codes session handoff (and the hosted target for `/open` handoff).
 *
 * A verified app-level custom hostname wins (both hostname and certificate
 * active; lexicographically smallest when several qualify). Pending hostnames
 * never win. Otherwise this is {@link resolveHostedPackageAppLocation}: the
 * root of the app's own `{leaf}--{handle}` host (the owner's bare host for a
 * profile package `@{slug}/{slug}`). The shared `{username}.` host path
 * address is only for a pair with no valid host label. Org-level
 * custom hostnames are session-gated and are not a public origin. Returns null
 * when this deployment serves package apps inline on the app origin (no
 * `PACKAGE_APP_BASE_URL`).
 */
export type PublicPackageAppLocation = {
	hostedUrl: string
	/**
	 * Origin-relative mount. Empty on an app-level custom hostname (the app
	 * owns `/`). Only a pair with no valid host label gets `/{kodyId}` on the
	 * shared owner host.
	 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
	 */
	appBasePath: string
}

export async function resolvePublicPackageAppLocation(input: {
	env: PackageAppLocationEnv
	username: string
	kodyId: string
	/** Named app; omitted is the package's primary app. */
	appId?: string | null
	restPath?: string | null
	scope?: PackageHostnameScope
}): Promise<PublicPackageAppLocation | null> {
	const packageAppBaseUrl = getPackageAppBaseUrl({ env: input.env })
	if (!packageAppBaseUrl) return null
	const customOrigin = await verifiedAppCustomOrigin(input)
	if (customOrigin) {
		return {
			hostedUrl: buildPackageAppCustomHostnameUrl({
				origin: customOrigin,
				restPath: input.restPath,
			}),
			appBasePath: '',
		}
	}
	return resolveHostedPackageAppLocation({
		packageAppBaseUrl,
		appBaseUrl: packageAppBaseUrl,
		username: input.username,
		kodyId: input.kodyId,
		appId: input.appId,
		restPath: input.restPath,
	})
}

async function verifiedAppCustomOrigin(input: {
	env: Pick<Env, 'APP_DB'>
	username: string
	kodyId: string
	appId?: string | null
	scope?: PackageHostnameScope
}): Promise<string | null> {
	try {
		const mapping = await lookupVerifiedAppCustomHostnameForPackage({
			db: input.env.APP_DB,
			username: input.username,
			kodyId: input.kodyId,
			appId: input.appId,
			scope: input.scope,
		})
		if (!mapping) return null
		return `https://${mapping.hostname}`
	} catch (error) {
		reportHandledError('verified-app-custom-origin', error)
		// The subdomain URL is still the public origin.
		return null
	}
}

/**
 * The app URL a package's code reads in `packageContext` when no request is
 * serving it (execute imports, jobs, webhooks, package invocations): the same
 * canonical location a browser opens, otherwise the inline mount on the app
 * origin. Both fields are null when the package has no app.
 */
export type PackageAppRunLocation = {
	hostedUrl: string | null
	appBasePath: string | null
}

export const noPackageAppRunLocation: PackageAppRunLocation = Object.freeze({
	hostedUrl: null,
	appBasePath: null,
})

export async function resolveCanonicalPackageAppLocation(input: {
	env: PackageAppLocationEnv
	baseUrl: string
	packageName: string
	verifiedHostname?: string | null
	scope?: PackageHostnameScope
}): Promise<PublicPackageAppLocation> {
	const username = getPackageNameScope(input.packageName)
	if (!username) {
		throw new Error(
			`Saved package name "${input.packageName}" must include a username scope.`,
		)
	}
	// Public URLs use the name leaf; kodyId stays identity only.
	const kodyId = getPackageNameLeaf(input.packageName)
	if (input.verifiedHostname === undefined) {
		const canonical = await resolvePublicPackageAppLocation({
			env: input.env,
			username,
			kodyId,
			scope: input.scope,
		})
		if (canonical) return canonical
	}
	const packageAppBaseUrl = getPackageAppBaseUrl({ env: input.env })
	const normalized = normalizeUsername(username)
	if (
		packageAppBaseUrl &&
		input.verifiedHostname &&
		normalized &&
		!getUsernameFormatValidationError(normalized) &&
		kodyId.trim()
	) {
		return {
			hostedUrl: buildPackageAppCustomHostnameUrl({
				origin: `https://${input.verifiedHostname}`,
			}),
			appBasePath: '',
		}
	}
	if (packageAppBaseUrl) {
		return resolveHostedPackageAppLocation({
			packageAppBaseUrl,
			appBaseUrl: packageAppBaseUrl,
			username,
			kodyId,
		})
	}
	const hostedUrl = resolveHostedPackageAppUrl({
		packageAppBaseUrl,
		appBaseUrl: input.baseUrl,
		username,
		kodyId,
	})
	return { hostedUrl, appBasePath: new URL(hostedUrl).pathname }
}

export async function resolvePackageAppRunLocation(input: {
	env: Env
	baseUrl: string
	savedPackage: { name: string; hasApp: boolean }
	scope?: PackageHostnameScope
	verifiedHostname?: string | null
}): Promise<PackageAppRunLocation> {
	if (!input.savedPackage.hasApp) return noPackageAppRunLocation
	return await resolveCanonicalPackageAppLocation({
		env: input.env,
		baseUrl: input.baseUrl,
		packageName: input.savedPackage.name,
		scope: input.scope,
		verifiedHostname: input.verifiedHostname,
	})
}

/**
 * App locations for every package a run may act as (its own package plus the
 * saved packages it imports), keyed by package id, so each package's code
 * reads its own `packageContext.hostedUrl` the same way on every surface.
 */
export async function resolvePackageAppRunLocations(input: {
	env: PackageAppLocationEnv
	baseUrl: string
	packageIds: Iterable<string>
	root?: { packageId: string; location: Promise<PackageAppRunLocation> }
}): Promise<Record<string, PackageAppRunLocation>> {
	const packageIds = [...new Set(input.packageIds)]
	const query = {
		db: input.env.APP_DB,
		packageIds: packageIds.filter((id) => id !== input.root?.packageId),
	}
	const includesCustomHostnames = !!getPackageAppBaseUrl({ env: input.env })
	const { rows, useBatchHostnames } = await listPackageAppLocationRows({
		...query,
		customHostnames: includesCustomHostnames,
	})
		.then((rows) => ({ rows, useBatchHostnames: true }))
		.catch(async (error: unknown) => {
			if (!includesCustomHostnames) throw error
			reportHandledError('verified-app-custom-origin', error)
			const rows = await listPackageAppLocationRows({
				...query,
				customHostnames: false,
			})
			return { rows, useBatchHostnames: false }
		})
	const savedPackages = new Map(
		rows.map((savedPackage) => [savedPackage.id, savedPackage]),
	)
	const entries = await Promise.all(
		packageIds.map(async (packageId) => {
			if (input.root?.packageId === packageId) {
				return [packageId, await input.root.location] as const
			}
			const savedPackage = savedPackages.get(packageId)
			const location =
				savedPackage && Number(savedPackage.has_app) === 1
					? await resolveCanonicalPackageAppLocation({
							env: input.env,
							baseUrl: input.baseUrl,
							packageName: savedPackage.name,
							...(useBatchHostnames && {
								verifiedHostname: savedPackage.hostname,
							}),
						})
					: noPackageAppRunLocation
			return [packageId, location] as const
		}),
	)
	return Object.fromEntries(entries)
}
