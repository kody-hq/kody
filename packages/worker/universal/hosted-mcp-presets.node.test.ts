import { expect, test } from 'vitest'
import {
	hostedMcpPresets,
	resolveHostedMcpSetup,
} from './hosted-mcp-presets.ts'

const preset = hostedMcpPresets.trello
const custom = {
	id: 'other',
	name: preset.name,
	url: 'https://other.example/v1',
}
const saved = { id: 'saved', name: 'sales', url: preset.url }

test.each(Object.values(hostedMcpPresets))(
	'$label setup only recognizes its exact name and URL',
	({ name, url }) => {
		expect(resolveHostedMcpSetup({ name, url }, [])).toMatchObject({
			preset: { name, url },
			existingId: null,
			nameTaken: false,
		})
		expect(resolveHostedMcpSetup({ name: 'custom', url }, [])).toBeUndefined()
		expect(
			resolveHostedMcpSetup({ name, url: url + '?another=1' }, []),
		).toBeUndefined()
		expect(
			resolveHostedMcpSetup({ name, url: new URL('/other', url).href }, []),
		).toBeUndefined()
	},
)

test('open an existing endpoint even under a different name and never replace a custom server', () => {
	expect(resolveHostedMcpSetup(preset, [custom, saved])).toEqual({
		preset,
		existingId: saved.id,
		nameTaken: false,
	})
	expect(resolveHostedMcpSetup(preset, [custom])).toEqual({
		preset,
		existingId: null,
		nameTaken: true,
	})
	expect(
		resolveHostedMcpSetup(preset, [{ ...saved, name: preset.name }]),
	).toEqual({
		preset,
		existingId: saved.id,
		nameTaken: false,
	})
})
