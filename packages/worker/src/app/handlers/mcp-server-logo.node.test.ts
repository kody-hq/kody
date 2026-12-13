import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type * as AuthorizeModule from '#worker/authorization/authorize.ts'

const mockModule = vi.hoisted(() => ({
	readAuthenticatedAppUser: vi.fn(),
	getMcpServerSettingById: vi.fn(),
	loadFittedMcpServerLogo: vi.fn(),
	authorize: vi.fn(),
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: (...args: Array<unknown>) =>
		mockModule.readAuthenticatedAppUser(...args),
}))

vi.mock('#worker/mcp-client/settings-service.ts', () => ({
	getMcpServerSettingById: (...args: Array<unknown>) =>
		mockModule.getMcpServerSettingById(...args),
}))

vi.mock('#worker/mcp-client/mcp-server-logo.ts', () => ({
	loadFittedMcpServerLogo: (...args: Array<unknown>) =>
		mockModule.loadFittedMcpServerLogo(...args),
}))

vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => ({
	...(await importOriginal<typeof AuthorizeModule>()),
	authorize: (...args: Array<unknown>) => mockModule.authorize(...args),
}))

const { AuthorizationError } =
	await import('#worker/authorization/authorize.ts')
const { createMcpServerLogoHandler } = await import('./mcp-server-logo.ts')

const personalOrgId = ownerIdFromStored('user-1')
const teamOrgId = ownerIdFromStored('org-acme')

function serverOk() {
	mockModule.getMcpServerSettingById.mockResolvedValueOnce({
		id: 's1',
		name: 'Acme',
		logoKey: 'user-mcp-server-logos/org-acme/s1/abc.webp',
		logoContentType: 'image/webp',
		logoSource: 'favicon',
		faviconSourceHost: 'example.com',
	})
}

function logoOk() {
	serverOk()
	mockModule.loadFittedMcpServerLogo.mockResolvedValueOnce({
		body: new Blob([Uint8Array.from([1, 2, 3])]).stream(),
		size: 3,
		httpEtag: '"abc"',
		contentType: 'image/webp',
		cacheControl: 'private, no-store',
	})
}

function signedIn(orgId = personalOrgId, slug = 'user-1') {
	mockModule.readAuthenticatedAppUser.mockResolvedValueOnce({
		mcpUser: { userId: personIdFromStored('user-1') },
		request: { org: { id: orgId, slug } },
	})
}

function resourceRequestUrl() {
	const options = mockModule.readAuthenticatedAppUser.mock.lastCall?.[2] as
		| { resourceRequest?: Request }
		| undefined
	return options?.resourceRequest?.url
}

test('MCP server logo route is owner-scoped and private', async () => {
	const handler = createMcpServerLogoHandler({} as Env)

	mockModule.readAuthenticatedAppUser.mockResolvedValueOnce(null)
	const anonymous = await handler({
		request: new Request('https://example.com/account/mcp-servers/logos/s1'),
		params: { serverId: 's1' },
	} as never)
	expect(anonymous.status).toBe(404)

	signedIn()
	mockModule.getMcpServerSettingById.mockResolvedValueOnce(null)
	const missing = await handler({
		request: new Request('https://example.com/account/mcp-servers/logos/s1'),
		params: { serverId: 's1' },
	} as never)
	expect(missing.status).toBe(404)

	signedIn()
	mockModule.authorize.mockResolvedValueOnce(undefined)
	logoOk()
	const ok = await handler({
		request: new Request('https://example.com/account/mcp-servers/logos/s1'),
		params: { serverId: 's1' },
	} as never)
	expect(ok.status).toBe(200)
	expect(ok.headers.get('Cache-Control')).toBe('private, no-store')
	expect(ok.headers.get('Content-Type')).toBe('image/webp')
	expect(resourceRequestUrl()).toBe(
		'https://example.com/account/mcp-servers/logos/s1',
	)
	expect(mockModule.getMcpServerSettingById).toHaveBeenLastCalledWith({
		env: {},
		userId: personalOrgId,
		id: 's1',
	})
	expect(mockModule.authorize).toHaveBeenLastCalledWith(
		{ env: {}, request: { org: { id: personalOrgId, slug: 'user-1' } } },
		'integration:read',
		{ type: 'credential', id: 's1', orgId: personalOrgId, label: 'Acme' },
	)
})

test('MCP server logo binds the team org from a same-origin Referer', async () => {
	const handler = createMcpServerLogoHandler({ APP_DB: {} } as Env)
	signedIn(teamOrgId, 'acme')
	mockModule.authorize.mockResolvedValueOnce(undefined)
	logoOk()

	const ok = await handler({
		request: new Request('https://example.com/account/mcp-servers/logos/s1', {
			headers: { Referer: 'https://example.com/@acme/-/mcp-servers' },
		}),
		params: { serverId: 's1' },
	} as never)

	expect(ok.status).toBe(200)
	expect(resourceRequestUrl()).toBe('https://example.com/@acme/-/mcp-servers')
	expect(mockModule.getMcpServerSettingById).toHaveBeenLastCalledWith({
		env: { APP_DB: {} },
		userId: teamOrgId,
		id: 's1',
	})
	expect(mockModule.authorize).toHaveBeenLastCalledWith(
		expect.anything(),
		'integration:read',
		expect.objectContaining({ type: 'credential', id: 's1', orgId: teamOrgId }),
	)
	expect(mockModule.loadFittedMcpServerLogo).toHaveBeenLastCalledWith(
		expect.objectContaining({ userId: teamOrgId }),
	)
})

test('MCP server logo ignores cross-origin Referers', async () => {
	const handler = createMcpServerLogoHandler({ APP_DB: {} } as Env)
	signedIn()
	mockModule.getMcpServerSettingById.mockResolvedValueOnce(null)

	const res = await handler({
		request: new Request('https://example.com/account/mcp-servers/logos/s1', {
			headers: { Referer: 'https://evil.example/@acme/-/mcp-servers' },
		}),
		params: { serverId: 's1' },
	} as never)

	expect(res.status).toBe(404)
	expect(resourceRequestUrl()).toBe(
		'https://example.com/account/mcp-servers/logos/s1',
	)
})

test('MCP server logo 404s without integration:read on the server', async () => {
	const handler = createMcpServerLogoHandler({ APP_DB: {} } as Env)
	// A grant-only collaborator still binds the org, but holds no grant on
	// this server's credential.
	signedIn(teamOrgId, 'acme')
	serverOk()
	mockModule.authorize.mockRejectedValueOnce(
		new AuthorizationError({
			code: 'missing_permission',
			permission: 'integration:read',
			orgId: teamOrgId,
			resource: null,
			message: 'denied',
		}),
	)
	mockModule.loadFittedMcpServerLogo.mockClear()

	const res = await handler({
		request: new Request('https://example.com/account/mcp-servers/logos/s1', {
			headers: { Referer: 'https://example.com/@acme/-/mcp-servers/s1' },
		}),
		params: { serverId: 's1' },
	} as never)

	expect(res.status).toBe(404)
	expect(mockModule.loadFittedMcpServerLogo).not.toHaveBeenCalled()
})
