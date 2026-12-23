import { rankCommands } from './model.ts'
import { expect, it } from 'vitest'
import { navigationHotkeys } from './hotkeys.ts'
import { commandCatalog } from './catalog.ts'
import { parseSessionInfo } from '#client/session.ts'
it('keeps member-only destinations and actions out of collaborator workspaces', () => {
	const session = parseSessionInfo({
		ok: true,
		session: {
			email: 'test@example.com',
			username: 'test',
			roles: [],
			organizations: [
				{ slug: 'team', displayName: 'Team', role: null, personal: false },
			],
		},
	})
	const commands = commandCatalog(session, 'team', '/@team/-/agents')
	expect(commands.some((command) => command.title === 'Agents')).toBe(true)
	expect(commands.some((command) => command.title === 'Billing')).toBe(false)
	expect(
		commands.some((command) => command.title === 'Create repository'),
	).toBe(false)
})
it('includes navigation tabs and creation actions for an owner', () => {
	const session = parseSessionInfo({
		ok: true,
		session: {
			email: 'test@example.com',
			username: 'test',
			roles: [],
			organizations: [
				{ slug: 'team', displayName: 'Team', role: 'owner', personal: false },
			],
		},
	})
	const commands = commandCatalog(session, 'team', '/@team/-/jobs')
	expect(commands.some((command) => command.title === 'Workflows')).toBe(true)
	expect(
		commands.some((command) => command.title === 'Create repository'),
	).toBe(true)
	expect(commands.some((command) => command.title === 'Billing')).toBe(true)
	expect(new Set(commands.map((command) => command.id)).size).toBe(
		commands.length,
	)
})
it.each([
	{ role: 'owner', chat: false, files: false, expected: [] },
	{ role: 'owner', chat: true, files: false, expected: ['chat'] },
	{ role: 'owner', chat: false, files: true, expected: ['files'] },
	{ role: 'owner', chat: true, files: true, expected: ['chat', 'files'] },
	{ role: null, chat: true, files: true, expected: ['chat'] },
])(
	'matches sidebar access for $role with chat=$chat and files=$files',
	({ role, chat, files, expected }) => {
		const session = parseSessionInfo({
			ok: true,
			session: {
				email: 'test@example.com',
				username: 'test',
				featureFlags: { 'kody-chat': chat, 'files-workspace': files },
				organizations: [
					{ slug: 'team', displayName: 'Team', role, personal: false },
				],
			},
		})
		const destinations = commandCatalog(session, 'team', '/@team/-/agents').map(
			(item) => item.href,
		)
		expect(destinations.includes('/account/chat')).toBe(chat)
		const links = destinations.filter(
			(href) => href === '/@team/-/chat' || href === '/@team/-/files',
		)
		expect(links.sort()).toEqual(expected.map((page) => '/@team/-/' + page))
	},
)

it('keeps every keyboard destination available after menu labels change', () => {
	const session = parseSessionInfo({
		ok: true,
		session: {
			email: 'test@example.com',
			username: 'test',
			roles: [],
			organizations: [
				{ slug: 'test', displayName: 'Test', role: 'owner', personal: true },
			],
		},
	})
	const pages = commandCatalog(session, 'test', '/@test/-/home').filter(
		(item) => item.kind === 'page',
	)
	for (const [, label] of navigationHotkeys)
		expect(pages.map((item) => item.title)).toContain(label)
})

it('finds renamed pages and moved tabs by the previous sidebar headings', () => {
	const session = parseSessionInfo({
		ok: true,
		session: {
			email: 'test@example.com',
			username: 'test',
			roles: [],
			organizations: [
				{ slug: 'test', displayName: 'Test', role: 'owner', personal: true },
			],
		},
	})
	const pages = commandCatalog(session, 'test', '/@test/-/home').filter(
		(c) => c.kind === 'page',
	)
	for (const [query, title] of [
		['email', 'Inbox'],
		['memories', 'Memory'],
		['build apps', 'Apps'],
		['agents & data skills', 'Skills'],
		['organization billing', 'Billing'],
		['credentials integrations', 'Integrations'],
		['activity waiting', 'Waiting'],
	] as const) {
		expect(rankCommands(pages, query, {}).map((c) => c.title)).toContain(title)
	}
})
