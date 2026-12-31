import { dnsSafeUsernamePattern } from '@kody-internal/shared/public-urls.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'

/**
 * Account sections that own organization resources. Person pages (login,
 * passkeys, email claims, experiments) stay on `/account`. Billing and usage
 * belong to the organization itself and have their own routes (see
 * `parseOrgBillingPath` and `parseOrgUsagePath`).
 */
const orgOwnedAccountSections = [
	'activity',
	'agents',
	'apps',
	'chat',
	'credentials',
	'dev-mockups',
	'email',
	'execution-contexts',
	'files',
	'follows',
	'home',
	'integrations',
	'jobs',
	'library',
	'mcp-servers',
	'memories',
	'profiles',
	'repositories',
	'skills',
	'secret-providers',
	'secrets',
	'waiting',
	'webhooks',
	'workflows',
] as const

export type OrgOwnedAccountSection = (typeof orgOwnedAccountSections)[number]

const orgOwnedSectionSet: ReadonlySet<string> = new Set(orgOwnedAccountSections)

/**
 * Sections whose org URL is only the index plus the listed nested pages.
 * Other nested paths stay on other routes.
 */
const exactOrgSections: ReadonlyMap<string, ReadonlySet<string>> = new Map([
	['apps', new Set<string>()],
	['chat', new Set<string>()],
	['follows', new Set<string>()],
	['home', new Set<string>()],
	['library', new Set<string>()],
	['repositories', new Set(['new', 'builds'])],
	['webhooks', new Set<string>()],
	['skills', new Set<string>()],
])

function isNestedPathOutsideExactSection(section: string, rest: string) {
	if (section === 'repositories' && /^builds\/[^/]+$/.test(rest)) return false
	const allowed = exactOrgSections.get(section)
	return Boolean(allowed && rest && !allowed.has(rest))
}

export type OrganizationSummary = {
	slug: string
	displayName: string | null
	role: OrgRole | null
	/** Signup organization (org id equals the person id). Not a user-facing label. */
	personal: boolean
	/** Team-org avatar. Signup organizations use the viewer's photo instead. */
	avatarUrl?: string | null
}

export type OrgSwitcherEntry =
	| { kind: 'org'; org: OrganizationSummary; showRole: boolean }
	| { kind: 'create' }
	| { kind: 'invites'; count: number }

/**
 * GitLab-style separator between an organization slug and its section pages.
 * Keeps `/@owner/<kody-id>` free for canonical package URLs. Bare `-` is not a
 * valid kody.id (`kodyPackageIdPattern`), so this segment cannot collide.
 */
const orgPageSeparator = '-'

/** Organization slugs use {@link dnsSafeUsernamePattern} (3–32, DNS-safe). */
export function isOrganizationSlug(value: string) {
	return dnsSafeUsernamePattern.test(value)
}

export function isOrgOwnedAccountSection(
	section: string,
): section is OrgOwnedAccountSection {
	return orgOwnedSectionSet.has(section)
}

export type ParsedOrgResourcePath = {
	slug: string
	section: OrgOwnedAccountSection
	rest: string
}

/**
 * `/@acme/-/secrets/new` → slug, section, rest. Package-app and webhook
 * ingress stay at `/@owner/packages/…` and `/@owner/webhooks/…` (no `/-/`).
 */
export function parseOrgResourcePath(
	pathname: string,
): ParsedOrgResourcePath | null {
	const match = /^\/@([^/]+)\/-\/([^/]+)(\/.*)?$/.exec(pathname)
	if (!match) return null
	const slug = match[1] ?? ''
	const section = match[2] ?? ''
	const rest = (match[3] ?? '').replace(/^\//, '').replace(/\/$/, '')
	if (!isOrganizationSlug(slug) || !isOrgOwnedAccountSection(section)) {
		return null
	}
	if (isNestedPathOutsideExactSection(section, rest)) return null
	return { slug, section, rest }
}

/**
 * The org section an org-bound URL belongs to: `/@slug/-/<section>…`
 * or the memories download. Billing, usage, and
 * management URLs are org-bound but are not sections.
 */
export function orgOwnedSectionForPath(
	pathname: string,
): OrgOwnedAccountSection | null {
	return (
		parseOrgResourcePath(pathname)?.section ??
		(pathname === '/account/memories-export.json' ? 'memories' : null)
	)
}

/**
 * `/@acme/-/billing` and its checkout success page.
 * Subscriptions are stored per organization (not per person like resource
 * sections), so billing binds team organizations as well as the signup one.
 */
export function parseOrgBillingPath(pathname: string): { slug: string } | null {
	const match =
		/^\/@([^/]+)\/-\/billing(?:\/success|\/move-plan|\/checkout)?\/?$/.exec(
			pathname,
		)
	const slug = match?.[1] ?? ''
	return isOrganizationSlug(slug) ? { slug } : null
}

export function orgBillingPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/billing`
}

/**
 * `/@acme/-/usage`. Entitlement usage and prepaid
 * credits are stored per organization (same `user_id` column as billing), so
 * usage binds team organizations as well as the signup one.
 */
export function parseOrgUsagePath(pathname: string): { slug: string } | null {
	const match = /^\/@([^/]+)\/-\/usage\/?$/.exec(pathname)
	const slug = match?.[1] ?? ''
	return isOrganizationSlug(slug) ? { slug } : null
}

/**
 * `/@acme/-/approvals/:bundleId`: an approval bundle made for
 * one person in the organization.
 */
function parseOrgApprovalBundlePath(
	pathname: string,
): { slug: string; bundleId: string } | null {
	const match = /^\/@([^/]+)\/-\/approvals\/([^/.]+)\/?$/.exec(pathname)
	const slug = match?.[1] ?? ''
	const bundleId = match?.[2] ?? ''
	return isOrganizationSlug(slug) && bundleId ? { slug, bundleId } : null
}

export function orgSessionInsightsPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/settings/session-insights`
}

export function orgUsagePath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/usage`
}

/** Credits section of the organization usage page. */
export function orgUsageCreditsPath(slug: string) {
	return `${orgUsagePath(slug)}#credits`
}

/** Anchor of the usage page's per-package credit breakdown. */
export const whereItWentSectionId = 'where-it-went'

export function orgUsageWhereItWentPath(slug: string) {
	return `${orgUsagePath(slug)}#${whereItWentSectionId}`
}

/**
 * `/@acme/-/credits`: the organization's credit
 * balance, budgets, and full ledger. Open to every member; the ledger and
 * balance need `billing:read`, everyone else sees only their own budget.
 */
export function parseOrgCreditsPath(pathname: string): { slug: string } | null {
	const match = /^\/@([^/]+)\/-\/credits\/?$/.exec(pathname)
	const slug = match?.[1] ?? ''
	return isOrganizationSlug(slug) ? { slug } : null
}

export function orgCreditsPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/credits`
}

/**
 * `/@acme/-/overview`: the dashboard for personal and team workspaces.
 */
export function parseOrgOverviewPath(
	pathname: string,
): { slug: string } | null {
	const match = /^\/@([^/]+)\/-\/overview\/?$/.exec(pathname)
	const slug = match?.[1] ?? ''
	return isOrganizationSlug(slug) ? { slug } : null
}

/** `/@slug?view=home`: a member's org home when the org's page is public. */
export const orgHomeView = 'home'

export function orgHomeHref(slug: string) {
	return `/@${slug}?view=${orgHomeView}`
}

export function workspaceStartPath(slug: string) {
	return orgResourcePath(slug, 'home')
}

export function workspaceLibraryPath(slug: string, work?: string) {
	const path = orgResourcePath(slug, 'library')
	return work ? path + '?' + new URLSearchParams({ work }) : path
}

export function orgOverviewPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/overview`
}

/** Slug of `/@slug` or `/@slug/...`, when the first segment is a handle. */
export function orgSlugFromPathname(pathname: string) {
	const match = /^\/@([^/]+)(?:\/|$)/.exec(pathname)
	const slug = match?.[1] ?? ''
	return isOrganizationSlug(slug) ? slug : null
}

export function orgResourcePath(
	slug: string,
	section: OrgOwnedAccountSection,
	rest = '',
) {
	const suffix = rest.replace(/^\/+|\/+$/g, '')
	const base = `/@${slug}/${orgPageSeparator}/${section}`
	return suffix ? `${base}/${suffix}` : base
}

/**
 * Canonical `/@slug/-/<section>` URL for an account-shaped section path.
 * Loaders still parse the `/account/...` shape (see {@link accountAliasPath});
 * links use this so they do not point at a path that no longer has a route.
 * JSON, package detail, and person-only pages are not org section links.
 */
export function orgResourcePathForAccountPath(
	pathname: string,
	personalSlug: string,
) {
	if (!isOrganizationSlug(personalSlug)) return null
	const normalized =
		pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
	if (normalized === '/account/packages') {
		return orgResourcePath(personalSlug, 'repositories')
	}
	if (
		normalized === '/account/billing' ||
		normalized === '/account/billing/success'
	) {
		const step = normalized.slice('/account/billing'.length).replace(/^\//, '')
		return step
			? `${orgBillingPath(personalSlug)}/${step}`
			: orgBillingPath(personalSlug)
	}
	if (normalized === '/account/usage' || normalized === '/account/credits') {
		return orgUsagePath(personalSlug)
	}
	const match = /^\/account\/([^/]+)(\/.*)?$/.exec(normalized)
	if (!match) return null
	const section = match[1] ?? ''
	if (section.endsWith('.json') || section === 'packages') return null
	if (!isOrgOwnedAccountSection(section)) return null
	const rest = (match[2] ?? '').replace(/^\//, '').replace(/\/$/, '')
	if (isNestedPathOutsideExactSection(section, rest)) return null
	return orgResourcePath(personalSlug, section, rest)
}

/**
 * Rewrite an href when the person is already on an organization URL.
 * Account-shaped section paths become `/@slug/-/<section>`. Anything else
 * (APIs, person pages, package detail) stays as written.
 */
export function relocateAccountHref(href: string, currentHref: string) {
	const current = new URL(currentHref, 'http://localhost')
	const slug = orgSlugFromPathname(current.pathname)
	if (!slug) return href
	const target = new URL(href, 'http://localhost')
	const orgPath = orgResourcePathForAccountPath(target.pathname, slug)
	if (!orgPath) return href
	return `${orgPath}${target.search}${target.hash}`
}

/**
 * Map an organization resource URL back to the `/account` path the existing
 * loaders already understand.
 */
export function accountAliasPath(pathname: string) {
	const parsed = parseOrgResourcePath(pathname)
	if (!parsed) return pathname
	return parsed.rest
		? `/account/${parsed.section}/${parsed.rest}`
		: `/account/${parsed.section}`
}

const orgManagementSections = [
	'settings',
	'members',
	'teams',
	'grants',
	'collaborators',
] as const

export type OrgManagementSection = (typeof orgManagementSections)[number]

const orgManagementSectionSet: ReadonlySet<string> = new Set(
	orgManagementSections,
)

/**
 * `/@acme/-/settings`, members, teams, grants, and collaborators, including
 * Access pages (`/grants/user/<id>`, `/grants/team/<id>`, `/grants/everyone`).
 * Uses the same `/-/` separator as other org pages so they cannot collide
 * with `/@owner/<kody-id>`. Not an `orgOwnedAccountSection`.
 */
export function parseOrgManagementPath(
	pathname: string,
): { slug: string; section: OrgManagementSection } | null {
	const match = new RegExp(
		`^/@([^/]+)/${orgPageSeparator}/(settings(?:/session-insights)?|members|teams|collaborators|grants(?:/user/[^/.]+|/team/[^/.]+|/everyone)?)/?$`,
	).exec(pathname)
	if (!match) return null
	const slug = match[1] ?? ''
	const section = match[2]?.replace(
		/\/(?:user\/.*|team\/.*|everyone|session-insights)$/,
		'',
	)
	if (
		!isOrganizationSlug(slug) ||
		!section ||
		!orgManagementSectionSet.has(section)
	) {
		return null
	}
	return { slug, section: section as OrgManagementSection }
}

/** `/@acme/-/connect/secrets`: an approval page for a credential the org owns. */
function parseOrgConnectPath(pathname: string): { slug: string } | null {
	const match = new RegExp(
		`^/@([^/]+)/${orgPageSeparator}/connect/secrets/?$`,
	).exec(pathname)
	const slug = match?.[1] ?? ''
	return isOrganizationSlug(slug) ? { slug } : null
}

/**
 * Slug on an org-owned `/@slug/-/…` URL (resource page, billing,
 * usage, management, or overview). Same parse order as the server request
 * binder. Public `/@slug` and `/@owner/pkg` paths are not org-owned pages —
 * they return null so chrome does not adopt a stranger's handle.
 */
export function orgSlugFromOrgOwnedPath(pathname: string) {
	return (
		parseOrgResourcePath(pathname)?.slug ??
		parseOrgBillingPath(pathname)?.slug ??
		parseOrgUsagePath(pathname)?.slug ??
		parseOrgApprovalBundlePath(pathname)?.slug ??
		parseOrgCreditsPath(pathname)?.slug ??
		parseOrgManagementPath(pathname)?.slug ??
		parseOrgOverviewPath(pathname)?.slug ??
		parseOrgConnectPath(pathname)?.slug ??
		null
	)
}

export function orgSettingsPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/settings`
}

export function orgMembersPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/members`
}

export function orgTeamsPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/teams`
}

export function orgGrantsPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/grants`
}

/** Per-person Access: `/@slug/-/grants/user/<userId>`. */
export function orgGrantAccessPath(slug: string, userId: string) {
	return `/@${slug}/${orgPageSeparator}/grants/user/${encodeURIComponent(userId)}`
}

/** Per-team Access: `/@slug/-/grants/team/<teamId>`. */
export function orgTeamGrantAccessPath(slug: string, teamId: string) {
	return `/@${slug}/${orgPageSeparator}/grants/team/${encodeURIComponent(teamId)}`
}

/** Everyone-in-org Access: `/@slug/-/grants/everyone`. */
export function orgEveryoneGrantAccessPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/grants/everyone`
}

export function orgCollaboratorsPath(slug: string) {
	return `/@${slug}/${orgPageSeparator}/collaborators`
}

export type WorkspaceSwitchTarget = {
	section:
		| OrgOwnedAccountSection
		| 'overview'
		| 'billing'
		| 'usage'
		| 'credits'
		| 'settings'
		| 'members'
		| 'teams'
		| 'grants'
		| 'collaborators'
	rest?: string
}

/**
 * Signup organization first, then the others in the order given: the server
 * lists them in the person's saved tile order.
 */
export function orderOrganizations<T extends OrganizationSummary>(
	orgs: ReadonlyArray<T>,
) {
	return [...orgs].sort(
		(left, right) => Number(right.personal) - Number(left.personal),
	)
}

/**
 * Signup organization first, then the others. A single organization stays
 * minimal: no role label. Create follows the organizations, then Invites
 * when any are waiting (the Organizations page lists them either way).
 */
export function orgSwitcherEntries(
	orgs: ReadonlyArray<OrganizationSummary>,
	inviteCount: number,
): Array<OrgSwitcherEntry> {
	const ordered = orderOrganizations(orgs)
	const showRole = ordered.length > 1
	const count = Number.isFinite(inviteCount)
		? Math.max(0, Math.floor(inviteCount))
		: 0
	return [
		...ordered.map(
			(org) =>
				({
					kind: 'org',
					org,
					showRole,
				}) satisfies OrgSwitcherEntry,
		),
		{ kind: 'create' },
		...(count > 0 ? [{ kind: 'invites', count } as const] : []),
	]
}

export { orgRoleLabel, orgRoleManagesBilling } from './org-roles.ts'

/**
 * Organizations to list for a signed-in person. A session that has not loaded
 * its memberships yet still has the signup organization under the username.
 */
export function organizationsWithSignupFallback(input: {
	organizations: ReadonlyArray<OrganizationSummary>
	username: string
}): Array<OrganizationSummary> {
	if (input.organizations.length > 0) return [...input.organizations]
	if (!input.username) return []
	return [
		{ slug: input.username, displayName: null, role: 'owner', personal: true },
	]
}

/**
 * Name and avatar every org row shows. The signup organization carries the
 * person's own name and photo. Other organizations use their own photo when
 * they have one, otherwise the initial of the name (or slug). Profile edits
 * rename the person, not the signup organization row, so the person's current
 * name wins there.
 */
export function orgIdentity(
	org: Pick<OrganizationSummary, 'slug' | 'displayName' | 'personal'> & {
		avatarUrl?: string | null
	},
	viewer: { displayName: string; avatarUrl: string | null },
) {
	const name =
		(org.personal ? viewer.displayName.trim() : '') ||
		org.displayName?.trim() ||
		null
	return {
		name: name ?? `@${org.slug}`,
		handle: `@${org.slug}`,
		hasName: name !== null,
		avatarName: name ?? org.slug,
		avatarUrl: org.personal ? viewer.avatarUrl : (org.avatarUrl ?? null),
	}
}

/**
 * The org this URL is in, or null. The URL is the only source of truth for
 * which org is current; pages without an org in the URL have none.
 */
export function urlOrgSlug(input: {
	pathname: string
	organizations: ReadonlyArray<OrganizationSummary>
}) {
	// Org-owned `/@slug/-/…` pages already authorized the URL org. Trust that
	// slug even when the session membership list is empty or stale.
	const ownedPathSlug = orgSlugFromOrgOwnedPath(input.pathname)
	if (ownedPathSlug) return ownedPathSlug
	const fromPath = orgSlugFromPathname(input.pathname)
	if (fromPath && input.organizations.some((org) => org.slug === fromPath)) {
		return fromPath
	}
	return null
}
