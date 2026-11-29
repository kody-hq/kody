import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { describe, expect, test, vi } from 'vitest'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import { durableObjectIsolateMemoryResetMessage } from '#worker/sentry-options.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { installWebsiteCommunityPackage } from './community-install.ts'
import type * as CloudflareWorkers from 'cloudflare:workers'
import type * as Authorize from '#worker/authorization/authorize.ts'

const mockModule = vi.hoisted(() => ({
	readAuthenticatedAppUser: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	getCommunityListingById: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	installCommunityListing: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	getPackageScopeByUserId: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	waitUntil: vi.fn(),
	loadOrgBindingForSlug: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	authorizePackageCreate: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))

vi.mock('#worker/orgs/repo.ts', () => ({
	loadOrgBindingForSlug: (...args: Array<unknown>) =>
		mockModule.loadOrgBindingForSlug(...args),
}))

vi.mock('#mcp/context.ts', () => ({
	createMcpCallerContext: (input: { orgBinding: unknown }) => ({
		request: { orgBinding: input.orgBinding },
	}),
}))

vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof Authorize>()
	return {
		...actual,
		authorizePackageCreate: (...args: Array<unknown>) =>
			mockModule.authorizePackageCreate(...args),
	}
})

vi.mock('cloudflare:workers', async (importOriginal) => {
	const actual = await importOriginal<typeof CloudflareWorkers>()
	return {
		...actual,
		waitUntil: (...args: Array<unknown>) => mockModule.waitUntil(...args),
	}
})

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: (...args: Array<unknown>) =>
		mockModule.readAuthenticatedAppUser(...args),
}))

vi.mock('#worker/community/repo.ts', () => ({
	getCommunityListingById: (...args: Array<unknown>) =>
		mockModule.getCommunityListingById(...args),
}))

vi.mock('#worker/community/install.ts', () => ({
	installCommunityListing: (...args: Array<unknown>) =>
		mockModule.installCommunityListing(...args),
}))

vi.mock('#worker/package-registry/user-scope.ts', () => ({
	getPackageScopeByUserId: (...args: Array<unknown>) =>
		mockModule.getPackageScopeByUserId(...args),
}))

const env = { APP_DB: {} as D1Database } as Env
const personalOwnerId = ownerIdFromStored('stable-user-b')
function listing(id: string, name: string) {
	return { id, name, trusted: false, pinnedCommit: 'commit-1' }
}

function installed(kodyId: string, overrides: Record<string, unknown> = {}) {
	const suffix = kodyId === 'demo' ? '1' : 'official'
	return {
		status: 'installed',
		forkId: `fork-${suffix}`,
		packageId: `package-${suffix}`,
		sourceId: `source-${suffix}`,
		targetKodyId: kodyId,
		targetName: `@userb/${kodyId}`,
		originCommit: 'commit-1',
		leftoverOriginReferences: [],
		...overrides,
	}
}

test('community install POST enforces gates and maps install outcomes', async () => {
	const post = async (body: unknown = { acknowledged: true }) => {
		const response = await runEdge(
			installWebsiteCommunityPackage({
				env,
				user: await mockModule.readAuthenticatedAppUser(),
				request: new Request(
					'https://example.com/community/listing-1/install.json',
					{
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(body),
					},
				),
				listingId: 'listing-1',
				body,
				url: new URL('https://example.com/community/listing-1/install.json'),
			} as never),
		)
		return {
			status: response.status,
			payload: response.data as Record<string, unknown>,
		}
	}

	mockModule.readAuthenticatedAppUser.mockReturnValue(
		Effect.succeed({
			email: 'userb@example.com',
			mcpUser: {
				userId: personIdFromStored('stable-user-b'),
				email: 'userb@example.com',
				personalOrgId: personalOwnerId,
			},
		}),
	)
	mockModule.getPackageScopeByUserId.mockReturnValue(Effect.succeed('userb'))
	mockModule.getCommunityListingById.mockReturnValue(Effect.succeed(null))
	expect((await post({})).status).toBe(404)

	mockModule.getCommunityListingById.mockReturnValue(
		Effect.succeed(listing('listing-1', '@someone/demo')),
	)
	const unacknowledged = await post({})
	expect(unacknowledged.status).toBe(409)
	expect(unacknowledged.payload).toMatchObject({
		ok: false,
		requiresAcknowledgement: true,
	})
	expect(mockModule.installCommunityListing).not.toHaveBeenCalled()

	// `@kody/*` listings are ordinary community packages from the `@kody` org.
	mockModule.getCommunityListingById.mockReturnValue(
		Effect.succeed(listing('listing-kody', '@kody/notion-mcp')),
	)
	const kodyOrgListing = await post({})
	expect(kodyOrgListing.status).toBe(409)
	expect(kodyOrgListing.payload).toMatchObject({
		ok: false,
		requiresAcknowledgement: true,
	})
	expect(mockModule.installCommunityListing).not.toHaveBeenCalled()

	mockModule.getCommunityListingById.mockReturnValue(
		Effect.succeed(listing('listing-1', '@someone/demo')),
	)
	expect((await post({ acknowledged: 'yes' })).status).toBe(400)
	expect(mockModule.installCommunityListing).not.toHaveBeenCalled()

	mockModule.installCommunityListing.mockReturnValue(
		Effect.succeed(installed('demo')),
	)
	const success = await post()
	expect(success.status).toBe(200)
	expect(success.payload).toMatchObject({
		ok: true,
		status: 'installed',
		packageId: 'package-1',
		sourceId: 'source-1',
		targetName: '@userb/demo',
		agentPrompt: expect.stringContaining('@userb/demo'),
		leftoverOriginReferences: [],
	})
	expect(success.payload.agentPrompt).not.toContain('still names')
	expect(mockModule.installCommunityListing).toHaveBeenCalledWith(
		expect.objectContaining({
			env,
			userId: personalOwnerId,
			userEmail: 'userb@example.com',
			expectedPackageScope: 'userb',
			listingId: 'listing-1',
			// The acknowledgement is bound to the commit the listing pinned
			// when the handler checked acknowledgement.
			expectedPinnedCommit: 'commit-1',
			// cloudflare:workers waitUntil — defers search-index projection work
			// off the install response critical path.
			waitUntil: expect.any(Function),
		}),
	)

	const leftover = {
		file: 'src/events/normalize.ts',
		line: 12,
		snippet: String.raw`const scope = '\u0040usera/demo'`,
	}
	const leftoverPromptLine =
		'still names the package it was forked from on these lines: src/events/normalize.ts:12. Review each one and change it to "@userb/demo"'
	mockModule.installCommunityListing.mockReturnValue(
		Effect.succeed(
			installed('demo', {
				status: 'adaptation_required',
				failedChecks: [{ kind: 'bundle', ok: false, message: 'unresolved' }],
				crossScopeReferences: [
					{ file: 'src/index.ts', specifier: 'kody:@usera/' },
				],
				leftoverOriginReferences: [leftover],
			}),
		),
	)
	const adaptation = await post()
	expect(adaptation.status).toBe(200)
	expect(adaptation.payload).toMatchObject({
		ok: true,
		status: 'adaptation_required',
		sourceId: 'source-1',
		failedChecks: [{ kind: 'bundle', message: 'unresolved' }],
		agentPrompt: expect.stringContaining('source-1'),
		leftoverOriginReferences: [leftover],
	})
	expect(adaptation.payload.agentPrompt).toContain(leftoverPromptLine)

	mockModule.installCommunityListing.mockReturnValue(
		Effect.succeed(installed('demo', { leftoverOriginReferences: [leftover] })),
	)
	const installedWithLeftover = await post()
	expect(installedWithLeftover.payload).toMatchObject({
		status: 'installed',
		leftoverOriginReferences: [leftover],
		agentPrompt: expect.stringContaining(leftoverPromptLine),
	})

	mockModule.installCommunityListing.mockReturnValue(
		Effect.fail(
			new CommunityActionError(
				'You already have a saved package named "demo". Pass a different package name leaf to fork this listing.',
			),
		) as never,
	)
	const userFacingError = await post()
	expect(userFacingError.status).toBe(400)
	expect(userFacingError.payload).toMatchObject({
		ok: false,
		error: expect.stringContaining('already have a saved package'),
	})

	consoleError.mockImplementation(() => {})
	mockModule.installCommunityListing.mockReturnValue(
		Effect.fail(new Error('artifacts unavailable')) as never,
	)
	expect(await post()).toEqual({
		status: 500,
		payload: {
			ok: false,
			error: 'Internal error. Retry later or report it if it persists.',
		},
	})
	expect(consoleError).toHaveBeenCalled()

	const artifactsClone = Object.assign(
		new Error('HTTP Error: 500 Internal Server Error'),
		{
			code: 'HttpError',
			name: 'HttpError',
			data: {
				statusCode: 500,
				statusMessage: 'Internal Server Error',
				response: '',
			},
		},
	)
	mockModule.installCommunityListing.mockReturnValue(
		Effect.fail(
			new Error(
				'Artifacts git clone failed for https://example.test/repo.git: HTTP Error: 500 Internal Server Error',
				{ cause: artifactsClone },
			),
		) as never,
	)
	expect(await post()).toEqual({
		status: 503,
		payload: {
			ok: false,
			error: expect.stringMatching(
				/^The package source could not be read after retries \(HTTP 5xx\)\. Report id: /,
			),
		},
	})

	mockModule.installCommunityListing.mockReturnValue(
		Effect.fail(new Error(durableObjectIsolateMemoryResetMessage)) as never,
	)
	expect(await post()).toEqual({
		status: 503,
		payload: {
			ok: false,
			error: expect.stringMatching(/too large to finish forking/),
		},
	})
	expect(consoleError).toHaveBeenCalledWith(
		'Community install failed:',
		expect.objectContaining({
			error: expect.stringMatching(/memory limit/),
			userMessage: expect.stringMatching(/too large to finish forking/),
		}),
	)
})

test('community install uses the personal org despite a leftover team cookie or explicit URL org', async () => {
	const personalOrgId = ownerIdFromStored('org-personal-user-b')
	mockModule.readAuthenticatedAppUser.mockReturnValue(
		Effect.succeed({
			email: 'userb@example.com',
			mcpUser: {
				userId: personIdFromStored('stable-user-b'),
				personalOrgId,
				email: 'userb@example.com',
			},
		}),
	)
	mockModule.getPackageScopeByUserId.mockReturnValue(Effect.succeed('userb'))
	mockModule.getCommunityListingById.mockReturnValue(
		Effect.succeed(listing('listing-1', '@someone/demo')),
	)
	mockModule.installCommunityListing.mockReturnValue(
		Effect.succeed(installed('demo')),
	)
	const result = await runEdge(
		installWebsiteCommunityPackage({
			env,
			user: await mockModule.readAuthenticatedAppUser(),
			request: new Request('https://example.com/_serverFn/install?org=acme', {
				method: 'POST',
				headers: { Cookie: 'kody_last_org=acme' },
			}),
			listingId: 'listing-1',
			body: { acknowledged: true },
		}),
	)
	expect(result.status).toBe(200)
	expect(mockModule.getPackageScopeByUserId).toHaveBeenCalledWith(
		env.APP_DB,
		personalOrgId,
	)
	expect(mockModule.installCommunityListing).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: personalOrgId,
			expectedPackageScope: 'userb',
		}),
	)
})

describe('community install `org` param', () => {
	const personalOrgId = ownerIdFromStored('org-personal-user-b')
	const teamOrgId = ownerIdFromStored('org-example-team')
	const teamBinding = {
		org: { id: teamOrgId, slug: 'example-team' },
		role: 'member',
	}

	async function installInto(body: Record<string, unknown>) {
		mockModule.readAuthenticatedAppUser.mockReturnValue(
			Effect.succeed({
				email: 'userb@example.com',
				mcpUser: {
					userId: personIdFromStored('stable-user-b'),
					personalOrgId,
					email: 'userb@example.com',
				},
			}),
		)
		mockModule.getPackageScopeByUserId.mockImplementation(
			(_db: unknown, ownerId: unknown) =>
				Effect.tryPromise({
					try: async () => (ownerId === teamOrgId ? 'example-team' : 'userb'),
					catch: (error) => error as never,
				}),
		)
		mockModule.getCommunityListingById.mockReturnValue(
			Effect.succeed(listing('listing-1', '@someone/demo')),
		)
		mockModule.installCommunityListing.mockReset()
		mockModule.installCommunityListing.mockReturnValue(
			Effect.succeed(installed('demo')),
		)
		return runEdge(
			installWebsiteCommunityPackage({
				env,
				user: await mockModule.readAuthenticatedAppUser(),
				request: new Request(
					'https://example.com/community/listing-1/install.json',
					{ method: 'POST' },
				),
				listingId: 'listing-1',
				body: { acknowledged: true, ...body },
			}),
		)
	}

	test('an org where the viewer may create packages receives the fork', async () => {
		mockModule.loadOrgBindingForSlug.mockReturnValue(
			Effect.succeed(teamBinding),
		)
		mockModule.authorizePackageCreate.mockReturnValue(Effect.succeed(undefined))
		const result = await installInto({ org: '@Example-Team' })
		expect(result.status).toBe(200)
		expect(mockModule.loadOrgBindingForSlug).toHaveBeenCalledWith(
			env.APP_DB,
			personIdFromStored('stable-user-b'),
			'example-team',
		)
		expect(mockModule.authorizePackageCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				request: { orgBinding: teamBinding },
			}),
		)
		expect(mockModule.installCommunityListing).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: teamOrgId,
				followerOrgId: teamOrgId,
				expectedPackageScope: 'example-team',
			}),
		)
	})

	test('an org without package:create is rejected before any fork', async () => {
		mockModule.loadOrgBindingForSlug.mockReturnValue(
			Effect.succeed(teamBinding),
		)
		mockModule.authorizePackageCreate.mockReturnValue(
			Effect.fail(
				new AuthorizationError({
					code: 'missing_permission',
					permission: 'package:create',
					orgId: teamOrgId,
					resource: null,
					message: 'Not allowed.',
				}),
			) as never,
		)
		const result = await installInto({ org: 'example-team' })
		expect(result.status).toBe(403)
		expect(result.data).toEqual({
			ok: false,
			error: 'You do not have permission to create packages in @example-team.',
		})
		expect(mockModule.installCommunityListing).not.toHaveBeenCalled()
	})

	test('an org the viewer cannot see reads as not found', async () => {
		mockModule.loadOrgBindingForSlug.mockReturnValue(Effect.succeed(null))
		const result = await installInto({ org: 'missing-team' })
		expect(result.status).toBe(404)
		expect(result.data).toEqual({
			ok: false,
			error: 'Organization @missing-team was not found.',
		})
		expect(mockModule.installCommunityListing).not.toHaveBeenCalled()
	})

	test('omitting org keeps the personal org without an org lookup', async () => {
		mockModule.loadOrgBindingForSlug.mockReset()
		mockModule.authorizePackageCreate.mockReset()
		const result = await installInto({})
		expect(result.status).toBe(200)
		expect(mockModule.loadOrgBindingForSlug).not.toHaveBeenCalled()
		expect(mockModule.installCommunityListing).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: personalOrgId,
				expectedPackageScope: 'userb',
			}),
		)
	})
})
