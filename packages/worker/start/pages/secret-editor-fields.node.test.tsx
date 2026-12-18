import { expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { defaultFillPlacementDraft } from '#universal/credential-fill-placement.ts'
import { SecretEditorFields } from './secret-editor-fields.tsx'

function renderFields(
	overrides: Partial<Parameters<typeof SecretEditorFields>[0]> = {},
) {
	return renderToStaticMarkup(
		<SecretEditorFields
			sitesBoundToValue={false}
			description=""
			onDescriptionChange={() => {}}
			expiresAt=""
			onExpiresAtChange={() => {}}
			value=""
			valueRequired={false}
			onValueChange={() => {}}
			showSecretValue={false}
			onToggleShowSecretValue={() => {}}
			allowedHosts={['api.example.com', '', 'hooks.example.com']}
			onUpdateAllowedHost={() => {}}
			onAddAllowedHost={() => {}}
			onRemoveAllowedHost={() => {}}
			fillPlacement={defaultFillPlacementDraft()}
			onFillPlacementChange={() => {}}
			allowedHostsListName="allowed-hosts"
			{...overrides}
		/>,
	)
}

test('three-row allowed-hosts form gives each input a distinct persistent label and each remove button row context', () => {
	const html = renderFields()

	const labels = Array.from(
		html.matchAll(/<label for="([^"]+)"[^>]*>(Allowed host \d+)<\/label>/g),
		(match) => ({ id: match[1]!, text: match[2]! }),
	)
	expect(labels.map((label) => label.text)).toEqual([
		'Allowed host 1',
		'Allowed host 2',
		'Allowed host 3',
	])
	expect(new Set(labels.map((label) => label.id)).size).toBe(3)
	for (const label of labels) {
		expect(html).toContain(`id="${label.id}"`)
	}

	expect(html).toContain('aria-label="Remove allowed host 1"')
	expect(html).toContain('aria-label="Remove allowed host 2"')
	expect(html).toContain('aria-label="Remove allowed host 3"')

	const compact = renderFields({ compact: true })
	expect(compact).toContain('Allowed site 1')
	expect(compact).toContain('aria-label="Remove allowed site 2"')
})

test('row hints describe only the affected entry and preserve accepted duplicates', () => {
	const html = renderFields({
		allowedHosts: ['api.example.com', 'not a host', 'https://API.EXAMPLE.COM'],
	})
	const inputs = html.match(/<input[^>]+data-allowed-host-input[^>]+>/g) ?? []
	expect(inputs).toHaveLength(3)
	expect(inputs[0]).not.toContain('aria-invalid')
	expect(inputs[2]).not.toContain('aria-invalid')
	expect(inputs[1]).toContain('aria-invalid="true"')
	const description =
		inputs[1]?.match(/aria-describedby="([^"]+)"/)?.[1]?.split(' ') ?? []
	expect(description).toHaveLength(2)
	for (const id of description) expect(html).toContain(`id="${id}"`)
})
