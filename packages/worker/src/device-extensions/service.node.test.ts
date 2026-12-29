import type * as ExecutionService from '#worker/execution-contexts/service.ts'
import type * as PersonalOrg from '#worker/orgs/personal-org-id.ts'
import { DatabaseSync } from 'node:sqlite'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import type { CommandResult } from '@kody-internal/device-extensions/contract'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { defaultExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { applyDoMigrations } from '#worker/durable-object-migrations.ts'
import { sessionDoMigrations } from '#worker/execution-contexts/session-do-migrations.ts'
import { doSqlFromSqlite } from '#worker/test-support/do-sql-from-sqlite.ts'
import {
	applyExtensionOperation,
	type ExtensionOperation,
	type OperationScope,
} from './operations.ts'
import { callDeviceExtension, listDeviceExtensions } from './service.ts'

const mocks = vi.hoisted(() => ({
	load: vi.fn(),
	execute: vi.fn(),
	list: vi.fn(),
	operation: vi.fn(),
}))
vi.mock('#worker/execution-contexts/service.ts', async (importOriginal) => ({
	...(await importOriginal<typeof ExecutionService>()),
	loadVisibleContext: mocks.load,
	listContexts: mocks.list,
}))
vi.mock('#worker/orgs/personal-org-id.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PersonalOrg>()),
	loadPersonalOrgIdForPerson: async () => 'personal',
}))
vi.mock('#mcp/capabilities/meta/execute.ts', () => ({
	executeCapability: { handler: mocks.execute },
}))

function session() {
	const db = new DatabaseSync(':memory:')
	onTestFinished(() => db.close())
	const sql = doSqlFromSqlite(db)
	applyDoMigrations(sql, sessionDoMigrations)
	mocks.operation.mockImplementation(
		(scope: OperationScope, op: ExtensionOperation) =>
			applyExtensionOperation(sql, scope, op),
	)
	const callerContext = createMcpCallerContext({
		baseUrl: 'https://kody.test',
		source: { kind: 'mcp-oauth' },
		user: {
			userId: personIdFromStored('owner'),
			personalOrgId: ownerIdFromStored('personal'),
			email: 'person@example.invalid',
			displayName: 'test',
		},
	})
	const ctx: CapabilityContext = {
		env: {
			EXECUTION_CONTEXT_SESSION: {
				idFromName: (id: string) => id,
				get: () => ({ extensionOperation: mocks.operation }),
			},
		} as unknown as Env,
		callerContext,
	}
	return ctx
}

const row = {
	id: 'ec_mac',
	name: 'work',
	org_id: 'personal',
	operator_user_id: 'owner',
	revoked_at: null,
	capabilities_json: '{"os":"darwin"}',
	grant_json: '{"commands":{"enabled":true}}',
}
const access = { isOperator: true, canRunCommands: true, usable: true }
const status = { extension: 'imessage', context: 'work', action: 'status' }
const response = {
	ok: true,
	ranOn: { kind: 'context', id: row.id, fellBackToCloud: false },
	result: {
		exitCode: 0,
		stdout: JSON.stringify({
			ok: true,
			result: {
				readable: true,
				contacts: { readable: false, authorization: 'denied' },
				automation: 'not-determined',
				nextSteps: [],
			},
		}),
	},
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.load.mockResolvedValue({ row, access })
	mocks.execute.mockResolvedValue(response)
})

test('lists only active, owned machines on a compatible OS and preserves pagination', async () => {
	const machine = {
		name: 'work',
		id: row.id,
		ownerOrg: { id: row.org_id },
		isOperator: true,
		capabilities: { os: 'darwin' },
		grantSummary: { commands: true },
		status: 'online',
		acceptingRuns: true,
	}
	mocks.list.mockResolvedValue({
		contexts: [
			machine,
			{ ...machine, id: 'shared', isOperator: false },
			{ ...machine, id: 'team', ownerOrg: { id: 'team' } },
			{ ...machine, id: 'dead', revokedAt: 'then' },
			{ ...machine, id: 'linux', capabilities: { os: 'linux' } },
		],
		nextCursor: 'next',
	})
	const result = await listDeviceExtensions(session(), 'more')
	expect(result.machines.map((m) => m.id)).toEqual(['ec_mac'])
	expect(result.nextCursor).toBe('next')
	expect(result.extensions[0]?.actions).toHaveProperty('receipt')
	expect(mocks.execute).not.toHaveBeenCalled()
})

test('rejects other orgs, visitors, profiles, automations and machine runs before resolving a machine', async () => {
	for (const kind of [
		'team',
		'profile',
		'visitor',
		'trigger',
		'machine',
		'another',
	] as const) {
		const ctx = session()
		const request = ctx.callerContext.request!
		if (kind === 'team')
			request.org.id = request.credential.orgId = ownerIdFromStored('team')
		if (kind === 'profile') request.credential.profileId = 'p'
		if (kind === 'visitor') request.credential.kind = 'package-app'
		if (kind === 'trigger')
			request.attribution = {
				kind: 'automation',
				source: 'schedule',
				sourceId: 'job',
			}
		if (kind === 'machine') request.credential.kind = 'execution-context-run'
		if (kind === 'another')
			request.actor!.userId = personIdFromStored('another')
		await expect(callDeviceExtension(ctx, status)).rejects.toThrow(/personal/)
	}
	expect(mocks.load).not.toHaveBeenCalled()
	expect(mocks.execute).not.toHaveBeenCalled()
})

test('eligibility and token scopes are enforced on every direct call', async () => {
	const ctx = session()
	for (const denial of [
		{ access: { ...access, isOperator: false } },
		{ access: { ...access, usable: false } },
		{ access: { ...access, canRunCommands: false } },
		{ row: { ...row, org_id: 'team' } },
		{ row: { ...row, operator_user_id: 'other' } },
		{ row: { ...row, revoked_at: 'then' } },
		{ row: { ...row, capabilities_json: '{"os":"linux"}' } },
		{ row: { ...row, grant_json: null } },
	]) {
		mocks.load.mockResolvedValueOnce({ row, access, ...denial })
		await expect(callDeviceExtension(ctx, status)).rejects.toThrow(
			/machine|commands/,
		)
	}
	const permissions = [
		'execution_context:execute',
		'execution_context:command',
	] as const
	for (const missing of permissions) {
		const restricted = session()
		restricted.callerContext.request!.credential.scopes = [
			'org:execute',
			...permissions.filter((p) => p !== missing),
		]
		await expect(callDeviceExtension(restricted, status)).rejects.toMatchObject(
			{
				code: 'credential_scope',
				permission: missing,
				resource: { type: 'execution_context', id: row.id, orgId: row.org_id },
			},
		)
	}
	expect(mocks.execute).not.toHaveBeenCalled()
})

test('rejects inherited action names, filenames and arbitrary command input', async () => {
	const ctx = session()
	for (const args of [
		{ extension: '../x' },
		{ action: 'constructor' },
		{ action: '__proto__' },
		{ action: 'toString' },
		{ input: { file: 'other' } },
		{ input: { action: 'send' } },
	]) {
		await expect(
			callDeviceExtension(ctx, { ...status, ...args }),
		).rejects.toThrow(/Unknown/)
	}
	expect(mocks.execute).not.toHaveBeenCalled()
})

test('checks permissions with a fixed runner, resolved machine ID and no fallback or send code', async () => {
	const ctx = session()
	await expect(callDeviceExtension(ctx, status)).resolves.toMatchObject({
		checks: [
			{ value: 'Readable' },
			{ value: 'No access' },
			{ value: 'Unverified' },
		],
	})
	const [args] = mocks.execute.mock.calls[0]!
	expect(mocks.execute.mock.calls[0]?.[1].privateMachineRun).toEqual({
		name: 'imessage/status',
	})
	expect(args.context).toBe(row.id)
	expect(args).not.toHaveProperty('fallback')
	expect(args).not.toHaveProperty('chain')
	expect(args.code).not.toContain('osascript')
	expect(args.params).toMatchObject({
		file: '/usr/bin/osascript',
		args: ['-l', 'JavaScript', '-'],
	})
	expect(args.params.stdin).not.toContain('function sendOnce')
	expect(args.params.timeoutMs).toBeLessThan(defaultExecutorTimeoutMs)
	expect(args.params.stdin).toContain('nativeMain({"action":"status"})')
	for (const invalid of [
		{ ranOn: { kind: 'cloud' } },
		{ ranOn: { ...response.ranOn, id: 'other' } },
		{ ok: false },
		{ truncated: true },
		{ inProgress: true },
		{ result: null },
	]) {
		mocks.execute.mockResolvedValueOnce({ ...response, ...invalid })
		await expect(callDeviceExtension(ctx, status)).rejects.toThrow(
			/complete result/,
		)
	}
})

test('the Mac runner drops partial output before returning a command failure', async () => {
	await callDeviceExtension(session(), status)
	// Run the actual module offered to the machine with a synthetic command.
	const { code } = transformSync(mocks.execute.mock.calls[0]![0].code, {
		format: 'cjs',
	})
	const run = vi.fn()
	const main = runInNewContext(code + '\nmodule.exports.default', {
		module: {},
		require(id: string) {
			expect(id).toBe('kody:runtime')
			return { kody: { command: { run } } }
		},
	}) as (command: unknown) => Promise<CommandResult>
	run.mockResolvedValueOnce(response.result)
	expect(await main({})).toMatchObject(response.result)
	for (const failure of [
		{ exitCode: null, timedOut: true },
		{ exitCode: 0, stdoutTruncated: true },
		{ exitCode: 1 },
	]) {
		run.mockResolvedValueOnce({
			...failure,
			stdout: 'private fragment',
			stderr: 'private error',
		})
		const result = await main({})
		expect(result).toMatchObject({ ...failure, stdout: '' })
		expect(result).not.toHaveProperty('stderr')
	}
})

test('a shorter machine deadline leaves room for the command result', async () => {
	const grant = { commands: { enabled: true }, limits: { timeoutMs: 30_000 } }
	mocks.load.mockResolvedValueOnce({
		row: { ...row, grant_json: JSON.stringify(grant) },
		access,
	})
	await callDeviceExtension(session(), status)
	expect(mocks.execute.mock.calls[0]![0].params.timeoutMs).toBe(27_000)
})

test('a prepared draft is valid only for its original account and Mac and can win one dispatch', async () => {
	const ctx = session()
	const input = {
		target: { recipient: 'example@example.invalid' },
		text: 'Synthetic text only',
	}
	const draft = await callDeviceExtension(ctx, {
		...status,
		action: 'draft',
		input,
	})
	const send = {
		...status,
		action: 'send',
		input: { draft, confirmSend: true },
	}
	await expect(
		callDeviceExtension(ctx, { ...send, input: { draft } }),
	).resolves.toMatchObject({ dryRun: true })
	mocks.load.mockResolvedValueOnce({ row: { ...row, id: 'ec_other' }, access })
	await expect(callDeviceExtension(ctx, send)).rejects.toThrow(/changed/)
	expect(mocks.execute).not.toHaveBeenCalled()
	mocks.execute.mockRejectedValueOnce(new Error('host lost'))
	const attempts = await Promise.all([
		callDeviceExtension(ctx, send),
		callDeviceExtension(ctx, send),
	])
	expect(attempts).toContainEqual(
		expect.objectContaining({
			status: 'uncertain',
			saved: true,
			duplicate: false,
		}),
	)
	expect(attempts).toContainEqual(
		expect.objectContaining({ duplicate: true, retrySafe: false }),
	)
	expect(mocks.execute).toHaveBeenCalledTimes(1)
	expect(mocks.execute.mock.calls[0]![0].params.timeoutMs).toBeLessThan(
		defaultExecutorTimeoutMs,
	)
	expect(JSON.stringify(mocks.operation.mock.calls)).not.toContain(input.text)
	expect(JSON.stringify(mocks.operation.mock.calls)).not.toContain(
		input.target.recipient,
	)
})
