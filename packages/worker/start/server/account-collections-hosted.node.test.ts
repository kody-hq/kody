import { beforeEach, expect, test, vi } from 'vitest'
import { PermissionDeniedError } from '#universal/permission-denied.ts'

const state = vi.hoisted(() => ({
	scope: vi.fn(),
	prepare: vi.fn(),
	direct: [{ slug: 'files' }],
	workspace: { servers: [] },
}))
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => {
		const builder = {
			validator: () => builder,
			handler: (fn: unknown) => fn,
		}
		return builder
	},
}))
vi.mock('./collection-context.ts', () => ({
	loadScopedCollection: state.scope,
}))
vi.mock('./document-head.ts', () => ({ loadDocumentHead: () => null }))
vi.mock('#app/platform-integration-catalog.ts', () => ({
	loadPlatformIntegrationCatalog: async () => state.direct,
}))
vi.mock('#app/account-mcp-servers-data.ts', () => ({
	loadAccountMcpServersData: async () => state.workspace,
}))

const { loadIntegrationPlatformCatalog, loadMcpServersPage } =
	await import('./account-collections.ts')
const data = { orgSlug: 'acme' }
const setup = { data: { ...data, hostedName: 'files' } }
beforeEach(() => {
	state.scope.mockResolvedValue({
		bindings: { APP_DB: { prepare: state.prepare } },
		request: new Request('https://kody.test/@acme/-/mcp-servers/new'),
		user: { request: { org: { id: 'org-1' } } },
	})
	state.prepare.mockImplementation(() => {
		throw new Error('Directory temporarily unavailable')
	})
})

test('a hosted directory outage leaves direct sign-in choices available', async () => {
	await expect(loadIntegrationPlatformCatalog({ data })).resolves.toEqual({
		apps: state.direct,
		hosted: null,
	})
})

test('a failed listing lookup keeps custom setup available without trusting the prefill', async () => {
	await expect(loadMcpServersPage(setup)).resolves.toMatchObject({
		payload: state.workspace,
		hostedPreset: null,
	})
})

test('workspace access is required before either directory read', async () => {
	state.prepare.mockClear()
	const denied = new PermissionDeniedError('denied')
	state.scope.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied)
	await expect(loadIntegrationPlatformCatalog({ data })).rejects.toBe(denied)
	await expect(loadMcpServersPage(setup)).rejects.toBe(denied)
	expect(state.prepare).not.toHaveBeenCalled()
})

test('a denied directory read cannot downgrade setup to a custom connection', async () => {
	const denied = new PermissionDeniedError('denied')
	state.prepare.mockImplementationOnce(() => {
		throw denied
	})
	await expect(loadMcpServersPage(setup)).rejects.toBe(denied)
})

test('an empty hosted list is distinct from a directory outage', async () => {
	state.prepare.mockReturnValueOnce({ all: async () => ({ results: [] }) })
	await expect(loadIntegrationPlatformCatalog({ data })).resolves.toEqual({
		apps: state.direct,
		hosted: [],
	})
})

test('blank setup and status reads never depend on a listing', async () => {
	state.prepare.mockClear()
	await loadMcpServersPage({ data })
	await loadMcpServersPage({ data: { ...setup.data, includeStatus: true } })
	expect(state.prepare).not.toHaveBeenCalled()
})

test('setup returns a free name without exposing other workspace credentials', async () => {
	const bind = vi.fn(() => ({
		all: async () => ({
			results: [
				{ name: 'files' },
				{ name: 'files-2' },
				{ name: 'private-credential' },
			],
		}),
	}))
	state.prepare
		.mockReturnValueOnce({
			bind: () => ({
				first: async () => ({
					name: 'files',
					label: 'Files',
					description: 'Read files.',
					url: 'https://files.example.com/mcp',
					oauth_scopes: 'read files',
					scope_set: 'files read',
					tool_set: 'get_file list_files',
					revision: 3,
					visibility: 'published',
				}),
			}),
		})
		.mockReturnValueOnce({ bind })
	const page = await loadMcpServersPage(setup)
	expect(bind).toHaveBeenCalledWith('org-1', 'org-1')
	expect(page.hostedPreset).toMatchObject({
		name: 'files',
		suggestedName: 'files-3',
		oauthScopes: ['read', 'files'],
		allowedTools: ['get_file', 'list_files'],
		revision: 3,
	})
	expect(JSON.stringify(page)).not.toContain('private-credential')
})
