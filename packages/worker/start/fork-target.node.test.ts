import { expect, test, vi } from 'vitest'
import { forkOrgForSlug, pressFork } from './fork-target.ts'

const personal = { slug: 'jane', displayName: null, personal: true }
const team = { slug: 'acme', displayName: null, personal: false }

function setup(currentOrg: string | null, owners = [personal]) {
	return {
		currentOrg,
		loadOwners: async () => owners,
		fork: vi.fn(),
		choose: vi.fn(),
	}
}

test('a different browser account must confirm before forking into its only workspace', async () => {
	const input = setup('acme')
	await pressFork(input)
	expect(input.fork).not.toHaveBeenCalled()
	expect(input.choose).toHaveBeenCalledWith({
		owners: [personal],
		selected: 'jane',
		unavailableOrg: 'acme',
	})
})

test('a matching single destination or an unscoped personal fork stays one click', async () => {
	for (const input of [setup(null), setup('jane'), setup('ACME', [team])]) {
		await pressFork(input)
		expect(input.choose).not.toHaveBeenCalled()
		expect(input.fork).toHaveBeenCalledWith(
			input.currentOrg === 'ACME' ? 'acme' : null,
		)
	}
})

test('the chooser preselects the requested team when available', async () => {
	const input = setup('acme', [personal, team])
	await pressFork(input)
	expect(input.fork).not.toHaveBeenCalled()
	expect(input.choose).toHaveBeenCalledWith({
		owners: [personal, team],
		selected: 'acme',
	})
})

test('missing destinations never become an implicit personal fork', async () => {
	const input = setup('acme', [])
	await expect(pressFork(input)).rejects.toThrow('No workspace')
	expect(input.fork).not.toHaveBeenCalled()
	expect(() => forkOrgForSlug([personal], 'acme')).toThrow(
		'Choose an available workspace',
	)
})
