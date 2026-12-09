import { beforeEach, expect, test, vi } from 'vitest'
const state = vi.hoisted(() => ({
	row: vi.fn(),
	resolve: vi.fn(),
	write: vi.fn(),
	disable: vi.fn(),
	enable: vi.fn(),
	hasApprovedOff: vi.fn(),
	plan: vi.fn(),
	apply: vi.fn(),
	arm: vi.fn(),
	narrow: vi.fn(),
	reenableRefusal: vi.fn(),
}))
vi.mock('#worker/enablements/repo.ts', () => ({
	getEnablementById: state.row,
}))
vi.mock('#worker/enablements/service.ts', () => ({
	armCronJobsForCallerEnablementIds: state.arm,
	disableEnablementForCaller: state.disable,
	enableTriggerForCaller: state.enable,
	hasApprovedOffWebhookEnablement: state.hasApprovedOff,
	isNarrowableEmailCatchAll: (row: { origin?: string }) =>
		row.origin === 'migrated',
	narrowEmailCatchAllForCaller: state.narrow,
	planTriggerEnablementForCaller: state.plan,
	runNewEnablementPlans: state.apply,
	webhookReenableRefusalForCaller: state.reenableRefusal,
}))
vi.mock('#worker/credentials/package-credential-mapping-changes.ts', () => ({
	resolveMappingChanges: state.resolve,
	writeMappingChanges: state.write,
	MappingWriteRefused: class extends Error {},
}))
vi.mock('#worker/credentials/package-credential-mappings.ts', () => ({
	loadPackageMappingScope: async (input: unknown) => input,
	buildPackageCredentialsView: async () => ({ ok: true }),
}))
import { TriggerEnablementError } from '#worker/enablements/trigger-enablement-error.ts'
import { mutatePackageCredentialMappings } from './package-credentials.ts'
const scope = {
	env: { APP_DB: {} },
	request: { actor: { userId: 'actor-a' } },
	savedPackage: { id: 'package-a', userId: 'org-a' },
	baseUrl: 'https://kody.test',
	canManage: false,
	triggers: [
		{ kind: 'cron', name: 'daily', instanceId: 'job-a', enablements: [] },
		{
			kind: 'subscription',
			name: 'email.message.received',
			instanceId: 'package-a',
			enablements: [],
		},
		{
			kind: 'webhook',
			name: 'notify',
			instanceId: 'webhook-a',
			enablements: [],
		},
	],
} as unknown as Parameters<typeof mutatePackageCredentialMappings>[0]['scope']
beforeEach(() => {
	vi.clearAllMocks()
	state.resolve.mockResolvedValue([])
	state.hasApprovedOff.mockResolvedValue(false)
	state.reenableRefusal.mockResolvedValue(null)
	state.row.mockResolvedValue({
		packageId: 'package-a',
		enablerUserId: 'actor-a',
		triggerKind: 'cron',
		triggerName: 'daily',
		state: 'on',
	})
})

test('foreign actor, package or trigger ids are rejected before combined mapping writes', async () => {
	for (const row of [
		{ packageId: 'package-b' },
		{ enablerUserId: 'actor-b' },
		{ triggerName: 'different' },
	]) {
		state.row.mockResolvedValueOnce({
			packageId: 'package-a',
			enablerUserId: 'actor-a',
			triggerKind: 'cron',
			triggerName: 'daily',
			state: 'on',
			...row,
		})
		const result = await mutatePackageCredentialMappings({
			scope,
			body: {
				changes: [
					{
						target: { type: 'default', layer: 'mine' },
						needKey: 'github',
						credentials: [],
					},
				],
				enablements: [
					{
						trigger: { kind: 'cron', name: 'daily' },
						state: 'off',
						enablementId: 'foreign',
					},
				],
			},
		})
		expect(result.status).toBe(400)
		expect(state.write).not.toHaveBeenCalled()
		expect(state.disable).not.toHaveBeenCalled()
	}
})

test('the viewer can disable its scoped instance and explicitly add another without mapping writes', async () => {
	await mutatePackageCredentialMappings({
		scope,
		body: {
			enablements: [
				{
					trigger: { kind: 'cron', name: 'daily' },
					state: 'off',
					enablementId: 'mine',
				},
			],
		},
	})
	expect(state.disable).toHaveBeenCalledWith(
		expect.objectContaining({ request: scope.request, enablementId: 'mine' }),
	)
	state.plan.mockResolvedValue({
		enablement: null,
		new: true,
		enablementId: 'new-instance',
	})
	await mutatePackageCredentialMappings({
		scope,
		body: {
			enablements: [
				{
					trigger: { kind: 'cron', name: 'daily' },
					state: 'on',
					createInstance: true,
				},
			],
		},
	})
	expect(state.plan).toHaveBeenCalledWith(
		expect.objectContaining({
			savedPackage: scope.savedPackage,
			request: scope.request,
			createInstance: true,
		}),
	)
	expect(state.apply).toHaveBeenCalledOnce()
	// The new instance's job row is turned on too, not only the enablement.
	expect(state.arm).toHaveBeenCalledWith(
		expect.objectContaining({
			request: scope.request,
			enablementIds: ['new-instance'],
		}),
	)
	expect(state.write).not.toHaveBeenCalled()
})

test('a createInstance arm failure does not fail the committed enablement', async () => {
	state.plan.mockResolvedValue({
		enablement: null,
		new: true,
		enablementId: 'new-instance',
	})
	state.arm.mockRejectedValueOnce(new Error('alarm sync failed'))
	const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		const result = await mutatePackageCredentialMappings({
			scope,
			body: {
				enablements: [
					{
						trigger: { kind: 'cron', name: 'daily' },
						state: 'on',
						createInstance: true,
					},
				],
			},
		})
		// A thrown error would invite a retry that inserts a second instance.
		expect(result.status).toBe(200)
		expect(state.apply).toHaveBeenCalledOnce()
		expect(errorSpy).toHaveBeenCalledWith(
			'package-credentials: arming new cron instance failed',
			expect.objectContaining({ enablementId: 'new-instance' }),
		)
	} finally {
		errorSpy.mockRestore()
	}
})

test('invalid turn-on actions cannot commit a valid mapping change first', async () => {
	for (const action of [
		{ trigger: { kind: 'cron', name: 'undeclared' }, state: 'on' },
		{
			trigger: { kind: 'cron', name: 'undeclared' },
			state: 'on',
			createInstance: true,
		},
		{
			trigger: { kind: 'subscription', name: 'email.message.received' },
			state: 'on',
		},
		{
			trigger: { kind: 'subscription', name: 'email.message.received' },
			state: 'on',
			createInstance: true,
		},
		{ trigger: { kind: 'webhook', name: 'notify' }, state: 'on' },
		{
			trigger: { kind: 'webhook', name: 'notify' },
			state: 'on',
			createInstance: true,
		},
		{
			trigger: { kind: 'cron', name: 'daily' },
			state: 'on',
			createInstance: true,
			enablementId: 'existing',
		},
	]) {
		const result = await mutatePackageCredentialMappings({
			scope,
			body: {
				changes: [
					{
						target: { type: 'default', layer: 'mine' },
						needKey: 'github',
						credentials: [],
					},
				],
				enablements: [action],
			},
		})
		expect([400, 409]).toContain(result.status)
		expect(state.write).not.toHaveBeenCalled()
		expect(state.enable).not.toHaveBeenCalled()
		expect(state.plan).not.toHaveBeenCalled()
		expect(state.apply).not.toHaveBeenCalled()
	}
})

test('a stale webhook approval refuses a mixed batch before any write', async () => {
	state.hasApprovedOff.mockResolvedValue(true)
	state.resolve.mockResolvedValue([
		{
			target: { type: 'default', layer: 'mine' },
			needKey: 'github',
			credentialIds: [],
			beforeCredentialIds: ['key-a'],
			error: null,
		},
		{
			target: { type: 'default', layer: 'org' },
			needKey: 'unchanged',
			credentialIds: ['key-b'],
			beforeCredentialIds: ['key-b'],
			error: null,
		},
	])
	state.reenableRefusal.mockImplementation(
		async (input: { changingNeedKeys: Array<string> }) =>
			input.changingNeedKeys.length > 0
				? new TriggerEnablementError(
						'webhook_approval_required',
						'Webhook "notify" needs a new approval.',
					)
				: null,
	)
	const result = await mutatePackageCredentialMappings({
		scope,
		body: {
			changes: [
				{
					target: { type: 'default', layer: 'mine' },
					needKey: 'github',
					credentials: [],
				},
			],
			enablements: [
				{ trigger: { kind: 'cron', name: 'daily' }, state: 'on' },
				{ trigger: { kind: 'webhook', name: 'notify' }, state: 'on' },
			],
		},
	})
	expect(result.status).toBe(400)
	expect(result.data).toMatchObject({
		ok: false,
		error: 'Webhook "notify" needs a new approval.',
	})
	expect(state.reenableRefusal).toHaveBeenCalledWith(
		expect.objectContaining({
			name: 'notify',
			endpointId: 'webhook-a',
			changingNeedKeys: ['github'],
		}),
	)
	expect(state.write).not.toHaveBeenCalled()
	expect(state.enable).not.toHaveBeenCalled()
})

test('a stale webhook approval refuses an enablement-only batch before any turn-on', async () => {
	state.hasApprovedOff.mockResolvedValue(true)
	state.reenableRefusal.mockResolvedValue(
		new TriggerEnablementError(
			'webhook_approval_required',
			'Webhook "notify" needs a new approval.',
		),
	)
	const result = await mutatePackageCredentialMappings({
		scope,
		body: {
			enablements: [
				{ trigger: { kind: 'cron', name: 'daily' }, state: 'on' },
				{ trigger: { kind: 'webhook', name: 'notify' }, state: 'on' },
			],
		},
	})
	expect(result.status).toBe(400)
	expect(state.enable).not.toHaveBeenCalled()
})

test('a named webhook enablement is validated against its endpoint sibling, not the first same-name URL', async () => {
	const ownRow = { id: 'enablement-b', enablerUserId: 'actor-a', state: 'on' }
	const multiScope = {
		...scope,
		triggers: [
			{
				kind: 'webhook',
				name: 'notify',
				instanceId: 'endpoint-a',
				enablements: [
					{ id: 'enablement-a', enablerUserId: 'actor-other', state: 'on' },
				],
			},
			{
				kind: 'webhook',
				name: 'notify',
				instanceId: 'endpoint-b',
				enablements: [ownRow],
			},
		],
	} as unknown as typeof scope
	state.row.mockResolvedValue({
		packageId: 'package-a',
		enablerUserId: 'actor-a',
		triggerKind: 'webhook',
		triggerName: 'notify',
		state: 'on',
	})
	const result = await mutatePackageCredentialMappings({
		scope: multiScope,
		body: {
			enablements: [
				{
					trigger: { kind: 'webhook', name: 'notify' },
					state: 'on',
					enablementId: 'enablement-b',
				},
			],
		},
	})
	expect(result.status).toBe(200)
	expect(state.enable).not.toHaveBeenCalled()
	expect(state.write).not.toHaveBeenCalled()
})

test('limiting a carried-over email catch-all needs the viewer’s own migrated rule', async () => {
	const emailTrigger = { kind: 'subscription', name: 'email.message.received' }
	const narrowTo = { kind: 'address', value: 'ada@shop.example' }
	const emailRow = {
		packageId: 'package-a',
		enablerUserId: 'actor-a',
		triggerKind: 'subscription',
		triggerName: 'email.message.received',
		state: 'on',
	}
	state.row.mockResolvedValue({ ...emailRow, origin: 'enabled' })
	for (const action of [
		{ trigger: emailTrigger, state: 'on', narrowTo },
		{ trigger: emailTrigger, state: 'off', enablementId: 'rule-a', narrowTo },
		{ trigger: emailTrigger, state: 'on', enablementId: 'rule-a', narrowTo },
	]) {
		const result = await mutatePackageCredentialMappings({
			scope,
			body: { enablements: [action] },
		})
		expect([400, 409]).toContain(result.status)
	}
	expect(state.narrow).not.toHaveBeenCalled()
	expect(state.disable).not.toHaveBeenCalled()

	state.row.mockResolvedValue({ ...emailRow, origin: 'migrated' })
	const result = await mutatePackageCredentialMappings({
		scope,
		body: {
			enablements: [
				{
					trigger: emailTrigger,
					state: 'on',
					enablementId: 'rule-a',
					narrowTo,
				},
			],
		},
	})
	expect(result.status).toBe(200)
	expect(state.narrow).toHaveBeenCalledWith(
		expect.objectContaining({ enablementId: 'rule-a', sender: narrowTo }),
	)
	expect(state.enable).not.toHaveBeenCalled()
})
