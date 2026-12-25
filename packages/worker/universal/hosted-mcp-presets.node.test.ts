import { expect, test } from 'vitest'
import { resolveHostedMcpSetup } from './hosted-mcp-presets.ts'

const preset = {
	name: 'checklists',
	label: 'Checklists',
	url: 'https://mcp.example.com/checklists',
	description: 'Choose the lists to read.',
	revision: 2,
}
const custom = {
	id: 'other',
	name: preset.name,
	url: 'https://other.example/v1',
}
const saved = { id: 'saved', name: 'sales', url: preset.url }

test.each([preset])(
	'$label setup only recognizes its exact name and URL',
	({ name, url }) => {
		expect(resolveHostedMcpSetup({ name, url }, null, [])).toBeUndefined()
		expect(resolveHostedMcpSetup({ name, url }, preset, [])).toMatchObject({
			preset: { name, url },
			existingId: null,
			nameTaken: false,
		})
		expect(
			resolveHostedMcpSetup({ name: 'custom', url }, preset, []),
		).toBeUndefined()
		expect(
			resolveHostedMcpSetup({ name, url: url + '?another=1' }, preset, []),
		).toBeUndefined()
		expect(
			resolveHostedMcpSetup(
				{ name, url: new URL('/other', url).href },
				preset,
				[],
			),
		).toBeUndefined()
	},
)

test('open an existing endpoint even under a different name and never replace a custom server', () => {
	expect(resolveHostedMcpSetup(preset, preset, [custom, saved])).toEqual({
		preset,
		existingId: saved.id,
		nameTaken: false,
	})
	expect(resolveHostedMcpSetup(preset, preset, [custom])).toEqual({
		preset,
		existingId: null,
		nameTaken: true,
	})
	expect(
		resolveHostedMcpSetup(preset, preset, [{ ...saved, name: preset.name }]),
	).toEqual({
		preset,
		existingId: saved.id,
		nameTaken: false,
	})
})
