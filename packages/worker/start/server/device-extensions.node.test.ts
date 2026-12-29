import { beforeEach, expect, test, vi } from 'vitest'
import {
	checkDeviceExtension,
	loadDeviceExtensions,
} from './device-extensions.ts'

const mocks = vi.hoisted(() => ({
	scope: vi.fn(),
	website: vi.fn(),
	call: vi.fn(),
	list: vi.fn(),
}))

vi.mock('@tanstack/react-start', () => ({
	createServerOnlyFn: <T>(fn: T) => fn,
	createServerFn: () => ({
		validator: (schema: { parse: (data: unknown) => unknown }) => ({
			handler:
				(fn: (args: { data: unknown }) => unknown) =>
				async ({ data }: { data: unknown }) =>
					fn({ data: schema.parse(data) }),
		}),
	}),
}))
vi.mock('./collection-context.ts', () => ({
	loadScopedCollection: mocks.scope,
}))
vi.mock('#app/website-capability.ts', () => ({
	websiteCapabilityContext: mocks.website,
}))
vi.mock('#mcp/capabilities/execution-contexts/device-extensions.ts', () => ({
	deviceExtensionCallCapability: { handler: mocks.call },
	deviceExtensionListCapability: { handler: mocks.list },
}))

const selector = {
	orgSlug: 'personal',
	extension: 'imessage',
	context: 'ec_mac',
}
const scope = {
	bindings: {},
	user: { id: 'owner' },
	request: new Request('https://kody.test/'),
}
const ctx = { callerContext: { user: scope.user } }

beforeEach(() => {
	vi.resetAllMocks()
	mocks.scope.mockResolvedValue(scope)
	mocks.website.mockReturnValue(ctx)
})

test('the integrations page can only request status in the signed-in scope and returns a permission summary', async () => {
	const summary = {
		checks: [{ label: 'Contacts', value: 'Readable' }],
		nextSteps: [],
	}
	mocks.call.mockResolvedValue({
		...summary,
		runner: 'desktop',
		extra: 'private',
	})
	await expect(checkDeviceExtension({ data: selector })).resolves.toEqual(
		summary,
	)
	expect(mocks.scope).toHaveBeenCalledWith(
		expect.objectContaining({ orgSlug: 'personal', section: 'integrations' }),
	)
	expect(mocks.website).toHaveBeenCalledWith({
		env: scope.bindings,
		user: scope.user,
		request: scope.request,
	})
	expect(mocks.call).toHaveBeenCalledWith(
		{ extension: 'imessage', context: 'ec_mac', action: 'status' },
		ctx,
	)
})

test('a browser cannot supply an action or command input, or choose a different actor', async () => {
	for (const extra of [
		{ action: 'send' },
		{ input: { confirmSend: true } },
		{ userId: 'other' },
	]) {
		await expect(
			checkDeviceExtension({ data: { ...selector, ...extra } }),
		).rejects.toThrow(/unrecognized/i)
	}
	expect(mocks.scope).not.toHaveBeenCalled()
	expect(mocks.call).not.toHaveBeenCalled()
})

test('authorization must finish before either capability runs', async () => {
	mocks.scope.mockRejectedValue(new Error('Not a member'))
	await expect(checkDeviceExtension({ data: selector })).rejects.toThrow(
		'Not a member',
	)
	await expect(
		loadDeviceExtensions({ data: { orgSlug: 'team' } }),
	).rejects.toThrow('Not a member')
	expect(mocks.call).not.toHaveBeenCalled()
	expect(mocks.list).not.toHaveBeenCalled()
})

test('the catalog projects only display metadata and forwards machine pagination', async () => {
	const visible = {
		id: 'imessage',
		name: 'iMessage',
		description: 'Use a Mac',
		platform: 'darwin',
		keywords: ['iMessage'],
	}
	mocks.list.mockResolvedValue({
		extensions: [
			{ ...visible, instructions: 'For agents', actions: { send: 'send' } },
		],
		machines: [],
		nextCursor: 'next',
	})
	const page = await loadDeviceExtensions({
		data: { orgSlug: 'personal', cursor: 'previous' },
	})
	expect(page).toEqual({
		extensions: [visible],
		machines: [],
		nextCursor: 'next',
	})
	expect(mocks.list).toHaveBeenCalledWith({ cursor: 'previous' }, ctx)
})
