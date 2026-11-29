import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test, vi } from 'vitest'
const state = vi.hoisted(() => ({
	lookup: vi.fn<(...args: Array<any>) => any>(() => Effect.succeed(undefined)),
	restore: vi.fn<(...args: Array<any>) => any>(() => Effect.succeed(undefined)),
	create: vi.fn<(...args: Array<any>) => any>(() => Effect.succeed(undefined)),
}))
vi.mock('#worker/orgs/soft-delete.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	loadRestorableOrganizationBySlugForPerson: state.lookup,
	restoreOrg: state.restore,
}))
vi.mock('#worker/orgs/create-organization.ts', () => ({
	createOrganization: state.create,
}))
vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	authorize: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))
vi.mock('#worker/orgs/org-audit.ts', () => ({
	orgAuditWriterFromRequest: () => ({}),
}))
import {
	restoreWebsiteOrganization,
	createWebsiteOrganization,
} from './account-organizations.ts'
const env = { APP_DB: {} } as Env
const user = {
	username: 'owner',
	mcpUser: { userId: 'actor-owner' },
	request: {},
} as unknown as Parameters<typeof restoreWebsiteOrganization>[0]['user']
test('website restore resolves a reserved handle against the signed-in Owner before restoring that org', async () => {
	state.lookup.mockReturnValueOnce(Effect.succeed(null))
	await expect(
		runEdge(restoreWebsiteOrganization({ env, user, orgSlug: 'private-team' })),
	).rejects.toThrow('not available to restore')
	expect(state.restore).not.toHaveBeenCalled()
	state.lookup.mockReturnValueOnce(
		Effect.succeed({
			orgId: 'deleted-team',
			slug: 'reserved-team',
		}),
	)
	expect(
		await runEdge(
			restoreWebsiteOrganization({ env, user, orgSlug: 'Reserved-Team' }),
		),
	).toEqual({ slug: 'reserved-team' })
	expect(state.lookup).toHaveBeenLastCalledWith({
		db: env.APP_DB,
		actorUserId: 'actor-owner',
		slug: 'reserved-team',
	})
	expect(state.restore).toHaveBeenLastCalledWith({
		env,
		orgId: 'deleted-team',
		actorUserId: 'actor-owner',
		actorUsername: 'owner',
	})
})
test('restore races fail safely and creation offers restore only for an authorized reserved handle', async () => {
	state.lookup.mockReturnValueOnce(
		Effect.succeed({
			orgId: 'deleted-team',
			slug: 'reserved-team',
		}),
	)
	state.restore.mockReturnValueOnce(
		Effect.fail(new Error('org_restore_race')) as never,
	)
	await expect(
		runEdge(
			restoreWebsiteOrganization({ env, user, orgSlug: 'reserved-team' }),
		),
	).rejects.toThrow('already restored')
	state.create.mockReturnValueOnce(
		Effect.succeed({
			ok: false,
			error: 'Restore this organization instead.',
			restorableSlug: 'reserved-team',
		}),
	)
	expect(
		await runEdge(
			createWebsiteOrganization({
				env,
				user,
				slug: 'reserved-team',
				displayName: 'Team',
			}),
		),
	).toEqual({
		ok: false,
		error: 'Restore this organization instead.',
		restorableSlug: 'reserved-team',
	})
	state.create.mockReturnValueOnce(
		Effect.succeed({
			ok: false,
			error: 'That name is taken.',
		}),
	)
	await expect(
		runEdge(
			createWebsiteOrganization({
				env,
				user,
				slug: 'other-team',
				displayName: 'Team',
			}),
		),
	).rejects.toThrow('That name is taken.')
})
