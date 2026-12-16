import { createElement } from 'react'
import { expect, test, vi } from 'vitest'
import type {
	PackageCredentialNeedView,
	PackageCredentialsView,
} from '#universal/credential-contracts.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { usePackageMappingEditor } from './package-credentials-editor.tsx'
import {
	renderCredentialsTab,
	renderMappingsTab,
} from './package-credentials-tabs.tsx'

const editorMocks = vi.hoisted(() => ({ mutateAsync: vi.fn() }))

vi.mock('../credential-mutation.ts', () => ({
	useCredentialMutation: () => ({ mutateAsync: editorMocks.mutateAsync }),
}))

function need(
	key: string,
	supplier?: 'publisher' | 'executor',
	required?: boolean,
): PackageCredentialNeedView {
	return {
		key,
		kind: 'oauth',
		provider: key,
		description: `${key} credentials`,
		multiple: false,
		...(supplier ? { supplier } : {}),
		...(supplier === 'executor' ? { required } : {}),
		defaults: { org: null, mine: null },
		effective: {
			source: 'none',
			status: 'unbound',
			credentials: [],
			candidates: [],
			createUrl: null,
		},
		options: [],
		createUrl: '/credentials/new',
	}
}

function incomplete(needKey: string) {
	return {
		needKey,
		where: { type: 'default' as const },
		status: 'unbound' as const,
	}
}

test('executor needs show per-runner supply without publisher mapping attention', async () => {
	const view: PackageCredentialsView = {
		ok: true,
		package: { id: 'package-a', kodyId: 'repo', canManage: false },
		needs: [
			need('publisher-calendar', 'publisher'),
			need('visitor-calendar', 'executor', true),
			need('optional-calendar', 'executor', false),
		],
		triggers: [],
		locked: [],
		incomplete: [
			incomplete('publisher-calendar'),
			incomplete('visitor-calendar'),
			incomplete('optional-calendar'),
		],
	}
	const html = await renderStartPage(
		renderCredentialsTab({
			orgSlug: 'team',
			username: 'team',
			kodyId: 'repo',
			view,
		}),
	)

	const bannerStart = html.indexOf(
		'data-testid="package-credentials-incomplete"',
	)
	const bannerEnd = html.indexOf('</section>', bannerStart)
	const banner = html.slice(bannerStart, bannerEnd)
	expect(banner).toContain('1 mapping needs attention')
	expect(banner).toContain('publisher-calendar')
	expect(banner).not.toContain('visitor-calendar')
	expect(banner).not.toContain('optional-calendar')
	expect(html).toContain('Set by the publisher')
	expect(html).toContain('Publisher credentials:<!-- --> <!-- -->Not set')
	expect(html).toContain('Required')
	expect(html).toContain('Optional')

	for (const key of ['visitor-calendar', 'optional-calendar']) {
		const row = html.match(
			new RegExp(`<tr[^>]*data-testid="package-need-${key}"[\\s\\S]*?<\\/tr>`),
		)?.[0]
		expect(row).toBeDefined()
		expect(row).toContain('Each person who runs it supplies their own')
		expect(row).toContain('Executor')
		expect(row).not.toContain('No matching credential')
		expect(row).not.toContain('No credential')
	}
})

test('flag-off needs keep missing mapping attention and status', async () => {
	const html = await renderStartPage(
		renderCredentialsTab({
			orgSlug: 'team',
			username: 'team',
			kodyId: 'repo',
			view: {
				ok: true,
				package: { id: 'package-a', kodyId: 'repo', canManage: false },
				needs: [need('legacy-calendar')],
				triggers: [],
				locked: [],
				incomplete: [incomplete('legacy-calendar')],
			},
		}),
	)

	expect(html).toContain('1 mapping needs attention')
	expect(html).toContain('No matching credential')
	expect(html).toContain('No credential')
	expect(html).not.toContain('Each person who runs it supplies their own')
	expect(html).not.toContain('data-credential-supplier="executor"')
})

test('grandfathered publisher personal defaults offer only a clear action when mapped', async () => {
	const mappedNeed = {
		...need('publisher-calendar', 'publisher'),
		defaults: {
			org: null,
			mine: {
				credentials: [
					{
						id: 'credential-a',
						name: 'calendar-default',
						kind: 'oauth' as const,
						scope: 'personal' as const,
					},
				],
				unusableIds: [],
				updatedAt: '2026-01-01T00:00:00.000Z',
				updatedBy: null,
			},
		},
	}
	const emptyNeed = need('publisher-empty', 'publisher')
	const view: PackageCredentialsView = {
		ok: true,
		package: { id: 'package-a', kodyId: 'repo', canManage: false },
		needs: [mappedNeed, emptyNeed],
		triggers: [],
		locked: [],
		incomplete: [],
	}
	function MappingEditor() {
		const editor = usePackageMappingEditor('team', {
			actorKey: null,
			readPage: () => ({ username: 'team', kodyId: 'repo', orgSlug: 'team' }),
			onSaved: () => {},
		})
		return renderMappingsTab({
			orgSlug: 'team',
			username: 'team',
			kodyId: 'repo',
			view,
			renderMappingCell: editor.renderCell,
		})
	}
	const html = await renderStartPage(createElement(MappingEditor))

	expect(html).toContain(
		'aria-label="Clear your default for publisher-calendar"',
	)
	expect(html).not.toContain(
		'aria-label="Change your default for publisher-calendar"',
	)
	expect(html).not.toContain(
		'aria-label="Clear your default for publisher-empty"',
	)
})

test('unbound needs with a possible match point at Mappings instead of add', async () => {
	const match = {
		id: 'cred-raw-id-123',
		name: 'Work calendar',
		kind: 'oauth' as const,
		scope: 'org' as const,
	}
	const calendar = need('calendar')
	calendar.effective = { ...calendar.effective, candidates: [match] }
	calendar.createUrl = '/credentials/new?need=calendar'
	const view: PackageCredentialsView = {
		ok: true,
		package: { id: 'package-a', kodyId: 'repo', canManage: true },
		needs: [calendar],
		triggers: [],
		locked: [],
		incomplete: [{ ...incomplete('calendar'), possibleMatches: [match] }],
	}
	const context = { orgSlug: 'team', username: 'team', kodyId: 'repo', view }

	const credentialsHtml = await renderStartPage(renderCredentialsTab(context))
	expect(credentialsHtml).toContain('Not linked yet')
	expect(credentialsHtml).toContain('Work calendar')
	expect(credentialsHtml).toContain('looks like a match')
	expect(credentialsHtml).toContain('Link it in Mappings')
	expect(credentialsHtml).toContain('#package-mapping-calendar')
	expect(credentialsHtml).not.toContain('No matching credential')
	expect(credentialsHtml).not.toContain('>No credential<')
	expect(credentialsHtml).not.toContain('Add a credential')
	expect(credentialsHtml).not.toContain('cred-raw-id-123<')

	const mappingsHtml = await renderStartPage(renderMappingsTab(context))
	expect(mappingsHtml).toContain('Not linked yet')
	expect(mappingsHtml).not.toContain('Add a credential for')
	expect(mappingsHtml).not.toContain('Link it in Mappings')
})

test('a publisher possible match sends non-managers to a package manager', async () => {
	const match = {
		id: 'cred-raw-id-456',
		name: 'Team calendar',
		kind: 'oauth' as const,
		scope: 'org' as const,
	}
	const calendar = need('calendar', 'publisher')
	calendar.effective = { ...calendar.effective, candidates: [match] }
	calendar.createUrl = '/credentials/new?need=calendar'
	const view: PackageCredentialsView = {
		ok: true,
		package: { id: 'package-a', kodyId: 'repo', canManage: false },
		needs: [calendar],
		triggers: [],
		locked: [],
		incomplete: [{ ...incomplete('calendar'), possibleMatches: [match] }],
	}
	const context = { orgSlug: 'team', username: 'team', kodyId: 'repo', view }

	const html = await renderStartPage(renderCredentialsTab(context))
	expect(html).toContain('Possible match')
	expect(html).toContain('Team calendar')
	expect(html).toContain('ask a package manager to link it')
	expect(html).toContain('A package manager can link it.')
	expect(html).not.toContain('Link it in Mappings')
	expect(html).not.toContain('pick it in')
	expect(html).toContain('Add a credential')
	expect(html).not.toContain('cred-raw-id-456<')
})

test('a publisher trigger possible match routes managers to Mappings', async () => {
	const match = {
		id: 'cred-raw-id-789',
		name: 'Team calendar',
		kind: 'oauth' as const,
		scope: 'org' as const,
	}
	const view: PackageCredentialsView = {
		ok: true,
		package: { id: 'package-a', kodyId: 'repo', canManage: true },
		needs: [need('calendar', 'publisher')],
		triggers: [],
		locked: [],
		incomplete: [
			{
				needKey: 'calendar',
				where: { type: 'trigger', trigger: { kind: 'cron', name: 'nightly' } },
				status: 'unbound',
				possibleMatches: [match],
			},
		],
	}
	const context = { orgSlug: 'team', username: 'team', kodyId: 'repo', view }

	const html = await renderStartPage(renderCredentialsTab(context))
	expect(html).toContain('looks like a match; pick it in Default mappings.')
	expect(html).toContain('href="/@team/repo/mappings"')
	expect(html).not.toContain('href="/@team/repo/triggers"')
	expect(await renderStartPage(renderMappingsTab(context))).toContain(
		'1 mapping needs attention',
	)
})

test('only a package manager can choose between publisher credential matches', async () => {
	const calendar = need('calendar', 'publisher')
	calendar.effective = {
		...calendar.effective,
		source: 'auto',
		status: 'ambiguous',
		candidates: ['team-calendar', 'backup-calendar'].map((name) => ({
			id: name,
			name,
			kind: 'oauth',
			scope: 'org',
		})),
	}
	function MappingEditor({ canManage }: { canManage: boolean }) {
		const editor = usePackageMappingEditor('team', {
			actorKey: null,
			readPage: () => ({ username: 'team', kodyId: 'repo', orgSlug: 'team' }),
			onSaved: () => {},
		})
		return renderMappingsTab({
			orgSlug: 'team',
			username: 'team',
			kodyId: 'repo',
			view: {
				ok: true,
				package: { id: 'package-a', kodyId: 'repo', canManage },
				needs: [calendar],
				triggers: [],
				locked: [],
				incomplete: [{ ...incomplete('calendar'), status: 'ambiguous' }],
			},
			renderMappingCell: editor.renderCell,
		})
	}
	const manager = await renderStartPage(
		createElement(MappingEditor, { canManage: true }),
	)
	expect(manager).toContain(
		'aria-label="Credential for calendar in the org default"',
	)
	expect(manager).toContain(
		'<option value="team-calendar">team-calendar</option>',
	)
	expect(manager).toContain(
		'<option value="backup-calendar">backup-calendar</option>',
	)
	expect(manager).toContain('href="#package-mapping-calendar"')
	expect(manager).toContain('id="package-mapping-calendar"')
	expect(manager).not.toContain('Only match')

	const viewer = await renderStartPage(
		createElement(MappingEditor, { canManage: false }),
	)
	expect(viewer).not.toContain('<select')
	expect(viewer).toContain('Ask a package manager to choose.')
})
