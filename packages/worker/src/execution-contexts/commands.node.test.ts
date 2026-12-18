import { DatabaseSync } from 'node:sqlite'
import { refreshOpenShellNotice } from './box-notices.ts'
import { ecpDefaultGrant } from '@kody-internal/shared/execution-context-protocol/index.ts'
import { expect, test, vi } from 'vitest'
import type { EffectivePermissions } from '#worker/authorization/authorize.ts'
import type { ApiInvocationContext } from '#worker/open-api/context.ts'
import { durableObjectCodeUpdatedResetMessage } from '#worker/sentry-options.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	grantMachineAccess,
	listMachineAccess,
	setMachineAccessPackages,
	suggestShellNarrowing,
	revokeMachineAccess,
} from './machine-access.ts'
import {
	authorizeContextCommand,
	authorizeContextFolder,
	authorizeContextLan,
} from './commands.ts'
import { ensureShellCapability } from './machine-capabilities.ts'
import type { ExecutionContextRunPackages } from './run-packages.ts'
import {
	type ExecutionContextCaller,
	setSharing,
	daemonConfig,
	updateContext,
} from './service.ts'
import { getExecutionContext, loadContextAccess, parseGrant } from './store.ts'

const profileAccess = vi.hoisted(() => ({
	current: null as EffectivePermissions | null,
}))

vi.mock('#worker/authorization/authorize.ts', async (original) => {
	const actual =
		await original<typeof import('#worker/authorization/authorize.ts')>()
	return {
		...actual,
		computeEffectivePermissions: async (
			input: Parameters<typeof actual.computeEffectivePermissions>[0],
		) => profileAccess.current ?? actual.computeEffectivePermissions(input),
	}
})

const published = vi.hoisted(() => ({
	machine: new Map<string, Record<string, unknown>>(),
}))

vi.mock('#worker/repo/published-source.ts', () => ({
	loadPublishedEntityManifest: async (input: {
		sourceId: string
		source: { published_commit: string }
	}) => {
		const machine = published.machine.get(
			`${input.sourceId}@${input.source.published_commit}`,
		)
		if (!machine) throw new Error('not published')
		return { manifest: { kody: { machine } } }
	},
}))

const declaresAll = {
	kdocker: { kind: 'command' },
	nas: { kind: 'lan' },
	'kody-runner': { kind: 'fs' },
}

const orgId = 'org_acme'
const operator = 'user_operator'
const now = '2026-10-30T00:00:00.000Z'

function setup(input: { commands?: boolean } = {}) {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite
		.prepare(
			`INSERT INTO execution_contexts (id, org_id, operator_user_id, all_members, name,
				public_key_jwk, thumbprint, created_at, grant_json, grant_version)
			 VALUES ('ec_mac', ?, ?, 0, 'mac', '{}', 'thumb', ?, ?, 1)`,
		)
		.run(
			orgId,
			operator,
			now,
			JSON.stringify({
				...ecpDefaultGrant,
				...(input.commands
					? { commands: { enabled: true, enabledAt: now } }
					: {}),
			}),
		)
	sqlite.exec(`
		INSERT INTO orgs (id, slug, access_epoch, created_at, updated_at)
			VALUES ('${orgId}', 'acme', 0, '${now}', '${now}'),
			       ('org_someone_else', 'other-org', 0, '${now}', '${now}');
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES ('${orgId}', '${operator}', 'owner', '${now}'),
			       ('${orgId}', 'user_friend', 'member', '${now}'),
			       ('${orgId}', 'user_teammate', 'member', '${now}');
	`)
	const db = createD1FromSqlite(sqlite)
	const audits: Array<Record<string, unknown>> = []
	const grantUpdates: Array<unknown> = []
	const session = {
		updateGrant: async (update: unknown) => {
			grantUpdates.push(update)
		},
		recordAudit: async (entry: Record<string, unknown>) => {
			audits.push(entry)
		},
		getStatus: async () => ({ online: false, acceptingRuns: false }),
		endLeases: async () => {},
	}
	const env = {
		APP_DB: db,
		AUDIT_DB: db,
		EXECUTION_CONTEXT_SESSION: {
			idFromName: (n: string) => n,
			get: () => session,
		},
	} as unknown as Env
	const callerFor = (userId: string) => {
		const request = {
			actor: { userId, username: userId },
			org: { id: orgId, slug: 'acme' },
			membership: { role: 'member' },
			credential: { kind: 'session', id: null },
		}
		return {
			env,
			callerContext: { baseUrl: 'https://kody.test', request },
			request,
			userId,
			orgId,
		} as unknown as ExecutionContextCaller
	}
	const runCtx = (
		userId: string,
		kind = 'execution-context-run',
		scopes: Array<string> | null = null,
		profileId: string | null = null,
		packages?: { entries: Array<string>; all: Array<string> },
	) =>
		({
			env,
			principal: {
				kind,
				ecid: 'ec_mac',
				runId: 'run_1',
				scopes,
				...(packages ? { packages } : {}),
			},
			callerContext: {
				user: { userId, username: userId },
				orgBinding: { org: { id: orgId } },
				...(profileId
					? {
							request: {
								actor: { userId, username: userId },
								org: { id: orgId, slug: 'acme' },
								credential: { kind: 'api-token', id: 'tok_1', profileId },
							},
						}
					: {}),
			},
		}) as unknown as ApiInvocationContext
	const args = {
		commandId: 'cmd_abcdef123',
		command: 'npm run build',
		cwd: '/Users/kent/code/kody',
		envKeys: ['NODE_ENV'],
		background: true,
	}
	return {
		sqlite,
		db,
		env,
		audits,
		grantUpdates,
		callerFor,
		runCtx,
		args,
		session,
	}
}

test('a transient session audit failure does not retry the write', async () => {
	const s = setup({ commands: true })
	const recordAudit = vi
		.spyOn(s.session, 'recordAudit')
		.mockRejectedValueOnce(new Error(durableObjectCodeUpdatedResetMessage))

	await expect(
		authorizeContextCommand(s.runCtx(operator), s.args),
	).rejects.toMatchObject({
		name: 'ApiError',
		status: 503,
		code: 'internal_error',
	})
	expect(recordAudit).toHaveBeenCalledTimes(1)
})

test('host commands are off on every new context', async () => {
	const s = setup()
	const row = await getExecutionContext(s.db, 'ec_mac')
	expect(parseGrant(row!).commands?.enabled ?? false).toBe(false)
})

test('a run off a context (cloud or --local) gets a clear context-required error', async () => {
	const s = setup({ commands: true })
	await expect(
		authorizeContextCommand(s.runCtx(operator, 'user'), s.args),
	).rejects.toMatchObject({
		code: 'execution_context_command_requires_context',
	})
})

test('denials name what is missing: machine opt-in off vs the grant', async () => {
	const off = setup()
	await expect(
		authorizeContextCommand(off.runCtx(operator), off.args),
	).rejects.toMatchObject({
		code: 'execution_context_commands_off',
		message: expect.stringMatching(
			/has not opted in.*kody context commands on/s,
		),
	})
	const on = setup({ commands: true })
	await expect(
		authorizeContextCommand(on.runCtx('user_friend'), on.args),
	).rejects.toMatchObject({
		code: 'execution_context_command_not_granted',
		message: expect.stringMatching(/execution_context:command/),
	})
	expect(on.audits).toEqual([])
})

test('the operator may run commands on their own context and each start is audited without env values', async () => {
	const s = setup({ commands: true })
	await expect(
		authorizeContextCommand(s.runCtx(operator), s.args),
	).resolves.toEqual({ ok: true, commandId: 'cmd_abcdef123' })
	expect(s.audits).toEqual([
		expect.objectContaining({
			event: 'command_started',
			actor: { userId: operator, handle: operator },
			orgId,
			detail: {
				commandId: 'cmd_abcdef123',
				runId: 'run_1',
				command: 'npm run build',
				cwd: '/Users/kent/code/kody',
				envKeys: ['NODE_ENV'],
				background: true,
			},
		}),
	])
})

test('command_started records how the machine sandboxed the command, and ignores anything else', async () => {
	const s = setup({ commands: true })
	await authorizeContextCommand(s.runCtx(operator), {
		...s.args,
		sandbox: 'seatbelt',
	})
	await authorizeContextCommand(s.runCtx(operator), {
		...s.args,
		sandbox: 'off',
	})
	await authorizeContextCommand(s.runCtx(operator), {
		...s.args,
		sandbox: 'docker',
	})
	expect(
		s.audits.map(
			(audit) => (audit.detail as { sandbox?: string }).sandbox ?? null,
		),
	).toEqual(['seatbelt', 'off', null])
})

test('command_started names the saved packages Kody served to the run, and nothing for ad hoc code', async () => {
	const s = setup({ commands: true })
	const entries = Array.from({ length: 10 }, (_, i) => `pkg_entry_${i}`)
	for (const id of [...entries, 'pkg_dep_a', 'pkg_dep_b'])
		savePackage(s, id, orgId)
	await authorizeContextCommand(
		s.runCtx(operator, 'execution-context-run', null, null, {
			entries,
			all: [...entries, 'pkg_dep_a', 'pkg_dep_b'],
		}),
		s.args,
	)
	const detail = s.audits[0]?.detail as {
		entryPackageIds: Array<string>
		packageCount: number
		commandId: string
	}
	expect(detail.commandId).toBe('cmd_abcdef123')
	expect(detail.packageCount).toBe(12)
	expect(detail.entryPackageIds).toEqual([
		'pkg_entry_0',
		'pkg_entry_1',
		'pkg_entry_2',
		'pkg_entry_3',
		'pkg_entry_4',
		'pkg_entry_5',
		'pkg_entry_6',
		'pkg_entry_7',
	])
	expect(detail.entryPackageIds).not.toContain('pkg_entry_8')

	const adHoc = setup({ commands: true })
	await authorizeContextCommand(adHoc.runCtx(operator), adHoc.args)
	expect(adHoc.audits[0]?.detail).not.toHaveProperty('entryPackageIds')
	expect(adHoc.audits[0]?.detail).not.toHaveProperty('packageCount')
})

test('host commands are operator-only: shares refuse commands and an older command grant confers nothing', async () => {
	const s = setup({ commands: true })
	const owner = s.callerFor(operator)
	await setSharing(owner, 'ec_mac', {
		add: [{ subject: { type: 'user', id: 'user_friend' }, preset: 'manage' }],
		allMembers: true,
	})
	for (const userId of ['user_friend', 'user_teammate']) {
		await expect(
			authorizeContextCommand(s.runCtx(userId), s.args),
		).rejects.toMatchObject({ code: 'execution_context_command_not_granted' })
	}
	await expect(
		setSharing(owner, 'ec_mac', {
			add: [
				{
					subject: { type: 'user', id: 'user_teammate' },
					preset: 'use',
					commands: true,
				},
			],
		}),
	).rejects.toMatchObject({ code: 'commands_operator_only' })
	// A command share written before the rule stays in place and confers nothing.
	s.sqlite
		.prepare(
			`INSERT INTO grant_permissions (grant_id, permission)
			 SELECT id, 'execution_context:command' FROM grants WHERE resource_id = 'ec_mac'`,
		)
		.run()
	await expect(
		authorizeContextCommand(s.runCtx('user_friend'), s.args),
	).rejects.toMatchObject({ code: 'execution_context_command_not_granted' })
	await expect(
		authorizeContextCommand(s.runCtx(operator), s.args),
	).resolves.toMatchObject({ ok: true })
})

test('a context fails closed for everyone else once its operator leaves the org', async () => {
	const s = setup()
	await setSharing(s.callerFor(operator), 'ec_mac', {
		add: [{ subject: { type: 'user', id: 'user_friend' }, preset: 'use' }],
	})
	s.sqlite
		.prepare(
			`INSERT INTO execution_context_opt_ins (context_id, user_id, org_id, created_at)
			 VALUES ('ec_mac', 'user_friend', ?, ?)`,
		)
		.run(orgId, now)
	const access = async () =>
		await loadContextAccess(
			s.db,
			(await getExecutionContext(s.db, 'ec_mac'))!,
			{
				userId: 'user_friend',
				orgId,
			},
		)
	expect(await access()).toMatchObject({ usable: true, unusableReason: null })
	s.sqlite
		.prepare(
			`UPDATE org_memberships SET deleted_at = ? WHERE user_id = ? AND org_id = ?`,
		)
		.run(now, operator, orgId)
	expect(await access()).toMatchObject({
		usable: false,
		unusableReason: 'operator_left',
	})
})

test('the website/API can turn commands off but never on', async () => {
	const s = setup()
	const owner = s.callerFor(operator)
	await expect(
		updateContext(owner, 'ec_mac', { grant: { commands: { enabled: true } } }),
	).rejects.toMatchObject({ code: 'commands_opt_in_local' })
	const on = setup({ commands: true })
	const openShell = () =>
		on.sqlite
			.prepare(
				`SELECT 1 FROM execution_context_notices WHERE context_id = 'ec_mac' AND kind = 'open_shell'`,
			)
			.all()
	await refreshOpenShellNotice(
		on.db,
		(await getExecutionContext(on.db, 'ec_mac'))!,
	)
	expect(openShell()).toHaveLength(1)
	await updateContext(on.callerFor(operator), 'ec_mac', {
		grant: { commands: { enabled: false } },
	})
	const row = await getExecutionContext(on.db, 'ec_mac')
	expect(parseGrant(row!).commands).toEqual({
		enabled: false,
		enabledAt: null,
	})
	expect(on.grantUpdates.length).toBe(1)
	// Turning the shell off here clears the operator's open shell notice.
	expect(openShell()).toEqual([])
	expect(on.audits).toContainEqual(
		expect.objectContaining({ event: 'commands_disabled' }),
	)
})

test('changing how many runs a context takes at once needs Manage, not Contribute', async () => {
	const s = setup()
	const owner = s.callerFor(operator)
	await setSharing(owner, 'ec_mac', {
		add: [
			{ subject: { type: 'user', id: 'user_friend' }, preset: 'contribute' },
		],
	})
	await expect(
		updateContext(s.callerFor('user_friend'), 'ec_mac', {
			grant: { limits: { maxConcurrent: 8 } } as never,
		}),
	).rejects.toMatchObject({ code: 'not_granted' })
	await daemonConfig(owner, 'ec_mac', { maxConcurrent: 4 })
	const row = await getExecutionContext(s.db, 'ec_mac')
	expect(parseGrant(row!).limits.maxConcurrent).toBe(4)
	expect(parseGrant(row!).limits.timeoutMsExplicit).toBeUndefined()
})

test('fitAuditDetail keeps command_started detail under the audit cut as valid JSON', async () => {
	const { fitAuditDetail } = await import('./commands.ts')
	const fitted = fitAuditDetail({
		commandId: 'cmd_abcdef',
		runId: 'run_1',
		command: '"\\'.repeat(500),
		cwd: '/x'.repeat(256),
		envKeys: Array.from({ length: 64 }, (_, i) => `KEY_${i}_`.padEnd(128, 'K')),
		background: false,
	})
	const json = JSON.stringify(fitted)
	expect(json.length).toBeLessThanOrEqual(2000)
	expect(() => JSON.parse(json.slice(0, 2048))).not.toThrow()
	expect(fitted.truncated).toBe(true)
})

test('a scoped credential without execution_context:command cannot run commands, even for the operator', async () => {
	const s = setup({ commands: true })
	await expect(
		authorizeContextCommand(
			s.runCtx(operator, 'execution-context-run', [
				'org:execute',
				'execution_context:execute',
			]),
			s.args,
		),
	).rejects.toMatchObject({
		code: 'execution_context_command_not_granted',
		message: expect.stringMatching(/token scopes/),
	})
	await expect(
		authorizeContextCommand(
			s.runCtx(operator, 'execution-context-run', [
				'execution_context:execute',
				'execution_context:command',
			]),
			s.args,
		),
	).resolves.toMatchObject({ ok: true })
	expect(s.audits).toHaveLength(1)
})

test('a command cut to the audit cap is marked truncated', async () => {
	const s = setup({ commands: true })
	await authorizeContextCommand(s.runCtx(operator), {
		...s.args,
		command: 'x'.repeat(1500),
	})
	expect(s.audits[0]?.detail).toMatchObject({ truncated: true })
	expect((s.audits[0]?.detail as { command: string }).command).toHaveLength(
		1000,
	)
})

test('lifecycle calls (status, output, kill, list) are authorized without an audit row', async () => {
	const s = setup({ commands: true })
	await expect(
		authorizeContextCommand(s.runCtx(operator), { lifecycle: 'output' }),
	).resolves.toEqual({ ok: true })
	expect(s.audits).toEqual([])
	await expect(
		authorizeContextCommand(s.runCtx('user_friend'), { lifecycle: 'kill' }),
	).rejects.toMatchObject({ code: 'execution_context_command_not_granted' })
	await expect(
		authorizeContextCommand(s.runCtx(operator), { lifecycle: 'spawn' }),
	).rejects.toMatchObject({ code: 'invalid_request' })
	const off = setup()
	await expect(
		authorizeContextCommand(off.runCtx(operator), { lifecycle: 'list' }),
	).rejects.toMatchObject({ code: 'execution_context_commands_off' })
})

test('fitAuditStrings trims command_finished detail to valid JSON under the cut', async () => {
	const { fitAuditStrings } = await import('./audit-detail.ts')
	const fitted = fitAuditStrings(
		{ command: '\u0001'.repeat(500), cwd: '"'.repeat(1024), exitCode: 0 },
		['cwd', 'command'],
	)
	const json = JSON.stringify(fitted)
	expect(json.length).toBeLessThanOrEqual(2000)
	expect(() => JSON.parse(json.slice(0, 2048))).not.toThrow()
	expect(fitted.truncated).toBe(true)
})

test('a run acting as a profile needs execution_context:command granted to every profile layer, even for the operator', async () => {
	const s = setup({ commands: true })
	const layerWith = (permissions: Array<string>): EffectivePermissions =>
		({
			orgId,
			permissions: new Set(['execution_context:command']),
			isOwner: true,
			resourcePermissions: new Map(),
			credentialScopes: null,
			profileChain: {
				inactive: null,
				layers: [
					{
						id: 'prf_bot',
						name: 'bot',
						self: true,
						orgPermissions: new Set(),
						resourcePermissions: new Map([
							['execution_context:ec_mac', new Set(permissions)],
						]),
					},
				],
			},
		}) as unknown as EffectivePermissions
	profileAccess.current = layerWith(['execution_context:execute'])
	await expect(
		authorizeContextCommand(
			s.runCtx(operator, 'execution-context-run', null, 'prf_bot'),
			s.args,
		),
	).rejects.toMatchObject({
		code: 'execution_context_command_not_granted',
		message: expect.stringMatching(/profile/),
	})
	profileAccess.current = layerWith([
		'execution_context:execute',
		'execution_context:command',
	])
	await expect(
		authorizeContextCommand(
			s.runCtx(operator, 'execution-context-run', null, 'prf_bot'),
			s.args,
		),
	).resolves.toMatchObject({ ok: true })
	profileAccess.current = null
})

function defineCommand(
	s: ReturnType<typeof setup>,
	input: { allowedPackages?: Array<string>; removed?: boolean } = {},
) {
	s.sqlite
		.prepare(
			`INSERT INTO machine_capabilities (id, context_id, org_id, operator_user_id, kind, name,
				allowed_packages_json, created_at, updated_at, removed_at)
			 VALUES ('mcap_kdocker', 'ec_mac', ?, ?, 'command', 'kdocker', ?, ?, ?, ?)`,
		)
		.run(
			orgId,
			operator,
			JSON.stringify(input.allowedPackages ?? []),
			now,
			now,
			input.removed ? now : null,
		)
}

/** `machine` is the package's published `kody.machine`; null is unpublished. */
function savePackage(
	s: ReturnType<typeof setup>,
	id: string,
	owner: string,
	machine: Record<string, unknown> | null = declaresAll,
) {
	s.sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES (?, ?, ?, ?, '', ?)`,
		)
		.run(id, owner, `@acme/${id}`, id, `source-${id}`)
	if (machine === null) return
	publishSource(s, `source-${id}`, owner, { serving: 'c1', published: 'c1' })
	published.machine.set(`source-${id}@c1`, machine)
}

function publishSource(
	s: ReturnType<typeof setup>,
	sourceId: string,
	owner: string,
	commits: { serving: string; published: string },
) {
	s.sqlite
		.prepare(
			`INSERT OR REPLACE INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id,
				published_commit, serving_commit, manifest_path, source_root, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, ?, ?, ?, 'package.json', '/', ?, ?)`,
		)
		.run(
			sourceId,
			owner,
			sourceId,
			sourceId,
			commits.published,
			commits.serving,
			now,
			now,
		)
}

/** A run in the context's org, so package lookups use that org. */
function orgRun(
	s: ReturnType<typeof setup>,
	userId: string,
	input: {
		scopes?: Array<string> | null
		packages?: ExecutionContextRunPackages
	} = {},
) {
	const ctx = s.runCtx(
		userId,
		'execution-context-run',
		input.scopes ?? null,
		null,
		input.packages,
	)
	return {
		...ctx,
		callerContext: {
			...ctx.callerContext,
			request: {
				actor: { userId, username: userId },
				org: { id: orgId, slug: 'acme' },
				credential: { kind: 'session', id: null },
			},
		},
	} as unknown as ApiInvocationContext
}

const namedArgs = {
	commandId: 'cmd_abcdef123',
	capability: 'kdocker',
	args: ['restart', 'plex'],
	command: 'kdocker restart plex',
	cwd: '',
	envKeys: [],
	background: false,
}

test('the operator runs a named command with the shell off, and the audit row names it', async () => {
	const s = setup()
	defineCommand(s)
	await expect(
		authorizeContextCommand(orgRun(s, operator), namedArgs),
	).resolves.toEqual({ ok: true, commandId: 'cmd_abcdef123' })
	expect(s.audits[0]).toMatchObject({
		event: 'command_started',
		detail: {
			command: 'kdocker restart plex',
			capability: 'kdocker',
			capabilityId: 'mcap_kdocker',
			cwd: null,
		},
	})
	await expect(
		authorizeContextCommand(orgRun(s, operator), {
			lifecycle: 'status',
			capability: 'kdocker',
		}),
	).resolves.toEqual({ ok: true })
	// The shell stays off.
	await expect(
		authorizeContextCommand(orgRun(s, operator), s.args),
	).rejects.toMatchObject({ code: 'execution_context_commands_off' })
})

test('a named command the machine does not define, or removed, is refused by name', async () => {
	const missing = setup({ commands: true })
	await expect(
		authorizeContextCommand(orgRun(missing, operator), namedArgs),
	).rejects.toMatchObject({
		code: 'machine_capability_off',
		message: expect.stringContaining('kody context capability add command'),
	})
	const removed = setup({ commands: true })
	defineCommand(removed, { removed: true })
	await expect(
		authorizeContextCommand(orgRun(removed, operator), namedArgs),
	).rejects.toMatchObject({ code: 'machine_capability_off' })
	expect(removed.audits).toHaveLength(0)
})

test('the operator shares a named command or destination with a person, a team or everyone, and takes it back', async () => {
	const s = setup()
	defineCommand(s)
	defineLan(s)
	defineFolder(s)
	const owner = s.callerFor(operator)
	await setSharing(owner, 'ec_mac', { allMembers: true })
	s.sqlite.exec(`
		INSERT INTO execution_context_opt_ins (context_id, user_id, org_id, created_at)
			VALUES ('ec_mac', 'user_friend', '${orgId}', '${now}'),
			       ('ec_mac', 'user_teammate', '${orgId}', '${now}');
		INSERT INTO users (username, email, password_hash, stable_user_id)
			VALUES ('friend', 'friend@example.com', '', 'user_friend');
		INSERT INTO teams (id, org_id, slug, name, created_at, updated_at)
			VALUES ('team_ops', '${orgId}', 'ops', 'Ops', '${now}', '${now}');
		INSERT INTO team_members (team_id, user_id, created_at)
			VALUES ('team_ops', 'user_teammate', '${now}');
	`)
	const lanArgs = { capability: 'nas', host: '192.168.1.10', port: 5000 }
	const friend = () =>
		authorizeContextCommand(orgRun(s, 'user_friend'), namedArgs)
	const teammate = () =>
		authorizeContextCommand(orgRun(s, 'user_teammate'), namedArgs)
	await expect(friend()).rejects.toMatchObject({
		code: 'machine_capability_not_granted',
	})

	// Only the operator grants, and never to themselves or for a host folder.
	await expect(
		grantMachineAccess(s.callerFor('user_friend'), 'ec_mac', {
			kind: 'command',
			name: 'kdocker',
			subject: { type: 'user', id: 'user_friend' },
		}),
	).rejects.toMatchObject({ code: 'not_granted' })
	await expect(
		grantMachineAccess(owner, 'ec_mac', {
			kind: 'command',
			name: 'kdocker',
			subject: { type: 'user', id: operator },
		}),
	).rejects.toMatchObject({ code: 'invalid_request' })
	await expect(
		grantMachineAccess(owner, 'ec_mac', {
			kind: 'command',
			name: 'missing',
			subject: { type: 'user', id: 'user_friend' },
		}),
	).rejects.toMatchObject({ code: 'machine_capability_off' })

	const granted = await grantMachineAccess(owner, 'ec_mac', {
		kind: 'command',
		name: 'kdocker',
		subject: { type: 'user', id: 'user_friend' },
	})
	await expect(friend()).resolves.toMatchObject({ ok: true })
	// One command is shared, nothing else on the machine.
	await expect(teammate()).rejects.toMatchObject({
		code: 'machine_capability_not_granted',
	})
	await expect(
		authorizeContextLan(orgRun(s, 'user_friend'), lanArgs),
	).rejects.toMatchObject({ code: 'machine_capability_not_granted' })
	await expect(
		authorizeContextFolder(orgRun(s, 'user_friend'), {
			capability: 'kody-runner',
		}),
	).rejects.toMatchObject({ code: 'machine_capability_not_granted' })
	await expect(
		authorizeContextCommand(orgRun(s, 'user_friend'), s.args),
	).rejects.toMatchObject({ code: 'execution_context_commands_off' })

	await grantMachineAccess(owner, 'ec_mac', {
		kind: 'command',
		name: 'kdocker',
		subject: { type: 'team', id: 'team_ops' },
	})
	await expect(teammate()).resolves.toMatchObject({ ok: true })
	await grantMachineAccess(owner, 'ec_mac', {
		kind: 'lan',
		name: 'nas',
		subject: { type: 'org', id: orgId },
	})
	await expect(
		authorizeContextLan(orgRun(s, 'user_friend'), lanArgs),
	).resolves.toMatchObject({ ok: true })

	const listed = await listMachineAccess(owner, 'ec_mac')
	expect(
		listed.capabilities.map((entry) => [
			entry.kind,
			entry.name,
			entry.shareable,
			entry.grants.map((grant) => grant.subject),
		]),
	).toEqual([
		[
			'command',
			'kdocker',
			true,
			[
				{ kind: 'user', handle: 'friend' },
				{ kind: 'team', slug: 'ops' },
			],
		],
		['fs', 'kody-runner', false, []],
		['lan', 'nas', true, [{ kind: 'everyone' }]],
	])

	// Taking the grant back, or the context share, stops the next use.
	const friendGrant = granted.capabilities
		.find((entry) => entry.name === 'kdocker')!
		.grants.find((grant) => grant.subject.kind === 'user')!
	await revokeMachineAccess(owner, 'ec_mac', friendGrant.grantId)
	await expect(friend()).rejects.toMatchObject({
		code: 'machine_capability_not_granted',
	})
	await setSharing(owner, 'ec_mac', { allMembers: false })
	await expect(teammate()).rejects.toMatchObject({
		code: 'machine_capability_not_granted',
	})
	expect(s.audits.map((entry) => entry.event)).toEqual(
		expect.arrayContaining([
			'machine_access_granted',
			'machine_access_revoked',
		]),
	)
})

test('a named command is refused for other people and for a token without the scope', async () => {
	const s = setup()
	defineCommand(s)
	await setSharing(s.callerFor(operator), 'ec_mac', { allMembers: true })
	await expect(
		authorizeContextCommand(orgRun(s, 'user_friend'), namedArgs),
	).rejects.toMatchObject({ code: 'machine_capability_not_granted' })
	await expect(
		authorizeContextCommand(
			orgRun(s, operator, { scopes: ['execution_context:command'] }),
			namedArgs,
		),
	).rejects.toMatchObject({ code: 'machine_capability_not_granted' })
	await expect(
		authorizeContextCommand(
			orgRun(s, operator, { scopes: ['machine_capability:use'] }),
			namedArgs,
		),
	).resolves.toMatchObject({ ok: true })
})

test('a named command checks the packages Kody served to the run', async () => {
	const s = setup()
	defineCommand(s)
	savePackage(s, 'pkg_own', orgId)
	savePackage(s, 'pkg_other', 'org_someone_else')
	const run = (entries: Array<string>, truncated?: true) =>
		authorizeContextCommand(
			orgRun(s, operator, {
				packages: {
					entries,
					all: entries,
					...(truncated ? { truncated } : {}),
				},
			}),
			namedArgs,
		)
	await expect(run(['pkg_own'])).resolves.toMatchObject({ ok: true })
	await expect(run(['pkg_own', 'pkg_other'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
		message: expect.stringContaining('pkg_other'),
		details: { capability: 'kdocker', packageIds: ['pkg_other'] },
	})
	await expect(run(['pkg_own'], true)).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
	})

	const listed = setup()
	defineCommand(listed, { allowedPackages: ['pkg_listed'] })
	savePackage(listed, 'pkg_own', orgId)
	savePackage(listed, 'pkg_listed', orgId)
	const listedRun = (entries: Array<string>) =>
		authorizeContextCommand(
			orgRun(listed, operator, { packages: { entries, all: entries } }),
			namedArgs,
		)
	await expect(listedRun(['pkg_listed'])).resolves.toMatchObject({ ok: true })
	await expect(listedRun(['pkg_own'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
	})
	// Ad hoc code is refused once the command is limited to listed packages.
	await expect(
		authorizeContextCommand(orgRun(listed, operator), namedArgs),
	).rejects.toMatchObject({ code: 'machine_capability_package_not_allowed' })
})

test('the operator limits a named command to listed packages and lifts the limit again', async () => {
	const s = setup()
	defineCommand(s)
	savePackage(s, 'pkg_own', orgId)
	savePackage(s, 'pkg_other', 'org_someone_else')
	const owner = s.callerFor(operator)
	const run = (entries: Array<string>) =>
		authorizeContextCommand(
			orgRun(s, operator, { packages: { entries, all: entries } }),
			namedArgs,
		)
	const target = { kind: 'command', name: 'kdocker' } as const
	await expect(run(['pkg_other'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
		message: expect.stringContaining(
			'executionContextMachineAccessPackagesSet',
		),
	})

	const set = await setMachineAccessPackages(owner, 'ec_mac', {
		...target,
		packageIds: ['pkg_other', ' pkg_other '],
	})
	expect(set.capabilities[0]).toMatchObject({
		name: 'kdocker',
		// Another org's package stays an id: listing it is not access to it.
		allowedPackages: [{ id: 'pkg_other', name: 'pkg_other' }],
	})
	await expect(run(['pkg_other'])).resolves.toMatchObject({ ok: true })
	// A listed entry is a limit: the operator's own package and ad hoc code stop.
	await expect(run(['pkg_own'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
	})
	await expect(
		authorizeContextCommand(orgRun(s, operator), namedArgs),
	).rejects.toMatchObject({ code: 'machine_capability_package_not_allowed' })
	expect(s.audits).toContainEqual(
		expect.objectContaining({
			event: 'machine_access_packages_changed',
			detail: expect.objectContaining({
				capability: 'kdocker',
				added: ['pkg_other'],
				removed: [],
			}),
		}),
	)

	await expect(
		setMachineAccessPackages(owner, 'ec_mac', {
			...target,
			packageIds: ['pkg_other', 'pkg_missing'],
		}),
	).rejects.toMatchObject({
		code: 'invalid_request',
		message: expect.stringContaining('pkg_missing'),
	})
	await expect(
		setMachineAccessPackages(owner, 'ec_mac', {
			kind: 'command',
			name: 'nope',
			packageIds: [],
		}),
	).rejects.toMatchObject({ code: 'machine_capability_off' })
	await expect(
		setMachineAccessPackages(s.callerFor('user_friend'), 'ec_mac', {
			...target,
			packageIds: [],
		}),
	).rejects.toMatchObject({ status: expect.any(Number) })
	await expect(
		setMachineAccessPackages(owner, 'ec_mac', {
			...target,
			packageIds: [' '],
		}),
	).rejects.toMatchObject({ code: 'invalid_request' })
	await expect(run(['pkg_other'])).resolves.toMatchObject({ ok: true })
	expect(
		(
			await setMachineAccessPackages(owner, 'ec_mac', {
				...target,
				packageIds: ['pkg_other', 'pkg_own'],
			})
		).capabilities[0],
	).toMatchObject({
		allowedPackages: [
			{ id: 'pkg_other', name: 'pkg_other' },
			{ id: 'pkg_own', name: '@acme/pkg_own' },
		],
	})

	const lifted = await setMachineAccessPackages(owner, 'ec_mac', {
		...target,
		packageIds: [],
	})
	expect(lifted.capabilities[0]).toMatchObject({ allowedPackages: [] })
	await expect(run(['pkg_own'])).resolves.toMatchObject({ ok: true })
	await expect(run(['pkg_other'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
	})
})

test('the operator limits the shell to listed packages, and only while host commands are on', async () => {
	const s = setup({ commands: true })
	savePackage(s, 'pkg_own', orgId)
	savePackage(s, 'pkg_listed', orgId)
	const owner = s.callerFor(operator)
	const target = { kind: 'shell', name: 'shell' } as const
	const run = (entries: Array<string>) =>
		authorizeContextCommand(
			orgRun(s, operator, { packages: { entries, all: entries } }),
			s.args,
		)
	// No entry until the machine turned commands on under this release.
	await expect(
		setMachineAccessPackages(owner, 'ec_mac', { ...target, packageIds: [] }),
	).rejects.toMatchObject({ code: 'machine_capability_off' })
	await ensureShellCapability(s.db, {
		id: 'ec_mac',
		org_id: orgId,
		operator_user_id: operator,
	})
	await ensureShellCapability(s.db, {
		id: 'ec_mac',
		org_id: orgId,
		operator_user_id: operator,
	})
	expect((await listMachineAccess(owner, 'ec_mac')).capabilities).toEqual([
		expect.objectContaining({
			kind: 'shell',
			name: 'shell',
			shareable: false,
			allowedPackages: [],
		}),
	])
	await expect(
		grantMachineAccess(owner, 'ec_mac', {
			kind: 'shell' as never,
			name: 'shell',
			subject: { type: 'org', id: orgId },
		}),
	).rejects.toMatchObject({ code: 'invalid_request' })
	await expect(run(['pkg_own'])).resolves.toMatchObject({ ok: true })

	await setMachineAccessPackages(owner, 'ec_mac', {
		...target,
		packageIds: ['pkg_listed'],
	})
	await expect(run(['pkg_listed'])).resolves.toMatchObject({ ok: true })
	await expect(run(['pkg_own'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
		message: expect.stringContaining('the shell on'),
	})
	await expect(
		authorizeContextCommand(orgRun(s, operator), s.args),
	).rejects.toMatchObject({ code: 'machine_capability_package_not_allowed' })

	// Listing, reading and killing shell jobs follows the same list.
	const lifecycle = (entries?: Array<string>) =>
		authorizeContextCommand(
			orgRun(
				s,
				operator,
				entries ? { packages: { entries, all: entries } } : {},
			),
			{ lifecycle: 'list' },
		)
	await expect(lifecycle(['pkg_listed'])).resolves.toEqual({ ok: true })
	await expect(lifecycle(['pkg_own'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
	})
	await expect(lifecycle()).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
	})

	// With commands off the entry is hidden and cannot be edited, and it keeps
	// its list for when they come back on.
	s.sqlite
		.prepare(`UPDATE execution_contexts SET grant_json = ? WHERE id = 'ec_mac'`)
		.run(JSON.stringify({ commands: { enabled: false, enabledAt: null } }))
	expect((await listMachineAccess(owner, 'ec_mac')).capabilities).toEqual([])
	await expect(
		setMachineAccessPackages(owner, 'ec_mac', { ...target, packageIds: [] }),
	).rejects.toMatchObject({ code: 'execution_context_commands_off' })
})

function defineLan(
	s: ReturnType<typeof setup>,
	input: { allowedPackages?: Array<string> } = {},
) {
	s.sqlite
		.prepare(
			`INSERT INTO machine_capabilities (id, context_id, org_id, operator_user_id, kind, name,
				allowed_packages_json, created_at, updated_at)
			 VALUES ('mcap_nas', 'ec_mac', ?, ?, 'lan', 'nas', ?, ?, ?)`,
		)
		.run(orgId, operator, JSON.stringify(input.allowedPackages ?? []), now, now)
}

const lanArgs = { capability: 'nas', host: '192.168.1.10', port: 5001 }

test('the operator reaches a named local network destination, and the audit row names it and the address', async () => {
	const s = setup()
	defineLan(s)
	savePackage(s, 'pkg_own', orgId)
	await expect(
		authorizeContextLan(
			orgRun(s, operator, {
				packages: { entries: ['pkg_own'], all: ['pkg_own'] },
			}),
			lanArgs,
		),
	).resolves.toEqual({ ok: true })
	expect(s.audits[0]).toMatchObject({
		event: 'lan_used',
		detail: {
			capability: 'nas',
			capabilityId: 'mcap_nas',
			host: '192.168.1.10',
			port: 5001,
			entryPackageIds: ['pkg_own'],
		},
	})
})

test('a named local network destination is refused when undefined, for other people, without the scope, and for packages not allowed', async () => {
	const missing = setup()
	// A command of the same name is not a local network destination.
	defineCommand(missing)
	await expect(
		authorizeContextLan(orgRun(missing, operator), {
			...lanArgs,
			capability: 'kdocker',
		}),
	).rejects.toMatchObject({
		code: 'machine_capability_off',
		message: expect.stringContaining('kody context capability add lan'),
	})

	const s = setup()
	defineLan(s)
	await setSharing(s.callerFor(operator), 'ec_mac', { allMembers: true })
	await expect(
		authorizeContextLan(orgRun(s, 'user_friend'), lanArgs),
	).rejects.toMatchObject({ code: 'machine_capability_not_granted' })
	await expect(
		authorizeContextLan(
			orgRun(s, operator, { scopes: ['execution_context:command'] }),
			lanArgs,
		),
	).rejects.toMatchObject({ code: 'machine_capability_not_granted' })
	savePackage(s, 'pkg_other', 'org_someone_else')
	await expect(
		authorizeContextLan(
			orgRun(s, operator, {
				packages: { entries: ['pkg_other'], all: ['pkg_other'] },
			}),
			lanArgs,
		),
	).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
		message: expect.stringContaining('local network destination "nas"'),
	})
	for (const bad of [
		{ ...lanArgs, port: 0 },
		{ ...lanArgs, host: '' },
		{ host: '192.168.1.10', port: 80 },
	]) {
		await expect(
			authorizeContextLan(orgRun(s, operator), bad),
		).rejects.toMatchObject({ code: 'invalid_request' })
	}
	expect(s.audits.filter((audit) => audit.event === 'lan_used')).toEqual([])
	await expect(
		authorizeContextLan(s.runCtx(operator, 'user'), lanArgs),
	).rejects.toMatchObject({
		code: 'execution_context_command_requires_context',
	})
})

function defineFolder(
	s: ReturnType<typeof setup>,
	input: { allowedPackages?: Array<string> } = {},
) {
	s.sqlite
		.prepare(
			`INSERT INTO machine_capabilities (id, context_id, org_id, operator_user_id, kind, name,
				allowed_packages_json, created_at, updated_at)
			 VALUES ('mcap_runner', 'ec_mac', ?, ?, 'fs', 'kody-runner', ?, ?, ?)`,
		)
		.run(orgId, operator, JSON.stringify(input.allowedPackages ?? []), now, now)
}

test('the whole local network is an entry: use is logged for anyone who can run, and a list the operator set is enforced', async () => {
	const s = setup()
	const setEgress = (mode: string) =>
		s.sqlite
			.prepare(
				`UPDATE execution_contexts SET grant_json = ? WHERE id = 'ec_mac'`,
			)
			.run(JSON.stringify({ ...ecpDefaultGrant, egress: { mode } }))
	const owner = s.callerFor(operator)
	const target = { kind: 'lan', name: '*' } as const
	const where = { capability: '*', host: '192.168.1.10', port: 5001 }
	const run = (userId: string, entries?: Array<string>) =>
		authorizeContextLan(
			orgRun(s, userId, entries ? { packages: { entries, all: entries } } : {}),
			where,
		)
	savePackage(s, 'pkg_listed', orgId)
	savePackage(s, 'pkg_other', 'org_someone_else')

	setEgress('public')
	await expect(run(operator)).rejects.toMatchObject({
		code: 'machine_capability_off',
		message: expect.stringContaining('kody context grant lan on'),
	})
	await expect(
		setMachineAccessPackages(owner, 'ec_mac', { ...target, packageIds: [] }),
	).rejects.toMatchObject({ code: 'machine_capability_off' })

	setEgress('public-and-lan')
	// The first use adds the entry, with the default package rule.
	await expect(run(operator)).resolves.toEqual({ ok: true })
	expect(s.audits.at(-1)).toMatchObject({
		event: 'lan_used',
		detail: {
			capability: '*',
			wholeNetwork: true,
			host: '192.168.1.10',
			port: 5001,
		},
	})
	expect((await listMachineAccess(owner, 'ec_mac')).capabilities).toEqual([
		expect.objectContaining({
			kind: 'lan',
			name: '*',
			shareable: false,
			allowedPackages: [],
		}),
	])
	await expect(
		grantMachineAccess(owner, 'ec_mac', {
			kind: 'lan',
			name: '*',
			subject: { type: 'org', id: orgId },
		}),
	).rejects.toMatchObject({ code: 'invalid_request' })

	// Someone the context is shared with keeps the local network for now.
	await expect(run('user_friend')).rejects.toMatchObject({
		code: 'machine_capability_not_granted',
	})
	await setSharing(owner, 'ec_mac', { allMembers: true })
	s.sqlite.exec(`
		INSERT INTO execution_context_opt_ins (context_id, user_id, org_id, created_at)
			VALUES ('ec_mac', 'user_friend', '${orgId}', '${now}');
	`)
	await expect(run('user_friend')).resolves.toEqual({ ok: true })
	expect(s.audits.at(-1)).toMatchObject({
		event: 'lan_used',
		detail: { wholeNetwork: true, notOperator: true },
	})

	// A machine on a CLI that does not ask Kody would ignore the list, so
	// Kody saves one only once the machine reports a CLI that asks.
	const setClient = (name: string | null, version: string | null) =>
		s.sqlite
			.prepare(
				`UPDATE execution_contexts SET client_name = ?, client_version = ? WHERE id = 'ec_mac'`,
			)
			.run(name, version)
	const setList = () =>
		setMachineAccessPackages(owner, 'ec_mac', {
			...target,
			packageIds: ['pkg_listed'],
		})
	await expect(setList()).rejects.toMatchObject({
		code: 'daemon_outdated',
		message: expect.stringContaining('has not reported its version'),
	})
	setClient('kody-cli', '3.43.9')
	await expect(setList()).rejects.toMatchObject({
		code: 'daemon_outdated',
		message: expect.stringContaining('Kody CLI 3.43.9'),
	})
	setClient('something-else', '9.0.0')
	await expect(setList()).rejects.toMatchObject({ code: 'daemon_outdated' })
	setClient('kody-cli', '3.44.0')
	await setList()
	await expect(run(operator, ['pkg_listed'])).resolves.toEqual({ ok: true })
	await expect(
		authorizeContextLan(
			orgRun(s, operator, {
				packages: {
					entries: ['pkg_listed'],
					all: ['pkg_listed'],
					firstBundleMissingDependencyIds: { id: 'pkg_listed', name: 'legacy' },
				},
			}),
			where,
		),
	).resolves.toEqual({ ok: true })
	await expect(run(operator, ['pkg_other'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
		message: expect.stringContaining('the whole local network on'),
	})
	await expect(run(operator)).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
	})

	// With the switch off the entry is hidden and keeps its list.
	setEgress('public')
	expect((await listMachineAccess(owner, 'ec_mac')).capabilities).toEqual([])
	await expect(
		setMachineAccessPackages(owner, 'ec_mac', { ...target, packageIds: [] }),
	).rejects.toMatchObject({ code: 'machine_capability_off' })
	setEgress('public-and-lan')
	await expect(run(operator, ['pkg_other'])).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
	})
})

test('an allowed host folder use is audited by name', async () => {
	const s = setup()
	defineFolder(s)
	savePackage(s, 'pkg_own', orgId)
	await expect(
		authorizeContextFolder(
			orgRun(s, operator, {
				// A token that predates machine capabilities keeps its folders.
				scopes: ['execution_context:command'],
				packages: { entries: ['pkg_own'], all: ['pkg_own'] },
			}),
			{ capability: 'kody-runner' },
		),
	).resolves.toEqual({ ok: true })
	expect(s.audits[0]).toMatchObject({
		event: 'fs_used',
		detail: {
			capability: 'kody-runner',
			capabilityId: 'mcap_runner',
			entryPackageIds: ['pkg_own'],
		},
	})
})

test.each(['fs', 'shell', 'lan', 'shell lifecycle'] as const)(
	'%s enforces the default across the served graph and allows own forks and ad hoc code',
	async (kind) => {
		const s = setup({ commands: true })
		defineFolder(s)
		const grant = {
			...ecpDefaultGrant,
			commands: { enabled: true, enabledAt: now },
			egress: { mode: 'public-and-lan' },
		}
		s.sqlite
			.prepare(
				"UPDATE execution_contexts SET grant_json = ? WHERE id = 'ec_mac'",
			)
			.run(JSON.stringify(grant))
		savePackage(s, 'pkg_fork', orgId)
		savePackage(s, 'pkg_other', 'org_someone_else')
		s.sqlite.exec(`
			UPDATE saved_packages SET name = '@other-org/external' WHERE id = 'pkg_other';
			INSERT INTO community_forks (id, listing_id, forker_user_id, origin_commit,
				forked_package_id, forked_source_id, target_kody_id, adopted_at)
			VALUES ('fork', 'listing', '${orgId}', 'c1', 'pkg_fork', 'source-pkg_fork', 'pkg_fork', NULL);
		`)
		const run = (
			packages?: NonNullable<Parameters<typeof orgRun>[2]>['packages'],
		) => {
			const ctx = orgRun(s, operator, packages ? { packages } : {})
			switch (kind) {
				case 'fs':
					return authorizeContextFolder(ctx, { capability: 'kody-runner' })
				case 'shell':
					return authorizeContextCommand(ctx, s.args)
				case 'lan':
					return authorizeContextLan(ctx, { ...lanArgs, capability: '*' })
				case 'shell lifecycle':
					return authorizeContextCommand(ctx, { lifecycle: 'list' })
			}
		}
		await expect(
			run({ entries: ['pkg_other'], all: ['pkg_other'] }),
		).rejects.toMatchObject({
			code: 'machine_capability_package_not_allowed',
			message: expect.stringContaining('@other-org/external (org @other-org)'),
		})
		await expect(
			run({ entries: ['pkg_fork'], all: ['pkg_fork', 'pkg_other'] }),
		).rejects.toMatchObject({
			code: 'machine_capability_package_not_allowed',
			message: expect.stringMatching(
				/@other-org\/external \(org @other-org, transitive dependency\).*executionContextMachineAccessPackagesSet.*package_ids/,
			),
			details: { packageIds: ['pkg_other'] },
		})
		await expect(
			run({ entries: ['pkg_fork'], all: ['pkg_fork'], truncated: true }),
		).rejects.toMatchObject({
			code: 'machine_capability_package_not_allowed',
			message: expect.stringContaining('too many packages'),
		})
		expect(s.audits).toHaveLength(0)
		await expect(
			run({ entries: ['pkg_fork'], all: ['pkg_fork'] }),
		).resolves.toMatchObject({ ok: true })
		await expect(
			run({
				entries: ['pkg_fork'],
				all: ['pkg_fork'],
				firstBundleMissingDependencyIds: { id: 'pkg_fork', name: 'legacy' },
			}),
		).rejects.toMatchObject({
			code: 'machine_capability_package_not_allowed',
			message: expect.stringMatching(/pkg_fork.*org @.*Republish that package/),
			details: { packageIds: ['pkg_fork'] },
		})
		await expect(run()).resolves.toMatchObject({ ok: true })
	},
)

test('a host folder is refused when the machine does not allow it, for other people, and for packages off a list the operator set', async () => {
	const missing = setup()
	await expect(
		authorizeContextFolder(orgRun(missing, operator), {
			capability: 'kody-runner',
		}),
	).rejects.toMatchObject({
		code: 'machine_capability_off',
		message: expect.stringContaining('kody context policy allow'),
	})

	const s = setup()
	defineFolder(s, { allowedPackages: ['pkg_own'] })
	savePackage(s, 'pkg_own', orgId)
	savePackage(s, 'pkg_second', orgId)
	await setSharing(s.callerFor(operator), 'ec_mac', { allMembers: true })
	await expect(
		authorizeContextFolder(orgRun(s, 'user_friend'), {
			capability: 'kody-runner',
		}),
	).rejects.toMatchObject({ code: 'machine_capability_not_granted' })
	await expect(
		authorizeContextFolder(
			orgRun(s, operator, {
				packages: { entries: ['pkg_second'], all: ['pkg_second'] },
			}),
			{ capability: 'kody-runner' },
		),
	).rejects.toMatchObject({
		code: 'machine_capability_package_not_allowed',
		message: expect.stringContaining('host folder "kody-runner"'),
	})
	// Ad hoc code is not on the list either.
	await expect(
		authorizeContextFolder(orgRun(s, operator), { capability: 'kody-runner' }),
	).rejects.toMatchObject({ code: 'machine_capability_package_not_allowed' })
	await expect(
		authorizeContextFolder(orgRun(s, operator), {}),
	).rejects.toMatchObject({ code: 'invalid_request' })
	expect(s.audits.filter((audit) => audit.event === 'fs_used')).toEqual([])
	await expect(
		authorizeContextFolder(
			orgRun(s, operator, {
				packages: { entries: ['pkg_own'], all: ['pkg_own'] },
			}),
			{ capability: 'kody-runner' },
		),
	).resolves.toEqual({ ok: true })
	await expect(
		authorizeContextFolder(s.runCtx(operator, 'user'), {
			capability: 'kody-runner',
		}),
	).rejects.toMatchObject({
		code: 'execution_context_command_requires_context',
	})
})

test('a package that uses a named command or destination without declaring it in kody.machine is refused with the fix', async () => {
	const s = setup()
	defineCommand(s)
	defineLan(s)
	savePackage(s, 'pkg_declares', orgId)
	savePackage(s, 'pkg_silent', orgId, {})
	savePackage(s, 'pkg_wrong_kind', orgId, { kdocker: { kind: 'lan' } })
	savePackage(s, 'pkg_unpublished', orgId, null)
	const run = (entries: Array<string>, all = entries) =>
		authorizeContextCommand(
			orgRun(s, operator, { packages: { entries, all } }),
			namedArgs,
		)
	await expect(run(['pkg_declares'])).resolves.toMatchObject({ ok: true })
	// What a package imports does not declare for it, and need not declare.
	await expect(
		run(['pkg_declares'], ['pkg_declares', 'pkg_silent']),
	).resolves.toMatchObject({ ok: true })
	await expect(run(['pkg_declares', 'pkg_silent'])).rejects.toMatchObject({
		code: 'machine_need_undeclared',
		message: expect.stringMatching(
			/^@acme\/pkg_silent uses command "kdocker" on mac without declaring it\..*"kdocker":\{"kind":"command"/,
		),
		details: { capability: 'kdocker', packageIds: ['pkg_silent'] },
	})
	for (const id of ['pkg_wrong_kind', 'pkg_unpublished']) {
		await expect(run([id])).rejects.toMatchObject({
			code: 'machine_need_undeclared',
		})
	}
	await expect(
		authorizeContextLan(
			orgRun(s, operator, {
				packages: { entries: ['pkg_silent'], all: ['pkg_silent'] },
			}),
			lanArgs,
		),
	).rejects.toMatchObject({
		code: 'machine_need_undeclared',
		message: expect.stringContaining('local network destination "nas"'),
	})
	// Ad hoc code has no manifest to declare in.
	await expect(
		authorizeContextCommand(orgRun(s, operator), namedArgs),
	).resolves.toMatchObject({ ok: true })
})

test('a host folder used by a package that does not declare it is logged, not refused', async () => {
	const s = setup()
	defineFolder(s)
	savePackage(s, 'pkg_silent', orgId, {})
	await expect(
		authorizeContextFolder(
			orgRun(s, operator, {
				packages: { entries: ['pkg_silent'], all: ['pkg_silent'] },
			}),
			{ capability: 'kody-runner' },
		),
	).resolves.toEqual({ ok: true })
	expect(s.audits[0]).toMatchObject({
		event: 'fs_used',
		detail: { undeclaredPackageIds: ['pkg_silent'] },
	})
})

test('the declaration is read from the commit runs are served, and one name can declare more than one kind', async () => {
	const s = setup()
	defineCommand(s)
	savePackage(s, 'pkg_building', orgId)
	// A newer publish that dropped the declaration is still building.
	publishSource(s, 'source-pkg_building', orgId, {
		serving: 'c1',
		published: 'c2',
	})
	published.machine.set('source-pkg_building@c2', {})
	savePackage(s, 'pkg_both', orgId, {
		kdocker: [{ kind: 'lan' }, { kind: 'command' }],
	})
	for (const id of ['pkg_building', 'pkg_both']) {
		await expect(
			authorizeContextCommand(
				orgRun(s, operator, { packages: { entries: [id], all: [id] } }),
				namedArgs,
			),
		).resolves.toMatchObject({ ok: true })
	}
})

test('a person gives their own profile a named command they can use, capped by its parents, and takes it back', async () => {
	const s = setup()
	defineCommand(s)
	const owner = s.callerFor(operator)
	const friend = s.callerFor('user_friend')
	await setSharing(owner, 'ec_mac', { allMembers: true })
	const profile = (id: string, userId: string, parent: string | null) =>
		s.sqlite
			.exec(`INSERT INTO profiles (id, org_id, acting_user_id, parent_profile_id, name, depth,
				created_by_user_id, created_at, updated_at)
			VALUES ('${id}', '${orgId}', '${userId}', ${parent ? `'${parent}'` : 'NULL'}, '${id}', ${parent ? 2 : 1},
				'${userId}', '${now}', '${now}')`)
	profile('prf_agent', operator, null)
	profile('prf_helper', operator, 'prf_agent')
	profile('prf_friend', 'user_friend', null)
	const give = (caller: typeof owner, profileId: string) =>
		grantMachineAccess(caller, 'ec_mac', {
			kind: 'command',
			name: 'kdocker',
			subject: { type: 'profile', id: profileId },
		})

	// Only your own profiles, and a sub-profile only after its parent.
	await expect(give(owner, 'prf_friend')).rejects.toThrow(
		'You can only give access to your own profiles',
	)
	await expect(give(owner, 'prf_helper')).rejects.toThrow(
		'Parent profile "prf_agent" does not hold machine_capability:use',
	)
	await give(owner, 'prf_agent')
	const granted = await give(owner, 'prf_helper')
	expect(
		granted.capabilities
			.find((entry) => entry.name === 'kdocker')!
			.grants.map((grant) => grant.subject),
	).toEqual([
		{ kind: 'profile', id: 'prf_agent', name: 'prf_agent' },
		{ kind: 'profile', id: 'prf_helper', name: 'prf_helper' },
	])

	// Someone the command is not shared with cannot pass it to a profile.
	await expect(give(friend, 'prf_friend')).rejects.toMatchObject({
		code: 'machine_capability_not_granted',
	})
	await grantMachineAccess(owner, 'ec_mac', {
		kind: 'command',
		name: 'kdocker',
		subject: { type: 'user', id: 'user_friend' },
	})
	// They do not manage the machine, so they see only their own profile's grant.
	const mine = [
		{
			grantId: expect.any(String),
			subject: { kind: 'profile', id: 'prf_friend', name: 'prf_friend' },
		},
	]
	const given = await give(friend, 'prf_friend')
	expect(given.canGrant).toBe(false)
	expect(given.capabilities.map((entry) => entry.grants)).toEqual([mine])
	expect(
		(await listMachineAccess(friend, 'ec_mac')).capabilities[0]!.grants,
	).toEqual(mine)

	// Someone the machine is not shared with learns nothing about it.
	const stranger = s.callerFor('user_stranger')
	await expect(listMachineAccess(stranger, 'ec_mac')).rejects.toMatchObject({
		code: 'not_granted',
	})
	await expect(give(stranger, 'prf_friend')).rejects.toMatchObject({
		code: 'not_granted',
	})

	// A credential without manage_access gives the operator's profile access
	// but cannot share with a person, and sees only the operator's own profiles.
	const scoped = { withoutManageAccess: true } as const
	await expect(
		grantMachineAccess(
			owner,
			'ec_mac',
			{
				kind: 'command',
				name: 'kdocker',
				subject: { type: 'user', id: 'user_teammate' },
			},
			scoped,
		),
	).rejects.toMatchObject({ code: 'not_granted' })
	expect(
		(
			await listMachineAccess(owner, 'ec_mac', scoped)
		).capabilities[0]!.grants.map((grant) => grant.subject.kind),
	).toEqual(['profile', 'profile'])

	// Acting as a profile, the operator's run passes access down only.
	const actingAs = (profileId: string) => {
		const caller = s.callerFor(operator)
		return {
			...caller,
			request: {
				...caller.request,
				credential: { ...caller.request.credential, profileId },
			},
		} as typeof caller
	}
	profile('prf_other', operator, null)
	await expect(give(actingAs('prf_agent'), 'prf_agent')).rejects.toThrow(
		'A profile can only give access to its own sub-profiles',
	)
	await expect(give(actingAs('prf_agent'), 'prf_other')).rejects.toThrow(
		'A profile can only give access to its own sub-profiles',
	)
	await give(actingAs('prf_agent'), 'prf_helper')
	const grantOf = (profileId: string) =>
		(
			s.sqlite
				.prepare(
					`SELECT id FROM grants WHERE subject_type = 'profile' AND subject_id = ? AND deleted_at IS NULL`,
				)
				.get(profileId) as { id: string } | undefined
		)?.id
	// A person takes back their own profile's grant, not someone else's.
	await expect(
		revokeMachineAccess(friend, 'ec_mac', grantOf('prf_agent')!),
	).rejects.toMatchObject({ code: 'not_found' })
	await revokeMachineAccess(friend, 'ec_mac', grantOf('prf_friend')!)
	expect(grantOf('prf_friend')).toBeUndefined()
	expect(grantOf('prf_agent')).toBeDefined()
})

test('the operator sees which packages and programs used the shell, and nobody else does', async () => {
	const s = setup()
	savePackage(s, 'pkg_own', orgId)
	const asked: Array<unknown> = []
	const session = (
		s.env.EXECUTION_CONTEXT_SESSION as unknown as {
			get: () => Record<string, unknown>
		}
	).get()
	session.listShellCommands = async (input: unknown) => {
		asked.push(input)
		const row = (at: string, detail: Record<string, unknown>) => ({
			at,
			detailJson: JSON.stringify(detail),
		})
		return {
			rows: [
				row('2026-11-03T00:00:00.000Z', {
					command: 'docker restart plex',
					entryPackageIds: ['pkg_own'],
				}),
				row('2026-11-02T00:00:00.000Z', {
					command: 'docker ps | grep plex',
					entryPackageIds: ['pkg_elsewhere'],
				}),
				row('2026-11-01T00:00:00.000Z', { command: 'ls' }),
			],
			more: false,
		}
	}

	await expect(
		suggestShellNarrowing(s.callerFor('user_friend'), 'ec_mac'),
	).rejects.toMatchObject({ code: expect.stringMatching(/not_/) })
	expect(asked).toEqual([])

	const result = await suggestShellNarrowing(s.callerFor(operator), 'ec_mac')
	expect(asked).toEqual([{ orgId, limit: 1000 }])
	expect(result).toMatchObject({
		id: 'ec_mac',
		commands: 3,
		from: '2026-11-01T00:00:00.000Z',
		to: '2026-11-03T00:00:00.000Z',
		more: false,
		adHocCommands: 1,
		// A package another org owns stays an id.
		packages: [
			{ id: 'pkg_elsewhere', name: 'pkg_elsewhere', commands: 1 },
			{ id: 'pkg_own', name: '@acme/pkg_own', commands: 1 },
		],
	})
	expect(result.programs[0]).toMatchObject({
		program: 'docker',
		commands: 2,
		needShell: 1,
		packages: [
			{ id: 'pkg_elsewhere', name: 'pkg_elsewhere' },
			{ id: 'pkg_own', name: '@acme/pkg_own' },
		],
	})
})
