import { createElement } from 'react'
import { expect, test } from 'vitest'
import type { OrgInviteLinkView } from '#universal/loader-data.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { OrgMembersInviteLinks } from './org-members-invite-links.tsx'

function sampleLink(
	overrides: Partial<OrgInviteLinkView> = {},
): OrgInviteLinkView {
	return {
		id: 'link-1',
		role: 'member',
		roleLabel: 'Member',
		label: 'Engineering onboarding',
		teamIds: ['team-1', 'team-2'],
		teamNames: ['Engineering', 'Platform'],
		allowedEmailDomains: ['acme.com'],
		maxUses: 50,
		useCount: 12,
		expiresAt: '2026-12-08T00:00:00.000Z',
		lastUsedAt: '2026-11-28T00:00:00.000Z',
		createdAt: '2026-11-01T00:00:00.000Z',
		createdByDisplayName: 'Jane Doe',
		createdByUsername: 'jane',
		...overrides,
	}
}

test('renders unified Invite people panel with tabs, top Create invite link action, and compact link rows', async () => {
	const html = await renderStartPage(
		createElement(OrgMembersInviteLinks, {
			clearRevision: 0,
			slug: 'acme',
			queryKey: ['org-members', 'acme'],
			onMessage: () => {},
			teams: [
				{ id: 'team-1', slug: 'engineering', name: 'Engineering' },
				{ id: 'team-2', slug: 'platform', name: 'Platform' },
			],
			links: [
				sampleLink(),
				sampleLink({
					id: 'link-2',
					role: 'billing',
					roleLabel: 'Billing',
					label: null,
					teamIds: [],
					teamNames: [],
					allowedEmailDomains: [],
					maxUses: null,
					useCount: 3,
					lastUsedAt: null,
				}),
			],
			emailTabContent: createElement(
				'form',
				{ 'data-testid': 'org-invite-form' },
				'Email form',
			),
		}),
		'/@acme/-/members',
	)

	expect(html).toContain('Invite people')
	expect(html).toContain(
		'Send an email or username invite, or share a link. A link&#x27;s full URL is shown once.',
	)
	expect(html).toContain('Invite link')
	expect(html).toContain('Email or username')
	expect(html).toContain('Create invite link')
	expect(html).toContain('Engineering onboarding')
	expect(html).toContain('Engineering, Platform')
	expect(html).toContain('12 / 50 uses')
	expect(html).toContain('Last used ')
	expect(html).toContain('Domains acme.com')
	expect(html).toContain('Billing link')
	expect(html).toContain('3 uses')
	expect(html).toContain('data-testid="org-invite-form"')
})

test('renders empty state when there are no active invite links', async () => {
	const html = await renderStartPage(
		createElement(OrgMembersInviteLinks, {
			clearRevision: 0,
			slug: 'acme',
			queryKey: ['org-members', 'acme'],
			onMessage: () => {},
			teams: [],
			links: [],
			emailTabContent: createElement('div', null, 'Email form'),
		}),
		'/@acme/-/members',
	)

	expect(html).toContain('data-testid="org-invite-links-empty"')
	expect(html).toContain('No active invite links.')
	expect(html).toContain('Create invite link')
})
