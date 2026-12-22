import { orgRoleReadsTeams } from '#universal/org-roles.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import {
	orgBillingPath,
	orgCollaboratorsPath,
	orgCreditsPath,
	orgGrantsPath,
	orgMembersPath,
	orgOverviewPath,
	orgResourcePath,
	orgRoleManagesBilling,
	orgSettingsPath,
	orgTeamsPath,
	orgUsagePath,
	type OrganizationSummary,
	type WorkspaceSwitchTarget,
	isOrganizationSlug,
	type OrgOwnedAccountSection,
} from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import type { IconName } from '#universal/icon-names.ts'

/**
 * The repository list for an organization. Without a slug yet, the link
 * opens the person hub instead of a removed `/account/packages` page.
 */
function accountPackagesNavHref(orgSlug: string | null | undefined) {
	return orgSlug
		? orgResourcePath(orgSlug, 'repositories')
		: routes.account.href()
}

function orgSectionHref(
	orgSlug: string | null | undefined,
	section: OrgOwnedAccountSection,
) {
	return orgSlug ? orgResourcePath(orgSlug, section) : routes.account.href()
}

/** Matched workspace identity wins, then the stable signup slug, then username. */
export function accountRailOrgSlug(input: {
	orgSlug: string | null
	organizations: ReadonlyArray<{ slug: string; personal: boolean }>
	username: string | null | undefined
}) {
	return (
		input.orgSlug ??
		input.organizations.find((org) => org.personal)?.slug ??
		input.username?.trim() ??
		null
	)
}

/** One page of a rail item that has several (Activity → Workflows). */
export type AccountRailTab = {
	id: string
	href: string
	label: string
}

export type AccountRailItem = {
	id: string
	href: string
	label: string
	icon: IconName
	/** One line for the workspace overview card. */
	description?: string
	/** Marks a feature that is still an experiment. */
	experiment?: boolean
	/**
	 * Sibling pages shown as tabs under the page title. Each tab page also
	 * marks this item current, so the rail lists the group once.
	 */
	tabs?: ReadonlyArray<AccountRailTab>
}

export type AccountRailGroup = {
	label: string | null
	items: Array<AccountRailItem>
	/**
	 * Short explanation when role permissions hide the rest of this group
	 * (grant-only collaborators). Shown in the rail; never used to hide a
	 * section that the server would open for a member role.
	 */
	note?: string
}

/** Settings that belong to the person, whichever organization they are in. */
const accountRailItems: Array<AccountRailItem> = [
	{
		id: 'profile',
		href: routes.account.href(),
		label: 'Account settings',
		icon: 'user',
	},
	{
		href: routes.accountSecurity.href(),
		id: 'security',
		label: 'Security',
		icon: 'shield',
	},
	{
		href: routes.accountNotifications.href(),
		id: 'notifications',
		label: 'Notifications',
		icon: 'announcement',
	},
	{
		href: routes.accountFeedback.href(),
		id: 'feedback',
		label: 'Feedback',
		icon: 'message',
	},
	{
		href: routes.accountOrganizations.href(),
		id: 'organizations',
		label: 'Organizations',
		icon: 'users',
	},
	{
		href: routes.accountConnectedApps.href(),
		id: 'connected-apps',
		label: 'Connected apps',
		icon: 'link',
	},
	{
		href: routes.accountExperiments.href(),
		id: 'experiments',
		label: 'Experiments',
		icon: 'star',
	},
	{
		href: routes.accountData.href(),
		id: 'data',
		label: 'Data & deletion',
		icon: 'folder',
	},
]

/** Members open the workspace dashboard; collaborators open the org home. */
export function workspaceHomeHref(org: {
	slug: string
	personal: boolean
	role?: OrganizationSummary['role']
}) {
	return org.role === null
		? routes.profile.href({ username: org.slug })
		: orgOverviewPath(org.slug)
}

/**
 * Where to land after leaving one of an owner's pages (for example after
 * deleting a package). A public handle can differ from the org slug, so
 * match the viewer's own workspaces first and fall back to the public page.
 */
export function ownerWorkspaceHref(input: {
	ownerHandle: string
	ownerIsPersonal: boolean
	organizations: ReadonlyArray<
		Pick<OrganizationSummary, 'slug' | 'personal' | 'role'>
	>
}) {
	const org =
		input.organizations.find(
			(entry) => entry.slug === input.ownerHandle && entry.role !== null,
		) ??
		(input.ownerIsPersonal
			? input.organizations.find((entry) => entry.personal)
			: undefined)
	return org
		? orgOverviewPath(org.slug)
		: routes.profile.href({ username: input.ownerHandle })
}

/** Target policy is presentation only; destination loaders authorize every request. */
export function workspaceSwitchHref(
	target: WorkspaceSwitchTarget | undefined,
	org: Pick<OrganizationSummary, 'slug' | 'personal' | 'role'>,
) {
	if (!isOrganizationSlug(org.slug)) return '/'
	if (!target) return workspaceHomeHref(org)
	const { section, rest } = target
	if (section !== 'credits' && org.role === null && section !== 'agents')
		return workspaceHomeHref(org)
	if (
		(section === 'billing' || section === 'usage') &&
		!orgRoleManagesBilling(org.role)
	)
		return workspaceHomeHref(org)
	const management = [
		'settings',
		'members',
		'teams',
		'grants',
		'collaborators',
	].includes(section)
	if (management && org.personal && section !== 'grants')
		return workspaceHomeHref(org)
	if (section === 'teams' && !orgRoleReadsTeams(org.role))
		return workspaceHomeHref(org)
	return `/@${org.slug}/-/${section}${rest ? `/${rest}` : ''}`
}

/**
 * The account rail: only the settings that belong to the person. Workspaces
 * are reached from the avatar menu's Manage group and the Organizations page,
 * not listed here.
 */
export function accountRailGroups(): Array<AccountRailGroup> {
	return [{ label: null, items: accountRailItems }]
}

function overviewRailItem(orgSlug: string | null | undefined): AccountRailItem {
	if (!orgSlug) {
		return {
			href: routes.account.href(),
			id: 'overview',
			label: 'Overview',
			icon: 'home',
			description: 'Every section this workspace owns, one click away.',
		}
	}

	return {
		href: orgOverviewPath(orgSlug),
		id: 'overview',
		label: 'Overview',
		icon: 'home',
		description: 'Every section this workspace owns, one click away.',
	}
}

function billingRailItem(orgSlug: string | null | undefined): AccountRailItem {
	return {
		href: orgSlug ? orgBillingPath(orgSlug) : routes.account.href(),
		id: 'billing',
		label: 'Billing',
		icon: 'wallet',
	}
}

function usageRailItem(orgSlug: string | null | undefined): AccountRailItem {
	return {
		href: orgSlug ? orgUsagePath(orgSlug) : routes.account.href(),
		id: 'usage',
		label: 'Usage',
		icon: 'chart',
	}
}

function creditsRailItem(orgSlug: string): AccountRailItem {
	return {
		href: orgCreditsPath(orgSlug),
		id: 'credits',
		label: 'Credits',
		icon: 'pie-chart',
	}
}

/**
 * The public face of a workspace at `/@slug`: a person's profile, or a team
 * org's public page (members open its home from there; private orgs show the
 * home only). Listed under Overview so that page has its own rail item instead
 * of borrowing Overview's highlight.
 */
function publicProfileRailItem(
	orgSlug: string,
	profileUsername?: string | null,
): AccountRailItem {
	return {
		href: routes.profile.href({
			username: profileUsername?.trim() || orgSlug,
		}),
		id: 'public-profile',
		label: 'Public profile',
		icon: 'globe',
		description: 'What everyone else sees at this workspace handle.',
	}
}

/**
 * Entry into an organization's workspace rail. Lands on Overview, the top of
 * the existing `/@slug/-/<section>` rail, so every section stays one click
 * away. Without a slug yet it opens the person hub.
 */
export function workspaceLandingItem(
	orgSlug: string | null | undefined,
): AccountRailItem {
	return {
		href: orgSlug ? orgOverviewPath(orgSlug) : routes.account.href(),
		id: 'workspace',
		label: 'Workspace',
		icon: 'box',
	}
}

/**
 * Management links for a team (non-personal) organization. Same order as the
 * Organization rail: Settings, Members, Teams (owners/members), Grants,
 * Collaborators, Usage and Billing (owners/billing), and Credits (every
 * member). Empty for collaborators (`role` null) or when `orgSlug` is missing. Used by the rail and org home so
 * discovery stays consistent.
 */
export function teamOrgManagementItems(input: {
	orgSlug: string | null | undefined
	role: OrgRole | null
}): Array<AccountRailItem> {
	const { orgSlug } = input
	if (!orgSlug || input.role === null) return []
	const items: Array<AccountRailItem> = [
		{
			href: orgSettingsPath(orgSlug),
			id: 'settings',
			label: 'Settings',
			icon: 'edit',
		},
		{
			href: orgMembersPath(orgSlug),
			id: 'members',
			label: 'Members',
			icon: 'users',
		},
	]
	// Billing has member:read but not team:read.
	if (orgRoleReadsTeams(input.role)) {
		items.push({
			href: orgTeamsPath(orgSlug),
			id: 'teams',
			label: 'Teams',
			icon: 'users',
		})
	}
	items.push(
		{
			href: orgGrantsPath(orgSlug),
			id: 'grants',
			label: 'Grants',
			icon: 'key',
		},
		{
			href: orgCollaboratorsPath(orgSlug),
			id: 'collaborators',
			label: 'Collaborators',
			icon: 'share',
		},
	)
	if (orgRoleManagesBilling(input.role)) {
		items.push(
			usageRailItem(orgSlug),
			creditsRailItem(orgSlug),
			billingRailItem(orgSlug),
		)
	} else {
		items.push(creditsRailItem(orgSlug))
	}
	return items
}

function repositoriesRailItem(
	orgSlug: string | null | undefined,
): AccountRailItem {
	return {
		href: accountPackagesNavHref(orgSlug),
		id: 'repositories',
		label: 'Repositories',
		icon: 'box',
		description:
			'Repositories and packages in this workspace, private ones included.',
	}
}

function jobsRailItem(orgSlug: string | null | undefined): AccountRailItem {
	return {
		href: orgSectionHref(orgSlug, 'jobs'),
		id: 'jobs',
		label: 'Jobs',
		icon: 'briefcase',
		description: 'Scheduled package jobs. Run one now or pause it.',
	}
}

/**
 * Shown whether or not the flag is on, so people can find the feature. Off,
 * it is marked as an experiment and the page explains it and offers the
 * opt-in.
 */
function executionContextsRailItem(
	orgSlug: string | null | undefined,
	enabled: boolean,
): AccountRailItem {
	return {
		experiment: true,
		href: orgSectionHref(orgSlug, 'execution-contexts'),
		id: 'execution-contexts',
		label: 'Execution contexts',
		icon: 'server',
		description:
			'Your machines and shared servers that run execute, and the order Kody tries them in.',
	}
}

/** Agent profiles (ADR 0092). */
function profilesRailItem(orgSlug: string | null | undefined): AccountRailItem {
	return {
		href: orgSectionHref(orgSlug, 'profiles'),
		id: 'profiles',
		label: 'Agent profiles',
		icon: 'users',
		description:
			'Scoped identities for your agents and bots, and the sub-profiles below them.',
	}
}

function agentsRailItem(orgSlug: string | null | undefined): AccountRailItem {
	return {
		href: orgSectionHref(orgSlug, 'agents'),
		id: 'agents',
		label: 'Agents',
		icon: 'link',
		description: 'Agents connected to Kody and what they can use.',
	}
}

/**
 * One home for every credential kind. The Key and MCP server editors still
 * live on their own pages, so those count as Credentials too.
 */
function credentialsRailItem(
	orgSlug: string | null | undefined,
): AccountRailItem {
	return {
		href: orgSectionHref(orgSlug, 'credentials'),
		id: 'credentials',
		label: 'Credentials',
		icon: 'key',
		description:
			'Keys, OAuth connections, MCP servers, and vaults Kody uses for you.',
	}
}

/** The services you can connect, with which of them you already have. */
function integrationsRailItem(
	orgSlug: string | null | undefined,
): AccountRailItem {
	return {
		href: orgSectionHref(orgSlug, 'integrations'),
		id: 'integrations',
		label: 'Integrations',
		icon: 'plug',
		description:
			'Services you can connect over OAuth, and which are connected.',
	}
}

function memoriesRailItem(orgSlug: string | null | undefined): AccountRailItem {
	return {
		href: orgSectionHref(orgSlug, 'memories'),
		id: 'memories',
		label: 'Memories',
		icon: 'clipboard',
		description: 'Personal long-term memories for this account.',
	}
}

function activityRailItem(orgSlug: string | null | undefined): AccountRailItem {
	const tabs: Array<AccountRailTab> = [
		{
			href: orgSectionHref(orgSlug, 'activity'),
			id: 'activity',
			label: 'Activity',
		},
		{
			href: orgSectionHref(orgSlug, 'workflows'),
			id: 'workflows',
			label: 'Workflows',
		},
		{
			href: orgSectionHref(orgSlug, 'waiting'),
			id: 'waiting',
			label: 'Waiting',
		},
	]
	return {
		href: orgSectionHref(orgSlug, 'activity'),
		id: 'activity',
		label: 'Activity',
		icon: 'trending-up',
		description:
			'Recent runs with their logs, long-running workflows, and what is waiting on you.',
		tabs,
	}
}

function chatRailItem(orgSlug: string | null | undefined): AccountRailItem {
	return {
		href: orgSectionHref(orgSlug, 'chat'),
		id: 'chat',
		label: 'Chat',
		experiment: true,
		icon: 'message',
		description: 'Share messages, files and decisions with people and agents.',
	}
}

function grantsRailItem(orgSlug: string | null | undefined): AccountRailItem {
	return {
		href: orgSlug ? orgGrantsPath(orgSlug) : routes.account.href(),
		id: 'grants',
		label: 'Grants',
		icon: 'shield',
		description: 'Who can use packages and other resources in this workspace.',
	}
}

/**
 * Members of a team org, with Teams, Collaborators, and Grants as tabs. Teams
 * needs `team:read`, which the Billing role does not have.
 */
function membersRailItem(orgSlug: string, role: OrgRole): AccountRailItem {
	const tabs: Array<AccountRailTab> = [
		{ href: orgMembersPath(orgSlug), id: 'members', label: 'Members' },
		...(orgRoleReadsTeams(role)
			? [{ href: orgTeamsPath(orgSlug), id: 'teams', label: 'Teams' }]
			: []),
		{
			href: orgCollaboratorsPath(orgSlug),
			id: 'collaborators',
			label: 'Collaborators',
		},
		{ href: orgGrantsPath(orgSlug), id: 'grants', label: 'Grants' },
	]
	return {
		href: orgMembersPath(orgSlug),
		id: 'members',
		label: 'Members',
		icon: 'users',
		description: 'People, teams, collaborators, and what each can use.',
		tabs,
	}
}

/**
 * Workspace sections shared by personal and team orgs, except Memories
 * (personal-only after ADR 0072). The server opens each of them for member
 * roles (`orgSectionDenial` only closes grant-only collaborators). Credentials
 * are one group: the kinds of thing Kody uses on your behalf, plus the vaults
 * they can come from.
 */
function workspaceResourceGroups(
	orgSlug: string | null | undefined,
	personal: boolean,
	executionContexts = false,
	files = false,
	chat = false,
): Array<AccountRailGroup> {
	return [
		{
			label: 'Build',
			items: [
				{
					href: orgSectionHref(orgSlug, 'apps'),
					id: 'apps',
					label: 'Apps',
					icon: 'apps',
					description: 'Apps hosted in this workspace.',
				},
				repositoriesRailItem(orgSlug),
				jobsRailItem(orgSlug),
				executionContextsRailItem(orgSlug, executionContexts),
				{
					href: orgSectionHref(orgSlug, 'webhooks'),
					id: 'webhooks',
					label: 'Webhooks',
					icon: 'cloud',
					description: 'Every inbound webhook your packages declare.',
				},
				{
					href: orgSectionHref(orgSlug, 'follows'),
					id: 'follows',
					label: 'Follows',
					icon: 'eye',
					description:
						'Packages and repositories this workspace gets new versions and pushes from.',
				},
			],
		},
		{
			label: 'Credentials',
			items: [
				credentialsRailItem(orgSlug),
				integrationsRailItem(orgSlug),
				{
					href: orgSectionHref(orgSlug, 'secret-providers'),
					id: 'secret-providers',
					label: 'Secret providers',
					icon: 'lock',
					description: 'Bind a package to a provider such as 1password.',
				},
			],
		},
		{
			label: 'Agents & data',
			items: [
				...(chat ? [chatRailItem(orgSlug)] : []),
				...(files
					? [
							{
								id: 'files',
								label: 'Files',
								experiment: true,
								icon: 'file' as const,
								href: orgSectionHref(orgSlug, 'files'),
							},
						]
					: []),
				agentsRailItem(orgSlug),
				profilesRailItem(orgSlug),
				{
					href: orgSectionHref(orgSlug, 'skills'),
					id: 'skills',
					label: 'Skills',
					icon: 'book',
				},
				...(personal ? [memoriesRailItem(orgSlug)] : []),
				{
					href: orgSectionHref(orgSlug, 'email'),
					id: 'email',
					label: 'Email',
					icon: 'mail',
					description:
						'This workspace inbox and the addresses Kody may send from.',
				},
			],
		},
		{ label: 'Activity', items: [activityRailItem(orgSlug)] },
	]
}

/**
 * The workspace rail: everything the organization owns, grouped by job.
 * Personal and team orgs share Build, Credentials, Agents & data (without
 * Memories on team orgs), and Activity above Organization. A team org's
 * Organization group holds Members (with Teams, Collaborators, and Grants as
 * tabs), Settings, Credits, and Usage and Billing for roles that manage it. A
 * personal org has no members or settings of its own (its name and photo are
 * the person's profile), so it lists Grants, Credits, and Usage and Billing.
 * Grant-only collaborators (`role` null) get Chat, Agents and their Credits budget,
 * with a note.
 */
export function workspaceRailGroups(input: {
	orgSlug: string | null | undefined
	/** True when `orgSlug` is the signup (personal) organization. */
	personal: boolean
	role: OrgRole | null
	/**
	 * The person's username on their personal org. A legacy rename can leave
	 * it different from the immutable org slug, and the profile lives at the
	 * username.
	 * Permanent: a renamed account keeps its immutable org slug.
	 */
	profileUsername?: string | null
	/** The `execution-contexts` flag is on for the viewer. */
	executionContexts?: boolean
	files?: boolean
	chat?: boolean
}): Array<AccountRailGroup> {
	const { orgSlug, personal, role } = input
	const profileUsername = personal ? input.profileUsername : null
	// Team chrome needs a slug. A missing signup slug still lists the
	// personal-shaped sections with `/account` fallbacks until one exists.
	if (!orgSlug && !personal) return []

	if (role === null) {
		if (!orgSlug) return []
		return [
			{ label: null, items: [publicProfileRailItem(orgSlug, profileUsername)] },
			{
				label: 'Agents & data',
				items: [
					...(input.chat ? [chatRailItem(orgSlug)] : []),
					agentsRailItem(orgSlug),
				],
				note: input.chat
					? 'You can use Agents, Credits and any chat rooms shared with you. Ask an owner for membership to open the rest of this workspace.'
					: 'You can use Agents and Credits. Ask an owner for membership to open the rest of this workspace.',
			},
			{
				label: 'Organization',
				items: [
					{
						...creditsRailItem(orgSlug),
						description: 'Your monthly budget and what it has spent.',
					},
				],
			},
		]
	}

	const usage: AccountRailItem = {
		...usageRailItem(orgSlug),
		description: 'Activity, monthly includes, plan limits, and adding credits.',
	}
	const billing: AccountRailItem = {
		...billingRailItem(orgSlug),
		description: 'Plan, subscription, and payment method.',
	}
	const credits: Array<AccountRailItem> = orgSlug
		? [
				{
					...creditsRailItem(orgSlug),
					description: orgRoleManagesBilling(role)
						? 'Balance, budgets, and the full credit ledger.'
						: 'Your monthly budget and what it has spent.',
				},
			]
		: []
	const billingItems = orgRoleManagesBilling(role)
		? [usage, ...credits, billing]
		: credits
	const organizationItems: Array<AccountRailItem> =
		personal || !orgSlug
			? [grantsRailItem(orgSlug), ...billingItems]
			: [
					membersRailItem(orgSlug, role),
					{
						href: orgSettingsPath(orgSlug),
						id: 'settings',
						label: 'Settings',
						icon: 'edit',
						description: 'The organization name, photo, and deletion.',
					},
					...billingItems,
				]

	return [
		...(orgSlug
			? [
					{
						label: null,
						items: [
							overviewRailItem(orgSlug),
							publicProfileRailItem(orgSlug, profileUsername),
						],
					},
				]
			: []),
		...workspaceResourceGroups(
			orgSlug,
			personal,
			input.executionContexts,
			input.files,
			input.chat,
		),
		{ label: 'Organization', items: organizationItems },
	]
}

/** Tabs belong to a selected item identity, independent of URL shape. */
export function railTabsForSelection(
	groups: ReadonlyArray<AccountRailGroup>,
	itemId: string | undefined,
) {
	const item = groups
		.flatMap((group) => group.items)
		.find((entry) => entry.tabs && isAccountNavItemSelected(entry, itemId))
	if (!item?.tabs) return null
	return {
		label: item.label,
		tabs: item.tabs.map(({ id, ...tab }) => ({
			...tab,
			active: id === itemId,
		})),
	}
}
export function isAccountNavItemSelected(
	item: Pick<AccountRailItem, 'id' | 'tabs'>,
	itemId: string | undefined,
) {
	return (
		item.id === itemId || Boolean(item.tabs?.some((tab) => tab.id === itemId))
	)
}
