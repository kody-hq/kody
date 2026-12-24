import { orgRoleReadsTeams } from '#universal/org-roles.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import {
	orgBillingPath,
	orgCollaboratorsPath,
	orgCreditsPath,
	orgGrantsPath,
	orgMembersPath,
	orgOverviewPath,
	workspaceStartPath,
	workspaceLibraryPath,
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
 * The workspace's Repositories page, or account settings without a slug.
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
	/** A page can have its own shortcut and still share the section tabs. */
	ownRailLink?: boolean
	id: string
	icon?: IconName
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
	disclosureIcon?: IconName
	label: string | null
	items: Array<AccountRailItem>
	/**
	 * Short explanation when role permissions hide the rest of this group
	 * (grant-only collaborators). Shown in the rail; never used to hide a
	 * section that the server would open for a member role.
	 */
	note?: string
}

export const adminNavItems = [
	{
		href: '/admin/orgs',
		label: 'Organizations',
		icon: 'users',
		id: 'orgs',
	},
	{
		href: '/admin/users',
		label: 'Users',
		icon: 'users',
		id: 'users',
	},
	{
		href: '/admin/insights',
		label: 'Insights',
		icon: 'pie-chart',
		id: 'insights',
	},
	{
		href: '/admin/reserved-usernames',
		label: 'Reserved usernames',
		icon: 'user-cross',
		id: 'reserved-usernames',
	},
	{
		href: '/admin/feature-flags',
		label: 'Feature flags',
		icon: 'flag',
		id: 'feature-flags',
	},
	{
		href: '/admin/platform-integrations',
		label: 'Platform integrations',
		icon: 'globe',
		id: 'platform-integrations',
	},
	{
		href: '/admin/starter-templates',
		label: 'Starter templates',
		icon: 'box',
		id: 'starter-templates',
	},
	{
		href: '/admin/provider-marks',
		label: 'Provider marks',
		icon: 'photo',
		id: 'provider-marks',
	},
	{
		href: '/admin/codemods',
		label: 'Codemods',
		icon: 'code',
		id: 'codemods',
	},
	{
		href: '/admin/roles',
		label: 'Roles',
		icon: 'shield',
		id: 'roles',
	},
	{
		href: '/admin/community-reports',
		label: 'Community reports',
		icon: 'warning-triangle',
		id: 'community-reports',
	},
	{
		href: routes.adminPlatformFeedback.href(),
		label: 'Platform feedback',
		icon: 'message',
		id: 'platform-feedback',
	},
	{
		href: '/admin/system-email',
		label: 'System email',
		icon: 'inbox',
		id: 'system-email',
	},
] as const satisfies ReadonlyArray<{
	href: string
	label: string
	icon: IconName
	id: string
}>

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
		href: routes.accountChat.href(),
		id: 'chat',
		label: 'Chat inbox',
		icon: 'message',
		experiment: true,
		description: 'See conversations across your workspaces.',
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

/** Members open Home; collaborators open the org home. */
export function workspaceHomeHref(org: {
	slug: string
	personal: boolean
	role?: OrganizationSummary['role']
}) {
	return org.role === null
		? routes.profile.href({ username: org.slug })
		: workspaceStartPath(org.slug)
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
		? workspaceStartPath(org.slug)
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
export function accountRailGroups({
	chat = false,
} = {}): Array<AccountRailGroup> {
	return [
		{
			label: null,
			items: accountRailItems.filter((item) => chat || item.id !== 'chat'),
		},
	]
}

function overviewRailItem(orgSlug: string | null | undefined): AccountRailItem {
	if (!orgSlug) {
		return {
			href: routes.account.href(),
			id: 'overview',
			label: 'Overview',
			icon: 'chart',
			description: 'Run history, upcoming jobs and workspace usage.',
		}
	}

	return {
		href: orgOverviewPath(orgSlug),
		id: 'overview',
		label: 'Overview',
		icon: 'chart',
		description: 'Run history, upcoming jobs and workspace usage.',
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
 * home only). Listed under Workspace for members.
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
 * Entry into Home for a member, or account settings without a slug.
 */
export function workspaceLandingItem(
	orgSlug: string | null | undefined,
): AccountRailItem {
	return {
		href: orgSlug ? workspaceStartPath(orgSlug) : routes.account.href(),
		id: 'workspace',
		label: 'Workspace',
		icon: 'box',
	}
}

/**
 * Team organization links for Settings, Members, Grants and Collaborators.
 * Teams requires team read access; Usage and Billing require billing access.
 * Every member gets Credits. No links are returned without a slug or role.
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
	_enabled: boolean,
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
		label: 'Memory',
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
			icon: 'view-list',
		},
		{
			href: orgSectionHref(orgSlug, 'workflows'),
			id: 'workflows',
			label: 'Workflows',
			icon: 'git-fork',
		},
		{
			href: orgSectionHref(orgSlug, 'waiting'),
			id: 'waiting',
			label: 'Waiting',
			icon: 'inbox',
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
		{
			href: orgMembersPath(orgSlug),
			id: 'members',
			label: 'Members',
			icon: 'user',
		},
		...(orgRoleReadsTeams(role)
			? [{ href: orgTeamsPath(orgSlug), id: 'teams', label: 'Teams' }]
			: []),
		{
			href: orgCollaboratorsPath(orgSlug),
			id: 'collaborators',
			label: 'Collaborators',
			icon: 'share',
		},
		{
			href: orgGrantsPath(orgSlug),
			id: 'grants',
			label: 'Grants',
			icon: 'key',
		},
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

function libraryRailItem(slug: string): AccountRailItem {
	const href = workspaceLibraryPath(slug)
	return {
		id: 'library',
		label: 'Library',
		href,
		icon: 'book',
		description: 'Find your saved work, apps and skills.',
		tabs: [
			{ id: 'library', label: 'All work', href },
			{
				id: 'apps',
				label: 'Apps',
				href: orgResourcePath(slug, 'apps'),
				ownRailLink: true,
			},
			{ id: 'skills', label: 'Skills', href: orgResourcePath(slug, 'skills') },
		],
	}
}

/** Keep the primary choices stable. Permissions and experiments still decide which leaves exist. */
function workspaceResourceGroups(
	orgSlug: string | null | undefined,
	personal: boolean,
	executionContexts = false,
	files = false,
	chat = false,
): Array<AccountRailGroup> {
	return [
		{
			label: null,
			items: [
				...(chat ? [chatRailItem(orgSlug)] : []),
				...(files
					? [
							{
								id: 'files',
								href: orgSectionHref(orgSlug, 'files'),
								label: 'Files',
								icon: 'file' as const,
								experiment: true,
							},
						]
					: []),
				{
					id: 'email',
					label: 'Inbox',
					href: orgSectionHref(orgSlug, 'email'),
					icon: 'mail',
					description: 'Workspace email, sent messages and addresses.',
				},
				...(personal ? [memoriesRailItem(orgSlug)] : []),
			],
		},
		{
			label: 'Connections',
			disclosureIcon: 'plug',
			items: [
				agentsRailItem(orgSlug),
				integrationsRailItem(orgSlug),
				credentialsRailItem(orgSlug),
				profilesRailItem(orgSlug),
				{
					href: orgSectionHref(orgSlug, 'secret-providers'),
					id: 'secret-providers',
					label: 'Secret providers',
					icon: 'lock',
					description: 'Use credentials stored in a vault.',
				},
			],
		},
		{
			label: 'Runs & activity',
			disclosureIcon: 'trending-up',
			items: [
				jobsRailItem(orgSlug),
				activityRailItem(orgSlug),
				overviewRailItem(orgSlug),
			],
		},
		{
			label: 'Developer tools',
			disclosureIcon: 'code',
			items: [
				repositoriesRailItem(orgSlug),
				executionContextsRailItem(orgSlug, executionContexts),
				{
					href: orgSectionHref(orgSlug, 'webhooks'),
					id: 'webhooks',
					label: 'Webhooks',
					icon: 'cloud',
					description: 'Incoming requests that start work.',
				},
				{
					href: orgSectionHref(orgSlug, 'follows'),
					id: 'follows',
					label: 'Follows',
					icon: 'eye',
					description: 'Repositories and packages this workspace follows.',
				},
			],
		},
	]
}

/** Members get the workspace pages. Outside collaborators keep their limited navigation. */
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
							{
								href: workspaceStartPath(orgSlug),
								id: 'home',
								label: 'Home',
								icon: 'home' as const,
								description: 'Get started or pick up where you left off.',
							},
							libraryRailItem(orgSlug),
							{
								href: orgResourcePath(orgSlug, 'apps'),
								id: 'apps',
								label: 'Apps',
								icon: 'apps' as const,
								description: 'Open and pin your apps.',
							},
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
		{
			label: 'Workspace',
			disclosureIcon: 'settings',
			items: [
				...(orgSlug ? [publicProfileRailItem(orgSlug, profileUsername)] : []),
				...organizationItems,
			],
		},
	]
}

/** Tabs belong to a selected item identity, independent of URL shape. */
export function railTabsForSelection(
	groups: ReadonlyArray<AccountRailGroup>,
	itemId: string | undefined,
) {
	const item = groups
		.flatMap((group) => group.items)
		.find((entry) => entry.tabs?.some((tab) => tab.id === itemId))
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
		item.id === itemId ||
		Boolean(item.tabs?.some((tab) => !tab.ownRailLink && tab.id === itemId))
	)
}
