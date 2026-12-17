import { createElement } from 'react'
import { expect, test } from 'vitest'
import {
	contextFixture,
	pageFixture,
} from '../test-support/execution-contexts-fixtures.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { ExecutionContextsRoute } from './execution-contexts.tsx'

const currentClient = {
	name: '@kodycodes/cli',
	version: '3.17.0',
	latestVersion: '3.17.0',
	outdated: false,
}
const outdatedClient = { ...currentClient, version: '3.16.0', outdated: true }

test.each([
	{ state: 'current', client: currentClient, update: false },
	{ state: 'outdated', client: outdatedClient, update: true },
	{ state: 'unreported', client: null, update: false },
	{
		state: 'latest version unavailable',
		client: { ...currentClient, latestVersion: null },
		update: false,
	},
	{ state: 'offline', client: outdatedClient, offline: true, update: false },
])('Update now visibility when $state', async (fixture) => {
	for (const personalOrg of [true, false]) {
		const orgSlug = personalOrg ? 'jane' : 'team'
		const selected = contextFixture({
			client: fixture.client,
			status: fixture.offline ? 'offline' : 'online',
			canControlDaemon: true,
		})
		const currentHref = `/@${orgSlug}/-/execution-contexts/${selected.id}`
		const html = await renderStartPage(
			createElement(ExecutionContextsRoute, {
				payload: pageFixture({ orgSlug, personalOrg, selected }),
				selectedId: selected.id,
				currentHref,
			}),
			currentHref,
		)
		expect(html).toContain('data-testid="context-daemon-restart"')
		expect(html.includes('data-testid="context-daemon-update"')).toBe(
			fixture.update,
		)
	}
})
