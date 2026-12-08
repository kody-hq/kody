import { beforeEach, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
	readList: vi.fn(),
	readUsage: vi.fn(),
	readDetail: vi.fn(),
	readText: vi.fn(),
	readEvents: vi.fn(),
	readSenderOptions: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => {
		let validate = (data: unknown) => data
		const builder = {
			validator: (fn: typeof validate) => {
				validate = fn
				return builder
			},
			handler:
				(run: (input: { data: unknown }) => unknown) =>
				(input: { data?: unknown } = {}) =>
					run({ data: validate(input.data) }),
		}
		return builder
	},
}))
vi.mock('./collection-context.ts', () => ({
	loadScopedCollection: async () => ({
		bindings: { APP_DB: {} },
		user: { request: { org: { id: 'team' } }, mcpUser: { userId: 'member' } },
	}),
	loadPersonalCollection: async () => {
		throw new Error('personal collection is not used by org email reads')
	},
}))
vi.mock('../../src/app/account-email-data.ts', () => ({
	readAccountEmailData: state.readList,
	readAccountEmailUsage: state.readUsage,
	loadAccountEmailDetail: state.readDetail,
	loadAccountEmailText: state.readText,
	loadAccountEmailDeliveryEvents: state.readEvents,
	loadAccountEmailSenderOptions: state.readSenderOptions,
}))
const { AuthorizationError } =
	await import('#worker/authorization/authorize.ts')
const {
	loadEmailList,
	loadEmailDetail,
	loadEmailText,
	loadEmailUsage,
	loadEmailDeliveryEvents,
	loadEmailSenderOptions,
} = await import('./email.ts')

const list = {
	org: 'team',
	query: '',
	view: 'inbox',
	page: 1,
	pageSize: 25,
} as const

function denial(code: 'missing_permission' | 'wrong_org') {
	return new AuthorizationError({
		code,
		permission: 'email:read',
		orgId: null,
		resource: null,
		message: 'Missing email:read.',
	})
}

beforeEach(() => {
	vi.resetAllMocks()
	state.readList.mockResolvedValue({ selectedMessage: null, messages: [] })
	state.readDetail.mockResolvedValue(null)
})

test('a member without email:read gets the missing-grant state, not an error', async () => {
	state.readList.mockRejectedValue(denial('missing_permission'))
	state.readDetail.mockRejectedValue(denial('missing_permission'))
	await expect(loadEmailList({ data: list })).resolves.toEqual({
		missingGrant: 'email:read',
	})
	await expect(
		loadEmailDetail({ data: { org: 'team', messageId: 'm1' } }),
	).resolves.toBeNull()
})

test('a member with email:read reads the mailbox', async () => {
	await expect(loadEmailList({ data: list })).resolves.toEqual({
		messages: [],
	})
	await loadEmailDetail({ data: { org: 'team', messageId: 'm1' } })
	expect(state.readDetail).toHaveBeenCalledWith(
		expect.objectContaining({ messageId: 'm1' }),
	)
})

test('other authorization failures and real errors still throw', async () => {
	state.readList.mockRejectedValue(denial('wrong_org'))
	await expect(loadEmailList({ data: list })).rejects.toBeInstanceOf(
		AuthorizationError,
	)
	state.readList.mockRejectedValue(
		new AuthorizationError({
			code: 'missing_permission',
			permission: 'billing:read',
			orgId: null,
			resource: null,
			message: 'Missing billing:read.',
		}),
	)
	await expect(loadEmailList({ data: list })).rejects.toBeInstanceOf(
		AuthorizationError,
	)
	state.readDetail.mockRejectedValue(new Error('D1 down'))
	await expect(
		loadEmailDetail({ data: { org: 'team', messageId: 'm1' } }),
	).rejects.toThrow('D1 down')
})

test('the list skips mailbox summary data and the separate usage read has the same denial', async () => {
	await loadEmailList({ data: list })
	expect(state.readList).toHaveBeenCalledWith(
		expect.objectContaining({ includeMailboxSummary: false }),
	)
	expect(state.readUsage).not.toHaveBeenCalled()
	state.readUsage.mockRejectedValue(denial('missing_permission'))
	await expect(loadEmailUsage({ data: { org: 'team' } })).resolves.toEqual({
		missingGrant: 'email:read',
	})
})

test('delivery history is separate from message detail and follows mailbox access', async () => {
	const data = { org: 'team', messageId: 'm1' }
	await loadEmailDetail({ data })
	expect(state.readDetail).toHaveBeenCalledWith(
		expect.objectContaining({ includeDeliveryEvents: false }),
	)
	expect(state.readEvents).not.toHaveBeenCalled()
	state.readEvents.mockRejectedValueOnce(denial('missing_permission'))
	await expect(loadEmailDeliveryEvents({ data })).resolves.toEqual([])
	state.readEvents.mockRejectedValueOnce(denial('wrong_org'))
	await expect(loadEmailDeliveryEvents({ data })).rejects.toBeInstanceOf(
		AuthorizationError,
	)
})

test('sender package options are not part of the message read and require mailbox access', async () => {
	const data = { org: 'team', messageId: 'm1' }
	await loadEmailDetail({ data })
	expect(state.readDetail).toHaveBeenCalledWith(
		expect.objectContaining({ includeSenderOptions: false }),
	)
	expect(state.readSenderOptions).not.toHaveBeenCalled()
	state.readSenderOptions.mockRejectedValueOnce(denial('missing_permission'))
	await expect(loadEmailSenderOptions({ data })).resolves.toBeNull()
	state.readSenderOptions.mockRejectedValueOnce(denial('wrong_org'))
	await expect(loadEmailSenderOptions({ data })).rejects.toBeInstanceOf(
		AuthorizationError,
	)
})

test('the detail response leaves text for the protected text read', async () => {
	const data = { org: 'team', messageId: 'm1' }
	state.readDetail.mockResolvedValue({
		id: 'm1',
		headers: null,
		text_body: 'plain text',
		html_body: '<p>HTML</p>',
	})
	await expect(loadEmailDetail({ data })).resolves.toEqual({
		id: 'm1',
		headers: null,
		html_body: '<p>HTML</p>',
	})
	expect(state.readDetail).toHaveBeenCalledWith(
		expect.objectContaining({ includeTextBody: false }),
	)
	expect(state.readText).not.toHaveBeenCalled()
	state.readText.mockResolvedValueOnce('plain text')
	await expect(loadEmailText({ data })).resolves.toBe('plain text')
	state.readText.mockRejectedValueOnce(denial('missing_permission'))
	await expect(loadEmailText({ data })).resolves.toBeNull()
	state.readText.mockRejectedValueOnce(denial('wrong_org'))
	await expect(loadEmailText({ data })).rejects.toBeInstanceOf(
		AuthorizationError,
	)
})
