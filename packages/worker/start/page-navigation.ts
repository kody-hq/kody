import type { WorkspaceSwitchTarget } from '#universal/org-pages.ts'
/** Presentation identity belongs to the native route, never a second URL matcher. */
const pageNavigationItems = [
	'activity',
	'agents',
	'billing',
	'codemods',
	'collaborators',
	'community-reports',
	'partners',
	'connected-apps',
	'connections',
	'chat',
	'credentials',
	'credits',
	'data',
	'email',
	'execution-contexts',
	'experiments',
	'feedback',
	'feature-flags',
	'files',
	'follows',
	'grants',
	'home',
	'inbox',
	'insights',
	'integrations',
	'jobs',
	'library',
	'members',
	'memories',
	'notifications',
	'organizations',
	'overview',
	'packages',
	'platform-feedback',
	'platform-integrations',
	'starter-templates',
	'profile',
	'profiles',
	'provider-marks',
	'public-profile',
	'apps',
	'repositories',
	'reserved-usernames',
	'roles',
	'secret-providers',
	'security',
	'settings',
	'skills',
	'system-email',
	'teams',
	'usage',
	'users',
	'orgs',
	'waiting',
	'webhooks',
	'workflows',
] as const
export type PageNavigation = {
	rail: 'account' | 'workspace' | 'admin'
	item: (typeof pageNavigationItems)[number]
}
type RouteNavigation = PageNavigation & {
	/** Search param whose value, when it names a rail item, replaces `item`. */
	itemFromSearch?: string
}
function isPageNavigationItem(value: unknown): value is PageNavigation['item'] {
	return (pageNavigationItems as ReadonlyArray<unknown>).includes(value)
}
export type MatchedPageNavigation = PageNavigation & {
	workspaceSwitch?: WorkspaceSwitchTarget
	orgSlug: string | null
	profileSlug?: string
}
declare module '@tanstack/router-core' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface StaticDataRouteOption {
		navigation?: RouteNavigation
		workspaceSwitch?: WorkspaceSwitchTarget & {
			suffix?: ReadonlyArray<string | { param: string; optional?: true }>
		}
	}
}
/**
 * Whether a path is a section's own page (`/@acme/-/jobs`, `/account/billing`)
 * and not a screen opened from one (`/@acme/-/jobs/123`).
 */
export function isSectionRoot(pathname: string) {
	const segments = pathname.split('/').filter(Boolean)
	if (!segments[0]?.startsWith('@')) return segments.length <= 2
	// `/@acme` is the profile; `/@acme/package` and below are one package.
	return segments[1] === '-' ? segments.length <= 3 : segments.length === 1
}
export function pageNavigationForMatches(
	matches: ReadonlyArray<{
		staticData: {
			navigation?: RouteNavigation
			workspaceSwitch?: WorkspaceSwitchTarget & {
				suffix?: ReadonlyArray<string | { param: string; optional?: true }>
			}
		}
		params: unknown
		search?: unknown
	}>,
): MatchedPageNavigation | undefined {
	for (const match of [...matches].reverse()) {
		if (!match.staticData.navigation) continue
		const { itemFromSearch, ...navigation } = match.staticData.navigation
		const searchItem = itemFromSearch
			? (match.search as Record<string, unknown> | undefined)?.[itemFromSearch]
			: undefined
		if (isPageNavigationItem(searchItem)) navigation.item = searchItem
		const params = (match.params ?? {}) as {
			orgSlug?: unknown
			username?: unknown
		}
		const target = match.staticData.workspaceSwitch
		const values = (match.params ?? {}) as Record<string, unknown>
		const rest = target?.suffix
			?.flatMap((segment) => {
				if (typeof segment === 'string') return [segment]
				const value = values[segment.param]
				if (typeof value === 'string') return [encodeURIComponent(value)]
				if (segment.optional && value === undefined) return []
				throw new Error(`Missing workspace switch parameter: ${segment.param}`)
			})
			.join('/')
		return {
			...navigation,
			...(target
				? {
						workspaceSwitch: {
							section: target.section,
							rest: rest || undefined,
						},
					}
				: {}),
			orgSlug: typeof params.orgSlug === 'string' ? params.orgSlug : null,
			...(typeof params.username === 'string'
				? { profileSlug: params.username }
				: {}),
		}
	}
	return undefined
}
