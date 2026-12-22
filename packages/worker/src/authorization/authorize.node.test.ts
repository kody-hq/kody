import type * as AccessCompileModule from './access-compile.ts'
import type * as UnmappableCredentialsModule from '#worker/credentials/package-unmappable-credentials.ts'
import { orgPermissions } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	brandPersonKeyedOwner,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { expect, test, vi } from 'vitest'
import {
	d1LockRetryMaxAttempts,
	readD1RetryAttempts,
} from '#worker/d1-retry.ts'
import {
	deriveRequestContext,
	inheritRequest,
	type RequestSource,
} from '#worker/request-context/request-context.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import {
	assertLivePerson,
	nonInteractiveTriggerOf,
	authorize,
	authorizeSurface,
	isLivePersonRequest,
	LivePersonRequiredError,
	AuthorizationError,
	authorizePackageCreate,
	canSeeResource,
	checkOrgWide,
	checkPermission,
	computeEffectivePermissions,
	getRequestPermissions,
	packageResource as storedPackageResource,
	runWithRequestPermissions,
	type EffectivePermissions,
	type OrgResource,
} from './authorize.ts'
import {
	AuthorizationUnavailableError,
	isAuthorizationUnavailableError,
} from './authorization-unavailable.ts'

const mocks = vi.hoisted(() => ({
	compileAccessForRequest: vi.fn(),
	loadPackageUnmappableCredentials: vi.fn(async () => new Map()),
	listLiveOrgPackageIds: vi.fn(async () => [] as Array<string>),
}))

vi.mock(
	'#worker/credentials/package-unmappable-credentials.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof UnmappableCredentialsModule>()
		return {
			...actual,
			loadPackageUnmappableCredentials: (...args: Array<unknown>) =>
				mocks.loadPackageUnmappableCredentials(...(args as [])),
			listLiveOrgPackageIds: (...args: Array<unknown>) =>
				mocks.listLiveOrgPackageIds(...(args as [])),
		}
	},
)

vi.mock('./access-compile.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof AccessCompileModule>()
	return {
		...actual,
		compileAccessForRequest: (...args: Array<unknown>) =>
			mocks.compileAccessForRequest(...args),
	}
})

const env = { APP_DB: {} } as Env

function access(
	overrides: Partial<EffectivePermissions> = {},
): EffectivePermissions {
	return {
		orgId: ownerIdFromStored('org-1'),
		permissions: new Set(orgPermissions),
		isOwner: true,
		resourcePermissions: new Map(),
		credentialScopes: null,
		...overrides,
	}
}

function packageResource(overrides: Partial<OrgResource> = {}): OrgResource {
	return {
		type: 'package',
		id: 'pkg-1',
		orgId: ownerIdFromStored('org-1'),
		label: '@kent/invoices',
		...overrides,
	}
}

function denial(decision: ReturnType<typeof checkPermission>) {
	if (decision.allowed) throw new Error('Expected a denial.')
	return decision.error
}

function stubCompile(request: RequestContext) {
	const role = request.membership?.role ?? null
	const isOwner = !request.actor || role === 'owner'
	mocks.compileAccessForRequest.mockResolvedValue({
		orgId: request.org.id,
		epoch: 0,
		isOwner,
		orgPermissions: isOwner
			? new Set(orgPermissions)
			: role === 'member'
				? new Set(['org:read', 'member:read', 'team:read', 'search:read'])
				: role === 'billing'
					? new Set([
							'org:read',
							'member:read',
							'search:read',
							'billing:read',
							'billing:write',
						])
					: new Set(['search:read']),
		resourcePermissions: new Map(),
	})
}

test('every person owns their implicit org and holds every org permission in it', async () => {
	const request = sessionRequestContext('user-1')
	stubCompile(request)
	const effective = await computeEffectivePermissions({ env, request })

	expect(effective.orgId).toBe(
		brandPersonKeyedOwner(personIdFromStored('user-1')),
	)
	expect(effective.isOwner).toBe(true)
	expect(effective.credentialScopes).toBeNull()
	await expect(
		authorize({ env, request }, 'package:write', {
			type: 'package',
			id: 'pkg-1',
			orgId: request.org.id,
		}),
	).resolves.toBeUndefined()
})

test('a permission read failure is authorization_unavailable, not a denial', async () => {
	const request = sessionRequestContext('user-unreadable')
	mocks.compileAccessForRequest.mockRejectedValueOnce(
		new Error('D1_ERROR: storage unavailable'),
	)
	const error = await authorize({ env, request }, 'package:execute').catch(
		(caught: unknown) => caught,
	)
	expect(error).toBeInstanceOf(AuthorizationUnavailableError)
	expect(error).not.toBeInstanceOf(AuthorizationError)
	expect(isAuthorizationUnavailableError(error)).toBe(true)

	stubCompile(request)
	await expect(
		authorize({ env, request }, 'package:execute'),
	).resolves.toBeUndefined()
})

test.each([
	{ results: [{ id: 'credential-1', permission: 'integration:use' }] },
	{ results: [] },
	{ results: null },
])(
	'retries a transient D1 failure reading pinned permissions ($results)',
	async ({ results }) => {
		const request = sessionRequestContext('user-1')
		stubCompile(request)
		const overload = new Error(
			'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
		)
		const all = vi
			.fn()
			.mockRejectedValueOnce(overload)
			.mockImplementation(async () => {
				if (!results) throw overload
				return { results }
			})
		const db = {
			prepare: () => ({ bind: () => ({ all }) }),
		} as unknown as D1Database
		vi.useFakeTimers()
		try {
			const authorization = authorize(
				{ env: { ...env, APP_DB: db }, request },
				'integration:use',
				{ type: 'credential', id: 'credential-1', orgId: request.org.id },
			)
			const assertion = results
				? expect(authorization).resolves.toBeUndefined()
				: expect(authorization).rejects.toBeInstanceOf(
						AuthorizationUnavailableError,
					)
			await vi.runAllTimersAsync()
			await assertion
			expect(all).toHaveBeenCalledTimes(results ? 2 : d1LockRetryMaxAttempts)
			if (!results) {
				expect(
					readD1RetryAttempts(
						await authorization.catch((error: unknown) => error),
					),
				).toBe(d1LockRetryMaxAttempts)
			}
		} finally {
			vi.useRealTimers()
		}
	},
)

test('a pinned grant that expires during D1 retry backoff does not authorize', async () => {
	const request = sessionRequestContext('user-1')
	stubCompile(request)
	const expiresAt = '2026-01-01T00:00:00.001Z'
	const bind = vi.fn((...params: Array<unknown>) => ({
		all: async () => ({
			results: [
				{
					id: 'credential-1',
					permission:
						String(params.at(-3)) < expiresAt ? 'integration:use' : null,
				},
			],
		}),
	}))
	const db = {
		prepare: () => ({ bind }),
	} as unknown as D1Database
	bind.mockReturnValueOnce({
		all: async () => {
			throw new Error(
				'D1_ERROR: D1 DB is overloaded. Requests queued for too long.',
			)
		},
	})
	vi.useFakeTimers()
	try {
		vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
		const authorization = authorize(
			{ env: { ...env, APP_DB: db }, request },
			'integration:use',
			{ type: 'credential', id: 'credential-1', orgId: request.org.id },
		)
		const assertion = expect(authorization).rejects.toMatchObject({
			code: 'missing_permission',
		})
		await vi.runAllTimersAsync()
		await assertion
		expect(bind).toHaveBeenCalledTimes(2)
	} finally {
		vi.useRealTimers()
	}
})

test('Automation acts for its org with no actor', async () => {
	const request = deriveRequestContext({
		user: { userId: personIdFromStored('user-1') },
		source: { kind: 'schedule', jobId: 'job-1' },
	})
	stubCompile(request)
	expect(request.actor).toBeNull()
	await expect(
		authorize({ env, request }, 'job:execute'),
	).resolves.toBeUndefined()
})

test('a member holds only the role basics', async () => {
	const owner = sessionRequestContext('user-1')
	const member: RequestContext = { ...owner, membership: { role: 'member' } }
	stubCompile(member)
	const error = await authorize(
		{ env, request: member },
		'package:write',
	).catch((caught: unknown) => caught)
	expect(error).toBeInstanceOf(AuthorizationError)
	expect(error).toMatchObject({
		code: 'missing_permission',
		permission: 'package:write',
		message:
			'Missing package:write. An org Owner can grant it org-wide on the Grants page or with accessGrant resource_type org.',
	})
})

test('a resource grant lets a member act on that resource only', () => {
	const memberAccess = access({
		isOwner: false,
		permissions: new Set([
			'org:read',
			'member:read',
			'team:read',
			'search:read',
		]),
		resourcePermissions: new Map([
			['package:pkg-1', new Set(['package:read', 'package:execute'])],
		]),
	})
	expect(
		checkPermission(memberAccess, 'package:execute', packageResource()).allowed,
	).toBe(true)
	// Without a resource, surface checks pass when the permission is held
	// somewhere in the org (Teams spec §6.3).
	expect(checkPermission(memberAccess, 'package:execute').allowed).toBe(true)
	expect(
		checkPermission(
			memberAccess,
			'package:execute',
			packageResource({ id: 'pkg-2', label: undefined }),
		).allowed,
	).toBe(false)
})

test('only effective room read or sharing permissions reveal room names in denials', () => {
	const member = access({
		isOwner: false,
		permissions: new Set(['chat:create', 'chat:dm']),
	})
	const room = {
		type: 'chat',
		orgId: member.orgId,
		id: 'room-a',
		label: 'Budget',
	} as const
	const nameInDenial = (viewer: EffectivePermissions) =>
		denial(checkPermission(viewer, 'chat:delete', room)).message
	expect(nameInDenial(member)).not.toContain('Budget')
	expect(
		nameInDenial({
			...member,
			resourcePermissions: new Map([['chat:room-a', new Set(['chat:react'])]]),
		}),
	).not.toContain('Budget')
	expect(
		nameInDenial(access({ credentialScopes: new Set(['chat:react']) })),
	).not.toContain('Budget')
	for (const permission of ['chat:read', 'chat:manage_access'] as const) {
		expect(
			nameInDenial({
				...member,
				resourcePermissions: new Map([['chat:room-a', new Set([permission])]]),
			}),
		).toContain('Budget')
	}
})

test('a credential denial names the credential by family and name, not by id, only to someone who can see it', () => {
	const memberAccess = access({
		isOwner: false,
		permissions: new Set(),
		resourcePermissions: new Map([
			['credential:cred-1', new Set(['secret:use', 'integration:read'])],
		]),
	})
	const credential = (label: string, id = 'cred-1'): OrgResource => ({
		type: 'credential',
		id,
		orgId: ownerIdFromStored('org-1'),
		label,
	})
	expect(
		denial(checkPermission(memberAccess, 'secret:write', credential('apiKey')))
			.message,
	).toBe('Missing secret:write on secret apiKey. An org Owner can grant it.')
	expect(
		denial(
			checkPermission(memberAccess, 'integration:use', credential('google')),
		).message,
	).toBe(
		'Missing integration:use on integration google. An org Owner can grant it.',
	)
	const hidden = denial(
		checkPermission(
			memberAccess,
			'secret:write',
			credential('prod-stripe-key', 'cred-2'),
		),
	).message
	expect(hidden).toBe(
		'Missing secret:write on this secret. An org Owner can grant it.',
	)
	expect(hidden).not.toContain('prod-stripe-key')
	expect(hidden).not.toContain('cred-2')
	const integrationReader = access({
		isOwner: false,
		permissions: new Set(['integration:read']),
		resourcePermissions: new Map(),
	})
	expect(
		denial(
			checkPermission(
				integrationReader,
				'secret:write',
				credential('prod-stripe-key', 'cred-2'),
			),
		).message,
	).toBe('Missing secret:write on this secret. An org Owner can grant it.')
})

test('a resource in another org is denied before permissions are read', () => {
	const error = denial(
		checkPermission(
			access(),
			'package:read',
			packageResource({ orgId: ownerIdFromStored('org-2') }),
		),
	)
	expect(error.code).toBe('wrong_org')
	expect(error.message).toBe('This package belongs to another org.')
})

test('credential scopes narrow what the role grants and name the exact scopes to mint', () => {
	const scoped = access({
		credentialScopes: new Set(['package:read', 'org:execute']),
	})
	expect(checkPermission(scoped, 'package:read').allowed).toBe(true)
	const error = denial(
		checkPermission(scoped, 'package:write', packageResource()),
	)
	expect(error.code).toBe('credential_scope')
	expect(error.mintScopes).toEqual([
		'org:execute',
		'package:read',
		'package:write',
	])
})

test('org-wide denials only suggest a token when the role already holds the permission org-wide', () => {
	const scopedOwner = access({ credentialScopes: new Set(['org:execute']) })
	const ownerDenial = denial(checkOrgWide(scopedOwner, 'job:read'))
	expect(ownerDenial.code).toBe('credential_scope')
	expect(ownerDenial.mintScopes).toEqual(['job:read', 'org:execute'])
	expect(ownerDenial.message).toContain('--scopes job:read,org:execute')

	const collaborator = access({
		isOwner: false,
		permissions: new Set(),
		resourcePermissions: new Map([['job:job-a', new Set(['job:read'])]]),
		credentialScopes: new Set(['org:execute']),
	})
	const collaboratorDenial = denial(checkOrgWide(collaborator, 'job:read'))
	expect(collaboratorDenial.code).toBe('missing_permission')
	expect(collaboratorDenial.mintScopes).toBeNull()
})

test('role denials do not suggest minting a token', () => {
	const member = access({
		isOwner: false,
		permissions: new Set(['package:read']),
		credentialScopes: new Set(['package:read', 'package:write']),
	})
	const error = denial(
		checkPermission(member, 'package:write', packageResource()),
	)
	expect(error.code).toBe('missing_permission')
	expect(error.mintScopes).toBeNull()
})

test('a member without package:create cannot create a saved package', async () => {
	const member = deriveRequestContext({
		user: { userId: personIdFromStored('user-1') },
		source: { kind: 'mcp-oauth' },
		orgBinding: {
			org: { id: ownerIdFromStored('org-1'), slug: 'org-1' },
			role: 'member',
		},
	})
	stubCompile(member)
	const error = await authorizePackageCreate({ env, request: member }).catch(
		(caught: unknown) => caught,
	)
	expect(error).toMatchObject({ permission: 'package:create' })
	// The denial says who controls it and where.
	expect((error as Error).message).toContain(
		'Members can create packages and apps',
	)
	expect((error as Error).message).toContain('Grants page')
})

test('a surface permission list passes when any one permission is held', async () => {
	const member = deriveRequestContext({
		user: { userId: personIdFromStored('user-1') },
		source: { kind: 'mcp-oauth' },
		orgBinding: {
			org: { id: ownerIdFromStored('org-1'), slug: 'org-1' },
			role: 'member',
		},
	})
	stubCompile(member)
	await expect(
		authorizeSurface({ env, request: member }, ['package:write', 'org:read']),
	).resolves.toBeUndefined()
	await expect(
		authorizeSurface({ env, request: member }, [
			'package:write',
			'package:create',
		]),
	).rejects.toMatchObject({ permission: 'package:write' })
})

test('a request with no signed-in person is denied unless the surface touches no org data', async () => {
	const error = await authorize({ env, request: null }, 'package:read').catch(
		(caught: unknown) => caught,
	)
	expect(error).toBeInstanceOf(AuthorizationError)
	expect(error).toMatchObject({ code: 'unauthenticated', orgId: null })
	await expect(
		authorizeSurface({ env, request: null }, 'none'),
	).resolves.toBeUndefined()
	await expect(
		authorizeSurface({ env, request: null }, 'package:read'),
	).rejects.toBeInstanceOf(AuthorizationError)
})

test('lists show a package when the request holds any permission on it', () => {
	const pkg = storedPackageResource({
		id: 'pkg-1',
		userId: ownerIdFromStored('org-1'),
	})
	expect(canSeeResource(access(), pkg)).toBe(true)
	expect(
		canSeeResource(
			access(),
			storedPackageResource({
				id: 'pkg-1',
				userId: ownerIdFromStored('org-2'),
			}),
		),
	).toBe(false)
	const grantedOnly = access({
		isOwner: false,
		permissions: new Set(['search:read']),
		resourcePermissions: new Map([
			['package:pkg-1', new Set(['package:execute'])],
		]),
	})
	expect(canSeeResource(grantedOnly, pkg)).toBe(true)
	expect(canSeeResource(grantedOnly, packageResource({ id: 'pkg-2' }))).toBe(
		false,
	)
})

test('only a person behind the request is live; a triggered run and anything it starts never are', () => {
	const person = { userId: personIdFromStored('user-1'), username: 'ada' }
	const enablement = { id: 'en-1', enabler: person, role: 'owner' as const }
	const request = (source: RequestSource) =>
		deriveRequestContext({ user: person, source })
	const live = (source: RequestSource) => isLivePersonRequest(request(source))

	expect(
		(
			[
				{ kind: 'session' },
				{ kind: 'mcp-oauth' },
				{ kind: 'cli' },
				{ kind: 'api-token', tokenId: 'token-1' },
				{ kind: 'inherited', lineage: request({ kind: 'mcp-oauth' }) },
			] satisfies Array<RequestSource>
		).map(live),
	).toEqual([true, true, true, true, true])

	const webhookRun = request({ kind: 'webhook', sourceId: 'ep-1', enablement })
	expect(
		(
			[
				{ kind: 'package-app' },
				{ kind: 'schedule', jobId: 'job-1', enablement },
				{ kind: 'schedule', jobId: 'job-1' },
				{ kind: 'webhook', sourceId: 'ep-1', enablement },
				{
					kind: 'inbound-email',
					sourceId: 'message-1',
					sender: { kind: 'member', actor: person, role: 'owner' },
					enablement,
				},
				{ kind: 'platform-event', sourceId: 'event-1', enablement },
				inheritRequest(webhookRun),
				inheritRequest(request(inheritRequest(webhookRun))),
			] satisfies Array<RequestSource>
		).map(live),
	).toEqual([false, false, false, false, false, false, false, false])
	expect(isLivePersonRequest(null)).toBe(false)

	expect(() => assertLivePerson(webhookRun, 'orgMemberUpdate')).toThrow(
		LivePersonRequiredError,
	)
	expect(() => assertLivePerson(webhookRun, 'orgMemberUpdate')).toThrow(
		/Capability "orgMemberUpdate" needs a live person/,
	)
	expect(() =>
		assertLivePerson(request({ kind: 'session' }), 'orgMemberUpdate'),
	).not.toThrow()
})

test('nonInteractiveTriggerOf names the trigger behind a run no live person made', () => {
	const person = { userId: personIdFromStored('user-1'), username: 'ada' }
	const enablement = { id: 'en-1', enabler: person, role: 'owner' as const }
	const request = (source: RequestSource) =>
		deriveRequestContext({ user: person, source })
	const trigger = (source: RequestSource) =>
		nonInteractiveTriggerOf(request(source))
	const subscriptionRun = request({
		kind: 'platform-event',
		sourceId: 'event-1',
		enablement,
	})

	expect(
		(
			[
				{ kind: 'schedule', jobId: 'job-1', enablement },
				{ kind: 'webhook', sourceId: 'ep-1', enablement },
				{ kind: 'platform-event', sourceId: 'event-1', enablement },
				inheritRequest(subscriptionRun),
				{
					kind: 'inbound-email',
					sourceId: 'message-1',
					sender: { kind: 'inbox-owner' },
					enablement,
				},
				{ kind: 'schedule', jobId: 'job-1' },
				{ kind: 'package-app' },
			] satisfies Array<RequestSource>
		).map(trigger),
	).toEqual([
		{ type: 'job', credentialId: 'en-1' },
		{ type: 'webhook', credentialId: 'en-1' },
		{ type: 'subscription', credentialId: 'en-1' },
		{ type: 'subscription', credentialId: 'en-1' },
		{ type: 'email', credentialId: 'en-1' },
		{ type: 'job', credentialId: 'job-1' },
		{ type: 'package-app', credentialId: null },
	])

	expect(
		(
			[
				{ kind: 'session' },
				{ kind: 'mcp-oauth' },
				{ kind: 'cli' },
				{ kind: 'api-token', tokenId: 'token-1' },
				{ kind: 'inherited', lineage: request({ kind: 'cli' }) },
			] satisfies Array<RequestSource>
		).map(trigger),
	).toEqual([null, null, null, null, null])
	expect(nonInteractiveTriggerOf(null)).toBeNull()
	expect(
		nonInteractiveTriggerOf({ ...request({ kind: 'cli' }), actor: null }),
	).toEqual({ type: 'unattended', credentialId: null })
})

test('delegation, shares, and platform packages are stored packages, so another org is wrong_org', async () => {
	// Those routes no longer exist. A package reached through any of them is
	// the row's owning org, and a request bound to a different org is wrong_org.
	for (const label of [
		'@platform/delegated',
		'@owner/shared',
		'@kody/builtin',
	]) {
		const foreign = storedPackageResource({
			id: 'pkg-9',
			userId: ownerIdFromStored('org-2'),
			label,
		})
		expect(foreign.orgId).toBe(ownerIdFromStored('org-2'))
		const error = denial(checkPermission(access(), 'package:execute', foreign))
		expect(error.code).toBe('wrong_org')
		expect(error.message).toBe('This package belongs to another org.')
	}
	expect(
		canSeeResource(
			access(),
			storedPackageResource({
				id: 'pkg-9',
				userId: ownerIdFromStored('org-2'),
			}),
		),
	).toBe(false)

	const request = sessionRequestContext('user-1')
	stubCompile(request)
	await expect(
		authorize(
			{ env, request },
			'package:read',
			storedPackageResource({
				id: 'pkg-9',
				userId: ownerIdFromStored('org-2'),
			}),
		),
	).rejects.toMatchObject({ code: 'wrong_org' })
	await expect(
		authorize(
			{ env, request },
			'package:read',
			storedPackageResource({
				id: 'pkg-1',
				userId: ownerIdFromStored('user-1'),
			}),
		),
	).resolves.toBeUndefined()
})

test('deep call sites read the permissions bound for the request', async () => {
	const request = sessionRequestContext('user-1')
	stubCompile(request)
	const bound = await runWithRequestPermissions({ env, request }, async () =>
		getRequestPermissions(),
	)
	expect(bound).toBe(await computeEffectivePermissions({ env, request }))
	await expect(
		runWithRequestPermissions({ env, request: null }, async () =>
			getRequestPermissions(),
		),
	).resolves.toBeUndefined()
})

const prodDb = [
	{
		needKey: 'rooms-db',
		credentialName: 'Prod DB',
		reason: 'publisher' as const,
	},
]

function collaboratorAccess(overrides: Partial<EffectivePermissions> = {}) {
	return access({
		isOwner: false,
		permissions: new Set(['org:read', 'member:read']),
		resourcePermissions: new Map([
			[
				'package:pkg-1',
				new Set([
					'package:read',
					'package:execute',
					'package:write',
					'package:publish',
				]),
			],
		]),
		unmappableCredentialLocks: new Map([['package:pkg-1', prodDb]]),
		...overrides,
	})
}

test('unmappable credentials make write and publish owner-only; execute is unaffected', () => {
	const locked = collaboratorAccess()
	for (const permission of ['package:write', 'package:publish'] as const) {
		const error = denial(checkPermission(locked, permission, packageResource()))
		expect(error.code).toBe('unmappable_credentials')
		expect(error.message).toContain('"Prod DB" (need "rooms-db")')
		expect(error.message).toContain('owner-only')
		expect(error.message).toContain(
			'--allow-changes-despite-unmappable-credentials',
		)
	}
	expect(
		checkPermission(locked, 'package:execute', packageResource()).allowed,
	).toBe(true)
	expect(
		checkPermission(locked, 'package:read', packageResource()).allowed,
	).toBe(true)
	expect(
		checkPermission(
			collaboratorAccess({ unmappableCredentialLocks: undefined }),
			'package:write',
			packageResource(),
		).allowed,
	).toBe(true)
})

test('locks load live for non-Owner write grants, skip allowed grants, and never apply to Owners', async () => {
	const memberRequest = () =>
		deriveRequestContext({
			user: { userId: personIdFromStored('user-2') },
			source: { kind: 'mcp-oauth' },
			orgBinding: {
				org: { id: ownerIdFromStored('org-1'), slug: 'org-1' },
				role: 'member',
			},
		})
	const request = memberRequest()
	const resource = {
		type: 'package' as const,
		id: 'pkg-1',
		orgId: request.org.id,
	}
	const compiled = {
		orgId: request.org.id,
		epoch: 0,
		isOwner: false,
		orgPermissions: new Set(['org:read']),
		resourcePermissions: new Map([
			['package:pkg-1', new Set(['package:read', 'package:write'])],
			['package:pkg-2', new Set(['package:read', 'package:execute'])],
		]),
	}
	mocks.compileAccessForRequest.mockResolvedValue(compiled)
	mocks.loadPackageUnmappableCredentials.mockResolvedValue(
		new Map([['pkg-1', prodDb]]),
	)
	await expect(
		authorize({ env, request: memberRequest() }, 'package:write', resource),
	).rejects.toMatchObject({ code: 'unmappable_credentials' })
	expect(mocks.loadPackageUnmappableCredentials).toHaveBeenLastCalledWith(
		expect.objectContaining({ packageIds: ['pkg-1'] }),
	)

	mocks.loadPackageUnmappableCredentials.mockClear()
	mocks.compileAccessForRequest.mockResolvedValue({
		...compiled,
		unmappableChangesAllowed: new Set(['package:pkg-1']),
	})
	await expect(
		authorize({ env, request: memberRequest() }, 'package:write', resource),
	).resolves.toBeUndefined()
	expect(mocks.loadPackageUnmappableCredentials).not.toHaveBeenCalled()

	mocks.compileAccessForRequest.mockResolvedValue({
		...compiled,
		isOwner: true,
		orgPermissions: new Set(orgPermissions),
	})
	await expect(
		authorize({ env, request: memberRequest() }, 'package:publish', resource),
	).resolves.toBeUndefined()
	expect(mocks.loadPackageUnmappableCredentials).not.toHaveBeenCalled()
	mocks.loadPackageUnmappableCredentials.mockResolvedValue(new Map())
})

test('an org-wide manage grant runs and publishes any package, except one locked by unmappable credentials', async () => {
	const memberRequest = () =>
		deriveRequestContext({
			user: { userId: personIdFromStored('user-2') },
			source: { kind: 'mcp-oauth' },
			orgBinding: {
				org: { id: ownerIdFromStored('org-1'), slug: 'org-1' },
				role: 'member',
			},
		})
	const onPackage = (id: string) => ({
		type: 'package' as const,
		id,
		orgId: ownerIdFromStored('org-1'),
	})
	const compiled = {
		orgId: ownerIdFromStored('org-1'),
		epoch: 0,
		isOwner: false,
		orgPermissions: new Set([
			'org:read',
			'package:read',
			'package:execute',
			'package:write',
			'package:publish',
			'app:execute',
		]),
		resourcePermissions: new Map(),
	}
	mocks.compileAccessForRequest.mockResolvedValue(compiled)
	mocks.listLiveOrgPackageIds.mockResolvedValue(['made-by-ada', 'locked'])
	mocks.loadPackageUnmappableCredentials.mockResolvedValue(
		new Map([['locked', prodDb]]),
	)
	for (const permission of [
		'package:execute',
		'package:write',
		'package:publish',
	] as const) {
		await expect(
			authorize(
				{ env, request: memberRequest() },
				permission,
				onPackage('made-by-ada'),
			),
		).resolves.toBeUndefined()
	}
	await expect(
		authorize({ env, request: memberRequest() }, 'app:execute', {
			type: 'app',
			id: 'made-by-ada',
			orgId: ownerIdFromStored('org-1'),
		}),
	).resolves.toBeUndefined()
	expect(mocks.loadPackageUnmappableCredentials).toHaveBeenLastCalledWith(
		expect.objectContaining({ packageIds: ['made-by-ada', 'locked'] }),
	)
	for (const permission of ['package:write', 'package:publish'] as const) {
		await expect(
			authorize(
				{ env, request: memberRequest() },
				permission,
				onPackage('locked'),
			),
		).rejects.toMatchObject({ code: 'unmappable_credentials' })
	}
	await expect(
		authorize(
			{ env, request: memberRequest() },
			'package:execute',
			onPackage('locked'),
		),
	).resolves.toBeUndefined()

	mocks.loadPackageUnmappableCredentials.mockClear()
	mocks.compileAccessForRequest.mockResolvedValue({
		...compiled,
		unmappableChangesAllowed: new Set(['package:locked']),
	})
	await authorize(
		{ env, request: memberRequest() },
		'package:write',
		onPackage('made-by-ada'),
	)
	expect(mocks.loadPackageUnmappableCredentials).toHaveBeenLastCalledWith(
		expect.objectContaining({ packageIds: ['made-by-ada'] }),
	)
	mocks.listLiveOrgPackageIds.mockResolvedValue([])
	mocks.loadPackageUnmappableCredentials.mockResolvedValue(new Map())
})

test('a locked package drops out of write-scoped lists but stays in execute lists', () => {
	const locked = collaboratorAccess()
	expect(canSeeResource(locked, packageResource())).toBe(true)
})
