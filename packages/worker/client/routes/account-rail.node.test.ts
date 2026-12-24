import { expect, test } from 'vitest'
import {
	isAccountNavItemSelected,
	ownerWorkspaceHref,
	railTabsForSelection,
	workspaceHomeHref,
	workspaceLandingItem,
	workspaceRailGroups,
	type AccountRailGroup,
} from './account-rail.ts'

const rails = {
	personal: workspaceRailGroups({
		orgSlug: 'jane',
		personal: true,
		role: 'owner',
		profileUsername: 'jane',
	}),
	team: workspaceRailGroups({
		orgSlug: 'acme',
		personal: false,
		role: 'owner',
		profileUsername: 'jane',
	}),
	billing: workspaceRailGroups({
		orgSlug: 'acme',
		personal: false,
		role: 'billing',
	}),
	collaborator: workspaceRailGroups({
		orgSlug: 'acme',
		personal: false,
		role: null,
	}),
} satisfies Record<string, Array<AccountRailGroup>>

function items(groups: Array<AccountRailGroup>) {
	return groups.flatMap((group) => group.items)
}

function selected(groups: Array<AccountRailGroup>, itemId: string) {
	return items(groups)
		.filter((item) => isAccountNavItemSelected(item, itemId))
		.map((item) => item.id)
}

test('Apps has its own workspace link and keeps the Library tabs', () => {
	expect(selected(rails.team, 'apps')).toEqual(['apps'])
	expect(railTabsForSelection(rails.team, 'apps')).toMatchObject({
		label: 'Library',
		tabs: [
			{ active: false },
			{ active: true, href: '/@acme/-/apps' },
			{ active: false },
		],
	})
	expect(selected(rails.team, 'skills')).toEqual(['library'])
	expect(selected(rails.collaborator, 'apps')).toEqual([])
})

test('a grant-only collaborator still gets Public profile for the org home', () => {
	expect(items(rails.collaborator).map((item) => item.id)).toEqual([
		'public-profile',
		'agents',
		'credits',
	])
	expect(items(rails.collaborator)[0]?.href).toBe('/@acme')
})

test('Chat appears as an experiment for enabled members and grant-only guests', () => {
	for (const role of ['owner', 'member', null] as const) {
		const base = { orgSlug: 'acme', personal: false, role }
		expect(selected(workspaceRailGroups(base), 'chat')).toEqual([])
		expect(items(workspaceRailGroups({ ...base, chat: true }))).toContainEqual(
			expect.objectContaining({
				id: 'chat',
				experiment: true,
				href: '/@acme/-/chat',
			}),
		)
	}
})

test('the personal Public profile follows a renamed username, team orgs never do', () => {
	const renamed = workspaceRailGroups({
		orgSlug: 'jane',
		personal: true,
		role: 'owner',
		profileUsername: 'jane-new',
	})
	expect(
		items(renamed).find((item) => item.id === 'public-profile')?.href,
	).toBe('/@jane-new')
	expect(
		items(rails.team).find((item) => item.id === 'public-profile')?.href,
	).toBe('/@acme')
})

test.each(Object.entries(rails))(
	'%s rail selects exactly one item per page and never by prefix',
	(_kind, groups) => {
		const ids = new Set(
			items(groups).flatMap((item) => [
				item.id,
				...(item.tabs ?? []).map((tab) => tab.id),
			]),
		)
		for (const id of ids) expect(selected(groups, id)).toHaveLength(1)
		expect(selected(groups, 'public-profile')).toEqual(
			ids.has('public-profile') ? ['public-profile'] : [],
		)
		expect(selected(groups, 'overview')).toEqual(
			ids.has('overview') ? ['overview'] : [],
		)
		// Pages without a rail item of their own select nothing.
		expect(selected(groups, 'packages')).toEqual([])
		expect(selected(groups, 'over')).toEqual([])
		const hrefs = items(groups).map((item) => item.href)
		expect(new Set(hrefs).size).toBe(hrefs.length)
	},
)

test('workspace home links open Home for members, the org home for collaborators', () => {
	expect(workspaceLandingItem(null).href).toBe('/account')
	expect(workspaceLandingItem('jane').href).toBe('/@jane/-/home')
	expect(
		workspaceHomeHref({ slug: 'jane', personal: true, role: 'owner' }),
	).toBe('/@jane/-/home')
	expect(
		workspaceHomeHref({ slug: 'acme', personal: false, role: 'billing' }),
	).toBe('/@acme/-/home')
	expect(workspaceHomeHref({ slug: 'acme', personal: false, role: null })).toBe(
		'/@acme',
	)
})

test('leaving an owner page opens workspace Home by org slug', () => {
	const organizations = [
		{ slug: 'jane', personal: true, role: 'owner' as const },
		{ slug: 'acme', personal: false, role: 'member' as const },
		{ slug: 'shared-co', personal: false, role: null },
	]
	expect(
		ownerWorkspaceHref({
			ownerHandle: 'acme',
			ownerIsPersonal: false,
			organizations,
		}),
	).toBe('/@acme/-/home')
	// A renamed person's handle differs from the personal org slug.
	expect(
		ownerWorkspaceHref({
			ownerHandle: 'jane-new',
			ownerIsPersonal: true,
			organizations,
		}),
	).toBe('/@jane/-/home')
	expect(
		ownerWorkspaceHref({
			ownerHandle: 'shared-co',
			ownerIsPersonal: false,
			organizations,
		}),
	).toBe('/@shared-co')
	expect(
		ownerWorkspaceHref({
			ownerHandle: 'acme-public',
			ownerIsPersonal: false,
			organizations,
		}),
	).toBe('/@acme-public')
})

test('Execution contexts is available to members but hidden from collaborators', () => {
	const flagged = workspaceRailGroups({
		orgSlug: 'acme',
		personal: false,
		role: 'member',
		executionContexts: true,
	})
	expect(
		items(flagged).find((item) => item.id === 'execution-contexts'),
	).toMatchObject({
		href: '/@acme/-/execution-contexts',
	})
	expect(
		items(flagged).find((item) => item.id === 'execution-contexts'),
	).toMatchObject({ experiment: true })
	const collaborator = workspaceRailGroups({
		orgSlug: 'acme',
		personal: false,
		role: null,
		executionContexts: true,
	})
	expect(items(collaborator).map((item) => item.id)).not.toContain(
		'execution-contexts',
	)
})

test('Files appears in the workspace rail only when enabled', () => {
	expect(items(rails.team).find((item) => item.id === 'files')).toBeUndefined()
	const enabled = workspaceRailGroups({
		orgSlug: 'acme',
		personal: false,
		role: 'member',
		files: true,
	})
	expect(items(enabled).find((item) => item.id === 'files')).toMatchObject({
		href: '/@acme/-/files',
		experiment: true,
	})
})

test('member rails expose workspace resources under the organization slug', () => {
	for (const [groups, slug] of [
		[rails.personal, 'jane'],
		[rails.team, 'acme'],
	] as const) {
		const links = items(groups)
		for (const id of ['profiles', 'library', 'integrations', 'credentials']) {
			expect(links.find((item) => item.id === id)?.href).toBe(
				`/@${slug}/-/${id}`,
			)
		}
		expect(
			links.find((item) => item.id === 'profiles')?.experiment,
		).toBeUndefined()
		expect(links.find((item) => item.id === 'integrations')?.label).toBe(
			'Integrations',
		)
	}
})
