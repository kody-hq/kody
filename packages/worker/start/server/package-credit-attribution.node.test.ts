import { isNotFound } from '@tanstack/react-router'
import { beforeEach, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
	page: vi.fn(),
	credits: vi.fn(),
	header: vi.fn(),
	request: new Request('https://kody.test/_serverFn/package-credits'),
	env: {},
}))

vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => ({
		validator: (schema: { parse: (input: unknown) => unknown }) => ({
			handler:
				(run: (input: { data: unknown }) => Promise<unknown>) =>
				(input: { data: unknown }) =>
					run({ data: schema.parse(input.data) }),
		}),
	}),
}))
vi.mock('cloudflare:workers', () => ({ env: state.env }))
vi.mock('@tanstack/react-start/server', () => ({
	getRequest: () => state.request,
	setResponseHeader: state.header,
}))
vi.mock('../../src/app/env.ts', () => ({ getEnv: () => state.env }))
vi.mock('../../src/app/package-page.ts', () => ({
	loadPackagePage: state.page,
}))
vi.mock('../../src/app/account-packages-data.ts', () => ({
	loadPackageCreditAttributionRow: state.credits,
}))

import { loadPackageCreditAttribution } from './package-credit-attribution.ts'

const data = { username: 'team', kodyId: 'repo' }

beforeEach(() => vi.clearAllMocks())

test('a package viewer without management permission cannot read billing details', async () => {
	state.page.mockResolvedValue({
		kind: 'page',
		viewerCanManage: false,
		ownerPackage: { id: 'pkg-id' },
	})
	const error = await loadPackageCreditAttribution({ data }).catch(
		(error) => error,
	)
	expect(isNotFound(error)).toBe(true)
	expect(state.credits).not.toHaveBeenCalled()
})

test('package billing uses the owner and package from the authorized page', async () => {
	state.page.mockResolvedValue({
		kind: 'page',
		viewerCanManage: true,
		ownerUserId: 'org-id',
		username: 'canonical-team',
		ownerPackage: { id: 'pkg-id' },
	})
	state.credits.mockResolvedValue({ creditsMicroUsd: 0 })
	await expect(loadPackageCreditAttribution({ data })).resolves.toEqual({
		creditsMicroUsd: 0,
	})
	expect(state.page).toHaveBeenCalledWith({
		...data,
		env: state.env,
		request: state.request,
		view: 'tab',
	})
	expect(state.credits).toHaveBeenCalledWith({
		env: state.env,
		stableUserId: 'org-id',
		username: 'canonical-team',
		packageId: 'pkg-id',
	})
	expect(state.header).toHaveBeenCalledWith(
		'Cache-Control',
		'private, no-store',
	)
})
