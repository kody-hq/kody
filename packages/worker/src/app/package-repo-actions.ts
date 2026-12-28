import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	buildPackageAppMountSegment,
	buildPackageAppOpenPath,
	buildPackageAppPath,
} from '@kody-internal/shared/public-urls.ts'
import type { PublicCommunityListing } from '#app/community-public.ts'
import type { PackagePageAccess } from '#app/package-page.ts'
import { loadSessionViewer } from '#app/session-info.ts'
import { resolveInternetVisibleApprovedCommit } from '#app/package-app-internet-visible.ts'
import { resolvePublicPackageAppLocation } from '#worker/package-app-public-url.ts'
import { resolvePackageAppOrgOwnerByHandle } from '#app/package-app-owner.ts'
import { viewerCanExecutePackageApp } from '#worker/authorization/package-viewer-access.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { ViewerListingInstall } from '#universal/community-public-types.ts'
import type { AccountPackageDetail } from '#universal/loader-data.ts'
import type {
	PackageAppInstallTarget,
	PackageRepoActions,
} from '#universal/package-repo-actions.ts'
import { buildPackageIdentityIconUrl } from '#universal/identity-icon-urls.ts'
import { routes } from '#universal/routes.ts'
import { getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import { resolveSavedPackageForPackageAppSlug } from '#worker/package-invocations/module-artifacts.ts'
import { listSavedPackageNamedAppIds } from '#worker/package-registry/repo.ts'
import { buildPackagePublishApprovalPath } from '#worker/package-registry/package-publish-lock.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import {
	listPackageAppIds,
	selectPackageApp,
} from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { packageAppDefaultId } from '@kody-internal/shared/package-app-id.ts'

function buildSourceAheadPublishHref(input: {
	username: string
	kodyId: string
	headCommit: string | null | undefined
}) {
	if (input.headCommit) {
		return buildPackagePublishApprovalPath({
			username: input.username,
			kodyId: input.kodyId,
			commit: input.headCommit,
		})
	}
	return routes.communityPackageApprovePublish.href({
		username: input.username,
		kodyId: input.kodyId,
	})
}

/**
 * One action model for every package tab (Repo frame, Files payload, Settings
 * shell and API). The fork login link returns to the Repo tab, so the model
 * stays the same for every anonymous visitor and the anonymous files payload
 * remains shareable.
 */
export type PackageRepoOwnerPackageActions = {
	hasApp: boolean
	listingNeedsRepublish?: boolean
	/**
	 * Default-branch HEAD is newer than `published_commit`. Set for saved
	 * packages even when there is no community listing yet — owners still need
	 * Publish changes on the Repo tab.
	 */
	sourceAhead?: boolean
	headCommit?: string | null
}

export function buildPackageRepoActions(input: {
	username: string
	kodyId: string
	listing: PublicCommunityListing | null
	/** Page-level overlay; wins over the listing row's copy when both exist. */
	viewerInstall?: ViewerListingInstall | null
	viewerIsOwner: boolean
	viewerCanManage: boolean
	loggedIn: boolean
	/**
	 * Signed-in viewer holds package:read on a saved package with no listing.
	 * They may fork it; the fork grants nothing on this package.
	 */
	viewerCanForkSource?: boolean
	ownerPackage: PackageRepoOwnerPackageActions | null
	/** Set when the page names a followable package or plain repo. */
	follow?: { kind: 'package' | 'repo'; viewerFollowing: boolean } | null
	/**
	 * Overrides the owner Open app href. The page loader sets this to the
	 * `/open` handoff path or the canonical hosted origin for readers.
	 */
	packageAppHref?: string | null
	/** Canonical kody.run or custom-domain URL, when one exists. */
	packageAppOriginHref?: string | null
}): PackageRepoActions {
	const { listing } = input
	const repoHref = routes.communityPackage.href({
		username: input.username,
		kodyId: input.kodyId,
	})
	const fork =
		listing && !input.viewerIsOwner
			? {
					listingId: listing.id,
					trusted: listing.trusted,
					loggedIn: input.loggedIn,
					loginHref: routes.login.href(null, {
						searchParams: { redirectTo: repoHref },
					}),
					viewerInstall: input.viewerInstall ?? listing.viewerInstall ?? null,
				}
			: !listing && input.viewerCanForkSource && input.loggedIn
				? {
						listingId: null,
						source: { username: input.username, kodyId: input.kodyId },
						...(input.viewerIsOwner ? { viewerIsOwner: true } : {}),
						trusted: false,
						loggedIn: true,
						loginHref: routes.login.href(null, {
							searchParams: { redirectTo: repoHref },
						}),
						viewerInstall: null,
					}
				: null
	const listingAhead = listing?.sourceAhead === true
	const ownerAhead = input.ownerPackage?.sourceAhead === true
	const publishHref =
		input.viewerCanManage && (listingAhead || ownerAhead)
			? buildSourceAheadPublishHref({
					username: listing?.ownerUsername ?? input.username,
					kodyId: listing?.kodyId ?? input.kodyId,
					headCommit: listingAhead
						? listing?.headCommit
						: (input.ownerPackage?.headCommit ?? null),
				})
			: null
	const packageAppHref =
		input.packageAppHref !== undefined
			? input.packageAppHref
			: input.viewerIsOwner && input.ownerPackage?.hasApp === true
				? buildPackageAppOpenPath({
						username: input.username,
						kodyId: input.kodyId,
					})
				: null
	const follow = input.follow
		? {
				kind: input.follow.kind,
				loggedIn: input.loggedIn,
				loginHref: routes.login.href(null, {
					searchParams: { redirectTo: repoHref },
				}),
				repoHref,
				following: input.loggedIn && input.follow.viewerFollowing,
			}
		: null
	return {
		fork,
		publishHref,
		packageAppHref,
		packageAppOriginHref: input.packageAppOriginHref ?? null,
		follow,
	}
}

type PackageAppLinkFlags = {
	hasApp: boolean
}

/**
 * Href for the single "Open app" control.
 *
 * Someone who may run the app (`app:execute`) gets the self-describing
 * handoff path `/@{user}/packages/{name}/open`, which mints a session token
 * and redirects to the hosted origin from
 * {@link resolvePublicPackageAppLocation} (verified app custom hostname when
 * one exists, else `{username}.kody.run/{name}`). Readers who cannot execute
 * get that hosted URL only when the app is approved for anonymous serving.
 * Inline deployments (no `PACKAGE_APP_BASE_URL`) keep the path mount. There
 * is no second host button: `packageAppOriginHref` stays null.
 */
export async function resolvePackageAppLinks(input: {
	env: Env
	username: string
	kodyId: string
	/** Named app of the package; omitted is the `default` app. */
	appId?: string | null
	/**
	 * Precomputed `app:execute`. When omitted and `viewer` is set, this
	 * function checks. `false` means the caller already knows they cannot run it.
	 */
	viewerMayRun?: boolean
	viewer?: Pick<McpUserContext, 'userId' | 'username'> | null
	hasPackage: boolean
	ownerUserId?: string
	hasApp?: boolean
}): Promise<{
	packageAppHref: string | null
	packageAppOriginHref: string | null
} | null> {
	const flags = await loadPackageAppLinkFlags(input)
	if (!flags) return null
	if (!flags.hasApp) {
		return { packageAppHref: null, packageAppOriginHref: null }
	}
	const mayRun =
		input.viewerMayRun === true ||
		(input.viewerMayRun === undefined && input.viewer
			? await viewerMayRunPackageApp(input)
			: false)
	const pathHref = buildPackageAppPath({
		username: input.username,
		kodyId: input.kodyId,
		appId: input.appId,
	})
	const openHref = buildPackageAppOpenPath({
		username: input.username,
		kodyId: input.kodyId,
		appId: input.appId,
	})
	const packageAppOrigin = getPackageAppBaseUrl({ env: input.env })
	if (!packageAppOrigin) {
		// Inline deploy: the app origin serves the package. Stay on the bare
		// mount so client routers match packageAppBasePath. /open is only for
		// handoff onto a separate hosted origin.
		const publiclyServable = mayRun ? false : await appIsPubliclyServable(input)
		return {
			packageAppHref: mayRun || publiclyServable ? pathHref : null,
			packageAppOriginHref: null,
		}
	}
	if (mayRun) {
		return {
			packageAppHref: openHref,
			packageAppOriginHref: null,
		}
	}
	if (!(await appIsPubliclyServable(input))) {
		return { packageAppHref: null, packageAppOriginHref: null }
	}
	const canonical =
		(
			await resolvePublicPackageAppLocation({
				env: input.env,
				username: input.username,
				kodyId: input.kodyId,
				appId: input.appId,
			})
		)?.hostedUrl ?? null
	return { packageAppHref: canonical, packageAppOriginHref: null }
}

async function appIsPubliclyServable(input: {
	env: Env
	username: string
	kodyId: string
	ownerUserId?: string
}): Promise<boolean> {
	try {
		const ownerUserId = await resolveLinkOwnerUserId(input)
		if (!ownerUserId) return false
		const lookup = await resolveSavedPackageForPackageAppSlug({
			db: input.env.APP_DB,
			userId: ownerUserId,
			slug: input.kodyId,
		})
		return Boolean(
			await resolveInternetVisibleApprovedCommit({
				env: input.env,
				lookup,
			}),
		)
	} catch (error) {
		reportHandledError('app-is-publicly-servable', error)
		return false
	}
}

async function viewerMayRunPackageApp(input: {
	env: Env
	username: string
	kodyId: string
	ownerUserId?: string
	viewer?: Pick<McpUserContext, 'userId' | 'username'> | null
}): Promise<boolean> {
	if (!input.viewer) return false
	try {
		const ownerUserId = await resolveLinkOwnerUserId(input)
		if (!ownerUserId) return false
		const lookup = await resolveSavedPackageForPackageAppSlug({
			db: input.env.APP_DB,
			userId: ownerUserId,
			slug: input.kodyId,
		})
		if (!lookup?.savedPackage.hasApp) return false
		return await viewerCanExecutePackageApp({
			env: input.env,
			viewer: input.viewer,
			ownerId: ownerUserId,
			appId: lookup.savedPackage.id,
		})
	} catch (error) {
		reportHandledError('viewer-may-run-package-app', error)
		return false
	}
}

async function resolveLinkOwnerUserId(input: {
	env: Env
	username: string
	ownerUserId?: string
}): Promise<string | null> {
	if (input.ownerUserId) return input.ownerUserId
	const org = await resolvePackageAppOrgOwnerByHandle({
		env: input.env,
		handle: input.username,
	})
	return org?.userId ?? null
}

async function loadPackageAppLinkFlags(input: {
	env: Env
	username: string
	kodyId: string
	hasPackage: boolean
	ownerUserId?: string
	hasApp?: boolean
}): Promise<PackageAppLinkFlags | null> {
	if (typeof input.hasApp === 'boolean') {
		return { hasApp: input.hasApp }
	}
	if (!input.hasPackage) return { hasApp: false }
	try {
		const ownerUserId = await resolveLinkOwnerUserId(input)
		if (!ownerUserId) return { hasApp: false }
		const lookup = await resolveSavedPackageForPackageAppSlug({
			db: input.env.APP_DB,
			userId: ownerUserId,
			slug: input.kodyId,
		})
		return { hasApp: lookup?.savedPackage.hasApp === true }
	} catch (error) {
		reportHandledError('load-package-app-link-flags', error)
		return null
	}
}

type PageForRepoActions = Extract<
	PackagePageAccess<
		Pick<AccountPackageDetail, 'hasApp' | 'publishedCommit'> &
			Partial<
				Pick<
					AccountPackageDetail,
					'listingNeedsRepublish' | 'pendingCommit' | 'pendingCommitKnown'
				>
			>
	>,
	{ kind: 'page' }
>

function ownerPackageSourceAhead(
	ownerPackage: NonNullable<PageForRepoActions['ownerPackage']>,
): boolean {
	if (!ownerPackage.pendingCommitKnown) return false
	if (!ownerPackage.pendingCommit) return false
	return ownerPackage.pendingCommit !== ownerPackage.publishedCommit
}

export async function buildPackageRepoActionsForPage(
	page: PageForRepoActions,
	env: Env,
	request: Request,
) {
	const owner = page.ownerPackage
	const actions = buildPackageRepoActions({
		username: page.username,
		kodyId: page.kodyId,
		listing: page.listing?.listing ?? null,
		viewerInstall: page.listing?.viewerInstall,
		viewerIsOwner: page.viewerIsOwner,
		viewerCanManage: page.viewerCanManage,
		loggedIn: page.loggedIn,
		viewerCanForkSource:
			page.viewerIsOwner && page.loggedIn && page.hasPackage && !page.listing,
		ownerPackage: owner
			? {
					hasApp: owner.hasApp,
					listingNeedsRepublish: owner.listingNeedsRepublish,
					sourceAhead: ownerPackageSourceAhead(owner),
					headCommit: owner.pendingCommit,
				}
			: null,
		follow: page.followTarget
			? {
					kind: page.followTarget.kind,
					viewerFollowing: page.viewerFollowing === true,
				}
			: null,
	})
	const links = await resolvePackageAppLinks({
		env,
		username: page.username,
		kodyId: page.kodyId,
		viewerMayRun: page.viewerMayRun === true,
		hasPackage: page.hasPackage,
		ownerUserId: page.ownerUserId,
		hasApp: owner ? owner.hasApp : undefined,
	})
	if (!links) return actions
	let packageAppInstall: PackageAppInstallTarget | null = null
	let packageNamedApps: PackageRepoActions['packageNamedApps']
	// Install is for a signed-in viewer of a hosted deployment; Open links
	// for named apps go to everyone who gets the default app's link.
	const mayInstall =
		Boolean(links.packageAppHref) &&
		page.loggedIn &&
		Boolean(getPackageAppBaseUrl({ env })) &&
		Boolean((await loadSessionViewer(request, env)).user)
	const manifest = mayInstall
		? await loadPackageAppInstallManifest(page, env)
		: undefined
	if (mayInstall) {
		packageAppInstall = await resolvePackageAppInstallTarget(
			page,
			env,
			manifest,
			null,
		)
	}
	const namedAppIds = !links.packageAppHref
		? []
		: manifest
			? listPackageAppIds(manifest).filter(
					(appId) => appId !== packageAppDefaultId,
				)
			: await loadPackageNamedAppIds(page, env)
	if (namedAppIds.length > 0) {
		// Each named app opens and installs on its own, as `leaf@app`.
		packageNamedApps = (
			await Promise.all(
				namedAppIds.map(async (appId) => {
					const [appLinks, install] = await Promise.all([
						resolvePackageAppLinks({
							env,
							username: page.username,
							kodyId: page.kodyId,
							appId,
							viewerMayRun: page.viewerMayRun === true,
							hasPackage: page.hasPackage,
							ownerUserId: page.ownerUserId,
							hasApp: true,
						}),
						mayInstall && manifest
							? resolvePackageAppInstallTarget(page, env, manifest, appId)
							: null,
					])
					return appLinks?.packageAppHref
						? { appId, openHref: appLinks.packageAppHref, install }
						: null
				}),
			)
		).filter((app) => app !== null)
	}
	return {
		...actions,
		...links,
		packageAppInstall,
		...(packageNamedApps?.length && { packageNamedApps }),
	}
}

async function resolvePackageAppInstallTarget(
	page: PageForRepoActions,
	env: Env,
	manifest: AuthoredPackageJson | null | undefined,
	appId: string | null,
): Promise<PackageAppInstallTarget | null> {
	const location = await resolvePublicPackageAppLocation({
		env,
		username: page.username,
		kodyId: page.kodyId,
		appId,
	})
	if (!location) return null
	const listing = page.listing?.listing ?? null
	const publishedCommit = page.ownerPackage?.publishedCommit ?? null
	const appOrigin = new URL(location.hostedUrl).origin
	// Undefined when the manifest could not load: Install still works with
	// the package icon.
	const desktop = manifest
		? (selectPackageApp(manifest, appId)?.kody.app?.desktop ?? null)
		: manifest
	const installName = buildPackageAppMountSegment({
		kodyId: page.kodyId,
		appId,
	})
	const listingName = listing?.name.trim()
	const name =
		desktop?.name ||
		(!appId &&
		listingName &&
		listingName !== page.kodyId &&
		!/^@[^/]+\//.test(listingName)
			? listingName
			: null)
	return {
		owner: page.username,
		packageName: installName,
		name:
			name ??
			installName
				.replace(
					/(?:^|[-@])([a-z0-9])/g,
					(_, initial: string) => ` ${initial.toUpperCase()}`,
				)
				.trim(),
		nameFromWebManifest: !name,
		appOrigin,
		installIconUrl: desktop?.icon
			? new URL(`${location.appBasePath}${desktop.icon}`, appOrigin).href
			: null,
		// Left out when the manifest could not load, so the desktop app keeps
		// the menu bar it already has.
		menuBar: desktop === undefined ? undefined : (desktop?.menuBar ?? null),
		...(desktop !== undefined && {
			desktop: desktop
				? {
						window: desktop.window,
						backgroundColor: desktop.backgroundColor,
						menu: desktop.menu,
					}
				: null,
		}),
		iconUrl:
			listing?.iconUrl ??
			(publishedCommit
				? buildPackageIdentityIconUrl({
						username: page.username,
						kodyId: page.kodyId,
						iconCommit: publishedCommit,
					})
				: null),
	}
}

/** Named apps recorded at publish; empty when the read fails. */
async function loadPackageNamedAppIds(page: PageForRepoActions, env: Env) {
	try {
		const found = await resolveSavedPackageForPackageAppSlug({
			db: env.APP_DB,
			userId: page.ownerUserId,
			slug: page.kodyId,
		})
		if (!found) return []
		const byPackageId = await listSavedPackageNamedAppIds(
			env.APP_DB,
			page.ownerUserId as OwnerId,
		)
		return (byPackageId.get(found.savedPackage.id) ?? []).filter(
			(appId) => appId !== packageAppDefaultId,
		)
	} catch (error) {
		reportHandledError('package-repo-actions-named-apps', error)
		return []
	}
}

/**
 * The published manifest Install reads `kody.app.desktop` from. Null when the
 * package is gone; undefined when it cannot load, and Install still works
 * with the package icon.
 */
async function loadPackageAppInstallManifest(
	page: PageForRepoActions,
	env: Env,
) {
	try {
		const found = await resolveSavedPackageForPackageAppSlug({
			db: env.APP_DB,
			userId: page.ownerUserId,
			slug: page.kodyId,
		})
		if (!found) return null
		const { manifest } = await loadPackageManifestBySourceId({
			env,
			baseUrl: env.APP_BASE_URL,
			userId: page.ownerUserId,
			sourceId: found.savedPackage.sourceId,
		})
		return manifest
	} catch (error) {
		console.warn(
			'package-app-desktop-settings-failed: Install uses the package icon and keeps any menu bar',
			{
				owner: page.username,
				kodyId: page.kodyId,
				error,
			},
		)
		return undefined
	}
}
