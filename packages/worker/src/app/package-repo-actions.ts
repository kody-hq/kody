import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	buildPackageAppOpenPath,
	buildPackageAppPath,
} from '@kody-internal/shared/public-urls.ts'
import type { PublicCommunityListing } from '#app/community-public.ts'
import type { PackagePageAccess } from '#app/package-page.ts'
import { resolveInternetVisibleApprovedCommit } from '#app/package-app-internet-visible.ts'
import { resolvePublicPackageAppLocation } from '#worker/package-app-public-url.ts'
import { resolvePackageAppOrgOwnerByHandle } from '#app/package-app-owner.ts'
import { viewerCanExecutePackageApp } from '#app/package-viewer-access.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { ViewerListingInstall } from '#universal/community-public-types.ts'
import type {
	PackageAppInstallTarget,
	PackageRepoActions,
} from '#universal/package-repo-actions.ts'
import { buildPackageIdentityIconUrl } from '#universal/identity-icon-urls.ts'
import { routes } from '#universal/routes.ts'
import { getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import { resolveSavedPackageForPackageAppSlug } from '#worker/package-invocations/module-artifacts.ts'
import { buildPackagePublishApprovalPath } from '#worker/package-registry/package-publish-lock.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'

export function buildSourceAheadPublishHref(input: {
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
export const resolvePackageAppLinks = Effect.fn(
	'package-repo-actions.resolvePackageAppLinks',
)(function* (input: {
	env: Env
	username: string
	kodyId: string
	/**
	 * Precomputed `app:execute`. When omitted and `viewer` is set, this
	 * function checks. `false` means the caller already knows they cannot run it.
	 */
	viewerMayRun?: boolean
	viewer?: Pick<McpUserContext, 'userId' | 'username'> | null
	hasPackage: boolean
	ownerUserId?: string
	hasApp?: boolean
}): Effect.fn.Return<
	{
		packageAppHref: string | null
		packageAppOriginHref: string | null
	} | null,
	unknown
> {
	const flags = yield* loadPackageAppLinkFlags(input)
	if (!flags) return null
	if (!flags.hasApp) {
		return { packageAppHref: null, packageAppOriginHref: null }
	}
	const mayRun =
		input.viewerMayRun === true ||
		(input.viewerMayRun === undefined && input.viewer
			? yield* viewerMayRunPackageApp(input)
			: false)
	const pathHref = buildPackageAppPath({
		username: input.username,
		kodyId: input.kodyId,
	})
	const openHref = buildPackageAppOpenPath({
		username: input.username,
		kodyId: input.kodyId,
	})
	const packageAppOrigin = getPackageAppBaseUrl({ env: input.env })
	if (!packageAppOrigin) {
		// Inline deploy: the app origin serves the package. Stay on the bare
		// mount so client routers match packageAppBasePath. /open is only for
		// handoff onto a separate hosted origin.
		const publiclyServable = mayRun
			? false
			: yield* appIsPubliclyServable(input)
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
	const publiclyServable = yield* appIsPubliclyServable(input)
	const canonical =
		(yield* legacy(
			'package-app-public-url.resolvePublicPackageAppLocation',
			() =>
				resolvePublicPackageAppLocation({
					env: input.env,
					username: input.username,
					kodyId: input.kodyId,
				}),
		))?.hostedUrl ?? null
	if (publiclyServable && canonical) {
		return {
			packageAppHref: canonical,
			packageAppOriginHref: null,
		}
	}
	return { packageAppHref: null, packageAppOriginHref: null }
})

const appIsPubliclyServable = Effect.fn(
	'package-repo-actions.appIsPubliclyServable',
)(function* (input: {
	env: Env
	username: string
	kodyId: string
	ownerUserId?: string
}): Effect.fn.Return<boolean, unknown> {
	return yield* Effect.gen(function* () {
		const ownerUserId = yield* resolveLinkOwnerUserId(input)
		if (!ownerUserId) return false
		const lookup = yield* legacy(
			'module-artifacts.resolveSavedPackageForPackageAppSlug',
			() =>
				resolveSavedPackageForPackageAppSlug({
					db: input.env.APP_DB,
					userId: ownerUserId,
					slug: input.kodyId,
				}),
		)
		return Boolean(
			yield* resolveInternetVisibleApprovedCommit({
				env: input.env,
				lookup,
			}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				return false
			}),
		),
	)
})

const viewerMayRunPackageApp = Effect.fn(
	'package-repo-actions.viewerMayRunPackageApp',
)(function* (input: {
	env: Env
	username: string
	kodyId: string
	ownerUserId?: string
	viewer?: Pick<McpUserContext, 'userId' | 'username'> | null
}): Effect.fn.Return<boolean, unknown> {
	if (!input.viewer) return false
	return yield* Effect.gen(function* () {
		const ownerUserId = yield* resolveLinkOwnerUserId(input)
		if (!ownerUserId) return false
		const lookup = yield* legacy(
			'module-artifacts.resolveSavedPackageForPackageAppSlug',
			() =>
				resolveSavedPackageForPackageAppSlug({
					db: input.env.APP_DB,
					userId: ownerUserId,
					slug: input.kodyId,
				}),
		)
		if (!lookup?.savedPackage.hasApp) return false
		return yield* viewerCanExecutePackageApp({
			env: input.env,
			viewer: input.viewer!,
			ownerId: ownerUserId,
			appId: lookup.savedPackage.id,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				return false
			}),
		),
	)
})

const resolveLinkOwnerUserId = Effect.fn(
	'package-repo-actions.resolveLinkOwnerUserId',
)(function* (input: {
	env: Env
	username: string
	ownerUserId?: string
}): Effect.fn.Return<string | null, unknown> {
	if (input.ownerUserId) return input.ownerUserId
	const org = yield* resolvePackageAppOrgOwnerByHandle({
		env: input.env,
		handle: input.username,
	})
	return org?.userId ?? null
})

const loadPackageAppLinkFlags = Effect.fn(
	'package-repo-actions.loadPackageAppLinkFlags',
)(function* (input: {
	env: Env
	username: string
	kodyId: string
	hasPackage: boolean
	ownerUserId?: string
	hasApp?: boolean
}): Effect.fn.Return<PackageAppLinkFlags | null, unknown> {
	if (typeof input.hasApp === 'boolean') {
		return { hasApp: input.hasApp }
	}
	if (!input.hasPackage) return { hasApp: false }
	return yield* Effect.gen(function* () {
		const ownerUserId = yield* resolveLinkOwnerUserId(input)
		if (!ownerUserId) return { hasApp: false }
		const lookup = yield* legacy(
			'module-artifacts.resolveSavedPackageForPackageAppSlug',
			() =>
				resolveSavedPackageForPackageAppSlug({
					db: input.env.APP_DB,
					userId: ownerUserId,
					slug: input.kodyId,
				}),
		)
		return { hasApp: lookup?.savedPackage.hasApp === true }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				return null
			}),
		),
	)
})

function ownerPackageSourceAhead(ownerPackage: {
	pendingCommitKnown: boolean
	pendingCommit: string | null
	publishedCommit: string | null
}): boolean {
	if (!ownerPackage.pendingCommitKnown) return false
	if (!ownerPackage.pendingCommit) return false
	return ownerPackage.pendingCommit !== ownerPackage.publishedCommit
}

export const buildPackageRepoActionsForPage = Effect.fn(
	'package-repo-actions.buildPackageRepoActionsForPage',
)(function* (page: Extract<PackagePageAccess, { kind: 'page' }>, env: Env) {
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
	const links = yield* resolvePackageAppLinks({
		env,
		username: page.username,
		kodyId: page.kodyId,
		viewerMayRun: page.viewerMayRun === true,
		hasPackage: page.hasPackage,
		ownerUserId: page.ownerUserId,
		hasApp: owner ? owner.hasApp : undefined,
	})
	if (!links) return actions
	return {
		...actions,
		...links,
		packageAppInstall: links.packageAppHref
			? yield* resolvePackageAppInstallTarget(page, env)
			: null,
	}
})

const resolvePackageAppInstallTarget = Effect.fn(
	'package-repo-actions.resolvePackageAppInstallTarget',
)(function* (
	page: Extract<PackagePageAccess, { kind: 'page' }>,
	env: Env,
): Effect.fn.Return<PackageAppInstallTarget | null, unknown> {
	const location = yield* legacy(
		'package-app-public-url.resolvePublicPackageAppLocation',
		() =>
			resolvePublicPackageAppLocation({
				env,
				username: page.username,
				kodyId: page.kodyId,
			}),
	)
	if (!location) return null
	const listing = page.listing?.listing ?? null
	const publishedCommit = page.ownerPackage?.publishedCommit ?? null
	const appOrigin = new URL(location.hostedUrl).origin
	const desktop = yield* loadPackageAppDesktopSettings(page, env)
	return {
		owner: page.username,
		packageName: page.kodyId,
		name: listing?.name ?? page.ownerPackage?.name ?? page.kodyId,
		appOrigin,
		installIconUrl: desktop?.icon
			? new URL(`${location.appBasePath}${desktop.icon}`, appOrigin).href
			: null,
		// Left out when the manifest could not load, so the desktop app keeps
		// the menu bar it already has.
		menuBar: desktop === undefined ? undefined : (desktop?.menuBar ?? null),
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
})

/**
 * `kody.app.desktop` from the published manifest, null when it declares none.
 * Permanent: undefined when it cannot load, and Install still works with the
 * package icon.
 */
const loadPackageAppDesktopSettings = Effect.fn(
	'package-repo-actions.loadPackageAppDesktopSettings',
)(function* (page: Extract<PackagePageAccess, { kind: 'page' }>, env: Env) {
	return yield* Effect.gen(function* () {
		const found = yield* legacy(
			'module-artifacts.resolveSavedPackageForPackageAppSlug',
			() =>
				resolveSavedPackageForPackageAppSlug({
					db: env.APP_DB,
					userId: page.ownerUserId,
					slug: page.kodyId,
				}),
		)
		if (!found) return null
		const { manifest } = yield* legacy(
			'source.loadPackageManifestBySourceId',
			() =>
				loadPackageManifestBySourceId({
					env,
					baseUrl: env.APP_BASE_URL,
					userId: page.ownerUserId,
					sourceId: found.savedPackage.sourceId,
				}),
		)
		return manifest.kody.app?.desktop ?? null
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				console.warn(
					'package-app-desktop-settings-failed: Install uses the package icon and keeps any menu bar',
					{
						owner: page.username,
						kodyId: page.kodyId,
						error,
					},
				)
				return undefined
			}),
		),
	)
})
