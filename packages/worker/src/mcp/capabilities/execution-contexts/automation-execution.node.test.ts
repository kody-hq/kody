import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'

const mocks = vi.hoisted(() => ({
	authorize: vi.fn(),
	authorizePackageRead: vi.fn(),
	authorizePackageWrite: vi.fn(),
	getJobById: vi.fn(),
	resolveSavedPackageRef: vi.fn(),
	loadDeclaredAutomation: vi.fn(),
	getAutomationExecutionOverride: vi.fn(),
	setAutomationExecutionOverride: vi.fn(),
}))

const request = { org: { id: 'org-1' }, actor: { userId: 'person-1' } }

vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>()
	return {
		...actual,
		authorize: (...args: Array<unknown>) => mocks.authorize(...args),
		authorizePackageRead: (...args: Array<unknown>) =>
			mocks.authorizePackageRead(...args),
		authorizePackageWrite: (...args: Array<unknown>) =>
			mocks.authorizePackageWrite(...args),
	}
})

vi.mock('#worker/execution-contexts/service.ts', () => ({
	requireExecutionContextsCaller: async (ctx: { env: Env }) => ({
		env: ctx.env,
		request,
		userId: request.actor.userId,
		orgId: request.org.id,
	}),
	describeUserExecutionChain: async () => ({ names: [], summary: '' }),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({
		getJobById: (...args: Array<unknown>) => mocks.getJobById(...args),
	}),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	resolveSavedPackageRef: (...args: Array<unknown>) =>
		mocks.resolveSavedPackageRef(...args),
}))

vi.mock('#worker/package-invocations/automation-routing.ts', () => ({
	loadDeclaredAutomation: (...args: Array<unknown>) =>
		mocks.loadDeclaredAutomation(...args),
}))

vi.mock(
	'#worker/execution-contexts/automation-settings.ts',
	async (importOriginal) => {
		const actual = await importOriginal<Record<string, unknown>>()
		return {
			...actual,
			getAutomationExecutionOverride: (...args: Array<unknown>) =>
				mocks.getAutomationExecutionOverride(...args),
			setAutomationExecutionOverride: (...args: Array<unknown>) =>
				mocks.setAutomationExecutionOverride(...args),
		}
	},
)

const { automationExecutionGetCapability, automationExecutionSetCapability } =
	await import('./automation-execution.ts')

const ctx = {
	env: { APP_DB: {} } as Env,
	callerContext: createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored('user-1'),
			email: 'user@example.com',
			displayName: 'User',
			username: 'user',
		},
	}),
} as never
const denied = new Error('denied')
const savedPackage = {
	id: 'pkg-1',
	userId: ownerIdFromStored('org-1'),
	name: 'pkg',
	kodyId: '@org/pkg',
	sourceId: 'source-1',
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.authorize.mockResolvedValue(undefined)
	mocks.authorizePackageRead.mockResolvedValue(undefined)
	mocks.authorizePackageWrite.mockResolvedValue(undefined)
	mocks.getJobById.mockResolvedValue({
		record: { id: 'job-b', name: 'Job B', sourceId: 'source-1' },
	})
	mocks.resolveSavedPackageRef.mockResolvedValue(savedPackage)
	mocks.loadDeclaredAutomation.mockResolvedValue({
		found: true,
		declared: null,
	})
	mocks.getAutomationExecutionOverride.mockResolvedValue(null)
})

test('automationExecutionSet checks job:write on the target job before writing', async () => {
	mocks.authorize.mockRejectedValue(denied)
	await expect(
		automationExecutionSetCapability.handler(
			{ kind: 'job', jobId: 'job-b', execution: { context: 'cloud' } },
			ctx,
		),
	).rejects.toBe(denied)
	expect(mocks.authorize).toHaveBeenCalledWith(
		expect.anything(),
		'job:write',
		expect.objectContaining({ type: 'job', id: 'job-b', orgId: 'org-1' }),
	)
	expect(mocks.setAutomationExecutionOverride).not.toHaveBeenCalled()
})

test('automationExecutionSet writes once the target job is authorized', async () => {
	await automationExecutionSetCapability.handler(
		{ kind: 'job', jobId: 'job-b', execution: { context: 'cloud' } },
		ctx,
	)
	expect(mocks.authorize).toHaveBeenCalledWith(
		expect.anything(),
		'job:write',
		expect.objectContaining({ type: 'job', id: 'job-b' }),
	)
	expect(mocks.setAutomationExecutionOverride).toHaveBeenCalledTimes(1)
})

test('automationExecutionGet checks job:read on the target job before reading', async () => {
	mocks.authorize.mockRejectedValue(denied)
	await expect(
		automationExecutionGetCapability.handler(
			{ kind: 'job', jobId: 'job-b' },
			ctx,
		),
	).rejects.toBe(denied)
	expect(mocks.authorize).toHaveBeenCalledWith(
		expect.anything(),
		'job:read',
		expect.objectContaining({ type: 'job', id: 'job-b' }),
	)
	expect(mocks.loadDeclaredAutomation).not.toHaveBeenCalled()
	expect(mocks.getAutomationExecutionOverride).not.toHaveBeenCalled()
})

test.each(['webhook', 'subscription'] as const)(
	'automationExecutionSet checks package:write on the package declaring the %s',
	async (kind) => {
		mocks.authorizePackageWrite.mockRejectedValue(denied)
		await expect(
			automationExecutionSetCapability.handler(
				{
					kind,
					packageId: 'pkg-1',
					name: 'hook',
					execution: { context: 'cloud' },
				},
				ctx,
			),
		).rejects.toBe(denied)
		expect(mocks.authorizePackageWrite).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ id: 'pkg-1', userId: savedPackage.userId }),
		)
		expect(mocks.loadDeclaredAutomation).not.toHaveBeenCalled()
		expect(mocks.setAutomationExecutionOverride).not.toHaveBeenCalled()
	},
)

test.each(['webhook', 'subscription'] as const)(
	'automationExecutionGet checks package:read on the package declaring the %s',
	async (kind) => {
		mocks.authorizePackageRead.mockRejectedValue(denied)
		await expect(
			automationExecutionGetCapability.handler(
				{ kind, packageId: 'pkg-1', name: 'hook' },
				ctx,
			),
		).rejects.toBe(denied)
		expect(mocks.authorizePackageRead).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ id: 'pkg-1' }),
		)
		expect(mocks.authorizePackageWrite).not.toHaveBeenCalled()
		expect(mocks.getAutomationExecutionOverride).not.toHaveBeenCalled()
	},
)
