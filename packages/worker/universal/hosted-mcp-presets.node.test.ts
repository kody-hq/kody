import { expect, test } from 'vitest'
import {
	hostedMcpPermissionKey,
	hostedMcpSetupHref,
	readAddServerPrefill,
	resolveHostedMcpSetup,
} from './hosted-mcp-presets.ts'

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
const saved = {
	id: 'saved',
	name: 'sales',
	oauthScopes: null,
	allowedTools: null,
	url: preset.url,
	hostedListing: preset.name,
}

test('comparing permission sets preserves the order shown at consent', () => {
	const shown = Object.freeze(['visits:read', 'sites:read'])
	expect(hostedMcpPermissionKey(shown)).toBe('sites:read visits:read')
	expect(shown).toEqual(['visits:read', 'sites:read'])
	expect(hostedMcpPermissionKey()).toBe('')
})

test('server setup reads only the name and exact trimmed URL from the link', () => {
	const url = 'https://mcp.example.com/custom?view=1&mode=2'
	const params = new URLSearchParams({
		name: ' my-server ',
		url: ' ' + url + ' ',
		revision: '4',
	})
	expect(readAddServerPrefill('/account/mcp-servers/new?' + params)).toEqual({
		name: 'my-server',
		url,
	})
	expect(readAddServerPrefill('/account/mcp-servers/new')).toEqual({
		name: '',
		url: '',
	})
})

test('a directory link retains its revision and never trusts a changed or ambiguous listing', () => {
	const href = hostedMcpSetupHref('my-team', preset)
	const prefill = readAddServerPrefill(href)
	expect(prefill).toEqual({
		name: preset.name,
		url: preset.url,
		listingRevision: 2,
	})
	expect(resolveHostedMcpSetup(prefill, preset, [])?.preset).toBe(preset)
	expect(
		resolveHostedMcpSetup(prefill, { ...preset, revision: 3 }, []),
	).toBeUndefined()
	expect(resolveHostedMcpSetup(prefill, null, [])).toBeUndefined()
	for (const suffix of [
		'',
		'02',
		'0',
		'2.0',
		'9007199254740993',
		'2&listing=2',
		'2&name=x',
		'2&url=other',
	]) {
		const bad = readAddServerPrefill(
			href.replace(/listing=2$/, 'listing=' + suffix),
		)
		expect(bad.listingRevision).toBe(0)
		expect(resolveHostedMcpSetup(bad, preset, [])).toBeUndefined()
	}
})

test.each([preset])(
	'$label setup only recognizes its exact name and URL',
	({ name, url }) => {
		expect(resolveHostedMcpSetup({ name, url }, null, [])).toBeUndefined()
		expect(resolveHostedMcpSetup({ name, url }, preset, [])).toMatchObject({
			preset: { name, url },
			existingId: null,
			alternateName: undefined,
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

test('an exact tool choice never reuses a broader, narrower, corrupt or different connection', () => {
	const choice = { ...preset, allowedTools: ['get_item', 'list_items'] }
	for (const allowedTools of [
		undefined,
		[],
		['list_items'],
		['get_item', 'list_items', 'delete'],
		['get_item', 'LIST_ITEMS'],
	]) {
		const item = { ...saved, allowedTools }
		expect(resolveHostedMcpSetup(choice, choice, [item])?.existingId).toBeNull()
	}
	const match = { ...saved, allowedTools: choice.allowedTools.toReversed() }
	expect(
		resolveHostedMcpSetup(choice, choice, [saved, match])?.existingId,
	).toBe(saved.id)
	expect(
		resolveHostedMcpSetup(preset, preset, [
			match,
			{ ...saved, allowedTools: [] },
		])?.existingId,
	).toBeNull()
})

test('a limited listing never opens a broader connection or loses permissions to a name conflict', () => {
	const request = { ...preset, oauthScopes: ['lists:read'] }
	const broad = {
		...saved,
		name: request.name,
		oauthScopes: { requested: ['lists:read', 'publish'] },
	}
	const taken = { ...custom, name: request.name + '-2' }
	expect(resolveHostedMcpSetup(request, request, [broad, taken])).toMatchObject(
		{ alternateName: 'checklists-3', existingId: null },
	)
	expect(resolveHostedMcpSetup(request, request, [saved])).toMatchObject({
		existingId: null,
		alternateName: undefined,
	})
	const limited = {
		...saved,
		id: 'precise',
		oauthScopes: { requested: ['lists:read'] },
	}
	expect(
		resolveHostedMcpSetup(request, request, [broad, taken, limited])
			?.existingId,
	).toBe('precise')
	const long = { ...request, name: 'a'.repeat(64) }
	expect(
		resolveHostedMcpSetup(long, long, [{ ...broad, name: long.name }])
			?.alternateName,
	).toBe('a'.repeat(62) + '-2')
})

test('a combined choice requires both complete reports on the same connection', () => {
	const choice = {
		...preset,
		allowedTools: ['get', 'list'],
		oauthScopes: ['view', 'profile'],
	}
	const match = {
		...saved,
		allowedTools: ['list', 'get'],
		oauthScopes: { requested: ['profile', 'view'] },
	}
	for (const unknown of [null, undefined, { requested: [] }]) {
		const missingScopes = { ...match, oauthScopes: unknown }
		const missingTools = { ...match, allowedTools: undefined }
		expect(
			resolveHostedMcpSetup(choice, choice, [missingScopes, missingTools])
				?.existingId,
		).toBeNull()
	}
	expect(resolveHostedMcpSetup(choice, choice, [match])?.existingId).toBe(
		match.id,
	)
	expect(
		resolveHostedMcpSetup(preset, preset, [
			{ ...saved, oauthScopes: { requested: [] } },
		])?.existingId,
	).toBeNull()
})

test('the same address can serve several products and permission sets', () => {
	const tasks = { ...preset, oauthScopes: ['tasks:read', 'identity'] }
	const limited = {
		...saved,
		hostedListing: tasks.name,
		oauthScopes: { requested: ['identity', 'tasks:read'] },
	}
	const other = { ...limited, hostedListing: 'documents', id: 'docs' }
	const defaults = { ...saved, id: 'default', hostedListing: preset.name }
	expect(
		resolveHostedMcpSetup(tasks, tasks, [other, defaults, limited])?.existingId,
	).toBe(limited.id)
	expect(
		resolveHostedMcpSetup(tasks, tasks, [other, defaults])?.existingId,
	).toBeNull()
	expect(
		resolveHostedMcpSetup(preset, preset, [limited, defaults])?.existingId,
	).toBe(defaults.id)
	expect(
		resolveHostedMcpSetup(preset, preset, [
			{ ...defaults, hostedListing: 'other' },
		])?.existingId,
	).toBeNull()
	expect(
		resolveHostedMcpSetup(tasks, tasks, [
			{ ...limited, oauthScopes: { requested: ['identity', 'TASKS:read'] } },
		])?.existingId,
	).toBeNull()
})

test('a custom server cannot stand in for a reviewed provider at the same address', () => {
	const unlabeled = {
		id: 'mine',
		name: preset.name,
		url: preset.url,
		provider: preset.name,
		allowedTools: null,
	}
	const request = { ...preset, oauthScopes: ['lists:read'] }
	const matching = {
		...unlabeled,
		oauthScopes: { requested: request.oauthScopes },
	}
	for (const hostedListing of [undefined, 'another-product']) {
		expect(
			resolveHostedMcpSetup(preset, preset, [{ ...unlabeled, hostedListing }]),
		).toMatchObject({ existingId: null, alternateName: 'checklists-2' })
		expect(
			resolveHostedMcpSetup(request, request, [{ ...matching, hostedListing }]),
		).toMatchObject({ existingId: null, alternateName: 'checklists-2' })
	}
	const reviewed = {
		...matching,
		id: 'official',
		name: 'alias',
		hostedListing: preset.name,
		provider: 'other',
	}
	expect(
		resolveHostedMcpSetup(request, request, [matching, reviewed])?.existingId,
	).toBe('official')
	expect(
		resolveHostedMcpSetup(preset, preset, [reviewed])?.existingId,
	).toBeNull()
})

test('open an existing endpoint even under a different name and never replace a custom server', () => {
	expect(resolveHostedMcpSetup(preset, preset, [custom, saved])).toEqual({
		preset,
		existingId: saved.id,
		alternateName: undefined,
	})
	expect(resolveHostedMcpSetup(preset, preset, [custom])).toEqual({
		preset,
		existingId: null,
		alternateName: 'checklists-2',
	})
	expect(
		resolveHostedMcpSetup(preset, preset, [{ ...saved, name: preset.name }]),
	).toEqual({
		preset,
		existingId: saved.id,
		alternateName: undefined,
	})
})

test('unavailable permissions never prove a hosted server is unrestricted', () => {
	const identified = { ...saved, name: preset.name }
	for (const missing of [
		{ oauthScopes: undefined, allowedTools: null },
		{ oauthScopes: null, allowedTools: undefined },
		{ oauthScopes: null, allowedTools: ['list'] },
		{ oauthScopes: { requested: ['lists:read'] }, allowedTools: null },
		{ oauthScopes: undefined, allowedTools: undefined },
	]) {
		expect(
			resolveHostedMcpSetup(preset, preset, [{ ...identified, ...missing }]),
		).toMatchObject({
			existingId: null,
			alternateName: 'checklists-2',
		})
	}
	expect(
		resolveHostedMcpSetup(preset, preset, [
			{ ...identified, oauthScopes: null, allowedTools: null },
		])?.existingId,
	).toBe(saved.id)
})

test('reuse compares the exact set of scopes without changing the reviewed order', () => {
	const request = { ...preset, oauthScopes: ['profile:read', 'lists:read'] }
	const existingId = (requested: Array<string>) =>
		resolveHostedMcpSetup(request, request, [
			{ ...saved, oauthScopes: { requested } },
		])?.existingId
	const reordered = ['lists:read', 'profile:read']
	expect(existingId(reordered)).toBe(saved.id)
	expect(reordered).toEqual(['lists:read', 'profile:read'])
	expect(request.oauthScopes).toEqual(['profile:read', 'lists:read'])
	for (const change of [
		[],
		['lists:read'],
		['lists:read', 'PROFILE:READ'],
		['lists:read', 'lists:read'],
		['lists:read profile:read'],
		[...reordered, 'write'],
	]) {
		expect(existingId(change)).toBeNull()
	}
})

test('the workspace suggestion reserves OAuth names and hidden aliases without revealing them', () => {
	const suggested = { ...preset, suggestedName: 'checklists-4' }
	expect(resolveHostedMcpSetup(preset, suggested, [])).toMatchObject({
		existingId: null,
		alternateName: 'checklists-4',
	})
	expect(
		resolveHostedMcpSetup(preset, suggested, [
			{ ...saved, oauthScopes: null, allowedTools: null },
		]),
	).toMatchObject({
		existingId: saved.id,
		alternateName: undefined,
	})
})

test('a failed status refresh cannot reuse a previously matching server', () => {
	const request = { ...preset, oauthScopes: ['lists:read'] }
	const current = {
		...saved,
		name: preset.name,
		oauthScopes: { requested: request.oauthScopes },
	}
	expect(resolveHostedMcpSetup(request, request, [current])?.existingId).toBe(
		saved.id,
	)
	expect(
		resolveHostedMcpSetup(request, request, [current], {
			statusUnavailable: true,
		}),
	).toMatchObject({ existingId: null, alternateName: 'checklists-2' })
	expect(
		resolveHostedMcpSetup(preset, preset, [saved], { statusUnavailable: true })
			?.existingId,
	).toBeNull()
})
