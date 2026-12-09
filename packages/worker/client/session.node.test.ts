import { expect, test } from 'vitest'
import { parseSessionInfo } from './session.ts'

test('parseSessionInfo keeps guest state without carrying a claim URL', () => {
	const guest = {
		phase: 'hold',
		fullAccessUntil: '2026-12-09T06:00:00Z',
		deleteAt: '2026-12-16T06:00:00Z',
	}
	for (const input of [guest, { ...guest, claimUrl: '/claim/legacy' }]) {
		expect(
			parseSessionInfo({
				ok: true,
				session: { email: 'guest@example.com', guest: input },
			})?.guest,
		).toEqual(guest)
	}
})

test('parseSessionInfo keeps organization photos the chooser draws', async () => {
	const payload = {
		ok: true,
		session: {
			email: 'ada@example.com',
			username: 'ada',
			avatarUrl: ' /profiles/ada/avatar/person.png ',
			organizations: [
				{
					slug: 'ada',
					displayName: 'Ada',
					role: 'owner',
					personal: true,
					avatarUrl: null,
				},
				{
					slug: 'acme',
					displayName: 'Acme',
					role: 'owner',
					personal: false,
					avatarUrl: ' /orgs/acme/avatar/hash.png ',
				},
				{
					slug: 'blank',
					displayName: null,
					role: 'member',
					personal: false,
					avatarUrl: '   ',
				},
				{
					slug: ' ',
					displayName: 'Skipped',
					role: 'owner',
					personal: false,
					avatarUrl: '/orgs/skipped/avatar/x.png',
				},
			],
		},
	}
	const session = parseSessionInfo(payload)
	expect(session?.avatarUrl).toBe('/profiles/ada/avatar/person.png')
	expect(session?.organizations).toEqual([
		{
			slug: 'ada',
			displayName: 'Ada',
			role: 'owner',
			personal: true,
			avatarUrl: null,
		},
		{
			slug: 'acme',
			displayName: 'Acme',
			role: 'owner',
			personal: false,
			avatarUrl: '/orgs/acme/avatar/hash.png',
		},
		{
			slug: 'blank',
			displayName: null,
			role: 'member',
			personal: false,
			avatarUrl: null,
		},
	])
})
