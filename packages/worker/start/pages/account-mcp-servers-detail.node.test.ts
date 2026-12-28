import { expect, test, vi } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { renderMcpServerDetail } from './account-mcp-servers-detail.tsx'

const href = '/@acme/-/mcp-servers/tasks'
const approve = href + '/authorize'

async function render(allowedTools: Array<string>, authUrl: string | null) {
	const noop = vi.fn()
	const usageDraft = { usageMode: 'any' as const, allowedPackageIds: [] }
	const added = '2026-01-01T00:00:00Z'
	return renderStartPage(
		renderMcpServerDetail({
			server: {
				...usageDraft,
				id: 'tasks',
				name: 'tasks',
				url: 'https://tasks.example/mcp',
				state: 'authenticating',
				enabled: true,
				connected: false,
				toolCount: 0,
				tools: [],
				allowedTools,
				authUrl,
				error: null,
				hasRefreshToken: false,
				createdAt: added,
				updatedAt: added,
				autoLogoPath: null,
				catalogLogoPath: null,
				oauthClientId: null,
			},
			usageDraft,
			packageApproval: null,
			onPackageApprove: noop,
			usageSaving: false,
			exposureSaving: false,
			onExposureSave: noop,
			isMutating: false,
			closeHref: href,
			deleteArmed: false,
			deleting: false,
			oauthClientSaving: false,
			onDeleteArm: noop,
			onDeleteReset: noop,
			onUsageDraftChange: noop,
			onUsageSave: noop,
			onReconnect: noop,
			onRefresh: noop,
			onToggleEnabled: noop,
			onDelete: noop,
			onOAuthClientSave: noop,
			onOAuthClientRemove: noop,
		}),
		href,
	)
}

test('offer the consent link only for an available request', async () => {
	expect(await render(['list'], approve)).toContain('href="' + approve + '"')
	const unavailable = await render(['list'], null)
	expect(unavailable).not.toContain(approve)
	expect(unavailable).toContain('Choose Reconnect for a new link')
})

test.each([approve, null])(
	'an invalid tool list requires a new connection with link %s',
	async (url) => {
		const html = await render([], url)
		expect(html).toContain(
			'The saved tool list is invalid. Add a new connection.',
		)
		expect(html).not.toContain(approve)
		expect(html).not.toContain('Choose Reconnect for a new link')
	},
)
