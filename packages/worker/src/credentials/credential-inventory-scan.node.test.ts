import { expect, test } from 'vitest'
import {
	isVaultCredentialUsePlacement,
	scanPackageCredentials,
} from './credential-inventory-scan.ts'

test('publish fingerprints exclude manifest descriptions but retain JSON request data', async () => {
	const executableSites = new Map<string, number>()
	await scanPackageCredentials({
		files: {
			'package.json': JSON.stringify({
				description: 'Example {{secret:TOP}}',
				kody: { description: 'Example {{secret:KODY}}' },
			}),
			'request.json': JSON.stringify({ authorization: '{{secret:LIVE}}' }),
		},
		slots: undefined,
		executableSites,
	})
	expect([...executableSites.keys()].map((key) => JSON.parse(key)[0])).toEqual([
		'request.json',
	])
})

test.each([
	['global fetch', 'fetch', 'headers', '', 0],
	['member fetch', 'client.fetch', 'headers', '', 1],
	['shadowed fetch', 'fetch', 'headers', 'fetch', 1],
	['mis-cased RequestInit key', 'fetch', 'Headers', '', 1],
])(
	'publish fingerprints honor literal opt-out only for valid global fetch: %s',
	async (_case, callee, key, param, count) => {
		const executableSites = new Map<string, number>()
		await scanPackageCredentials({
			files: {
				'index.ts': `export const run = (${param}) => ${callee}('https://example.com', { ${key}: { "X-Kody-Secret-Resolution": "off" }, body: "{{secret:LIVE}}" })`,
			},
			slots: undefined,
			executableSites,
		})
		expect(executableSites.size).toBe(count)
	},
)

function other(
	context: string,
	key: string | null = null,
	callee: string | null = null,
) {
	return { type: 'other', context, key, callee }
}

async function placementsByName(source: string) {
	const result = await scan(source)
	const byName: Record<string, Array<unknown>> = {}
	for (const ref of result.references) {
		;(byName[ref.name] ??= []).push(ref.placement)
	}
	return byName
}

async function scan(
	source: string,
	slots?: Parameters<typeof scanPackageCredentials>[0]['slots'],
) {
	return await scanPackageCredentials({ files: { 'index.ts': source }, slots })
}

test('angle-bracket example vault references are not counted as placeholders', async () => {
	const result = await scan(`
		export function status() {
			return { example: '{{secret/bwvault:i/<item-uuid>/<field>}}' }
		}
		export const help = 'Use {{secret/<provider>:<ref>}} in fetch.'
	`)
	expect(result.placeholders.vault).toBe(0)
	expect(result.vaultPlacements).toEqual([])
})

test('concrete vault refs in status display fields are not credential-use placements', async () => {
	const result = await scan(`
		export function status() {
			return {
				example: '{{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}',
				help: '{{secret/bitwarden:i/00000000-0000-4000-8000-000000000000/value}}',
			}
		}
	`)
	expect(result.placeholders.vault).toBe(2)
	expect(result.vaultPlacements).toEqual([
		other('display', 'example'),
		other('display', 'help'),
	])
})

test('URL-shaped and nested-header vault examples under status() stay display-only', async () => {
	const result = await scan(`
		export function status() {
			return {
				example: 'https://api.example.com/v1?token={{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}',
				help: {
					headers: {
						Authorization: 'Bearer {{secret/bitwarden:i/00000000-0000-4000-8000-000000000000/value}}',
					},
				},
			}
		}
	`)
	expect(result.placeholders.vault).toBe(2)
	expect(result.vaultPlacements).toEqual([
		other('display', 'example'),
		other('display', 'help'),
	])
})

test('assigned status arrow returns stay display-only for vault examples', async () => {
	const result = await scan(`
		export const status = () => ({
			example: 'https://api.example.com/?t={{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}',
		})
	`)
	expect(result.vaultPlacements).toEqual([other('display', 'example')])

	const directReturn = await scan(`
		export const status = () =>
			'https://api.example.com/?t={{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}'
	`)
	expect(directReturn.vaultPlacements).toEqual([other('display')])
})

test('interpolated status help text with a vault ref stays display-only', async () => {
	const result = await scan(`
		export function status(host) {
			return \`curl https://\${host}/?t={{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}\`
		}
	`)
	expect(result.vaultPlacements).toEqual([other('display')])
})

test('the fleet audit treats concrete JSON references as potential runtime uses', async () => {
	const audit = await scanPackageCredentials({
		files: {
			'index.ts':
				"import data from './data.json'; export const run = () => fetch(data.url)",
			'data.json':
				'{"url":"https://example.com/?token={{secret:fixture}}","help":"{{secret/provider:ref}}"}',
			'README.md': '{{secret:fixture}}',
		},
		slots: undefined,
		classifyPlaceholderUse: true,
	})
	expect(audit.placeholderUse).toMatchObject({ executable: 1, inert: 2 })
})

test('the fleet audit counts placeholder bindings whose cross-module reads are unresolved', async () => {
	const audit = await scanPackageCredentials({
		files: {
			'tokens.js': "export const token = '{{secret:fixture}}'",
			'index.js': `
				import * as credentials from './tokens.js'
				export const run = () => fetch('https://example.com', {
					headers: { Authorization: credentials.token },
				})
			`,
		},
		slots: undefined,
		classifyPlaceholderUse: true,
	})
	expect(audit.placeholderUse).toMatchObject({ executable: 1, inert: 0 })
})

test('the audit counts Basic Auth help as inert only when its return is display-only', async () => {
	const basic = '{{secret-basic:username=reader,password=writer}}'
	const source = `
		export function help() { return 'Try ${basic}' }
		export function docs(host) { return \`For \${host}, try ${basic}\` }
		function status() { return '${basic}' }
		export const run = () => fetch('https://example.com', {
			headers: { authorization: status() },
		})
		export function usage() {
			return fetch('https://example.com', { headers: { authorization: '${basic}' } })
		}
	`
	const audit = await scanPackageCredentials({
		files: { 'index.ts': source },
		slots: undefined,
		classifyPlaceholderUse: true,
	})
	expect(audit.placeholderUse).toMatchObject({ executable: 4, inert: 0 })
	expect((await scan(source)).references.map((ref) => ref.placement)).toEqual(
		Array.from({ length: 8 }, () => ({ type: 'basic' })),
	)
})

test('the fleet audit classifies function expressions by their callable binding', async () => {
	const basic = '{{secret-basic:username=reader,password=writer}}'
	const audit = await scanPackageCredentials({
		files: {
			'index.ts': `
				const getHeader = function help() { return '${basic}' }
				const docs = function examples() { return 'Try ${basic}' }
				export const run = () => fetch('https://example.com', {
					headers: { Authorization: getHeader() },
				})
			`,
		},
		slots: undefined,
		classifyPlaceholderUse: true,
	})
	expect(audit.placeholderUse).toMatchObject({ executable: 1, inert: 1 })
})

test.each([
	['export const help = function makeHeader() { return token }', 'help'],
	['export function help() { return token }', 'help'],
	['const help = () => token; export { help as makeHeader }', 'makeHeader'],
	['export default function help() { return token }', 'default'],
])(
	'the fleet audit counts exported help returns (%s)',
	async (source, name) => {
		const audit = await scanPackageCredentials({
			files: {
				'helpers.ts': source.replace('token', "'{{secret:fixture}}'"),
				'index.ts': `
				import { ${name} as makeHeader } from './helpers'
				export const run = () => fetch('https://example.com', {
					headers: { Authorization: makeHeader() },
				})
			`,
			},
			slots: undefined,
			classifyPlaceholderUse: true,
		})
		expect(audit.placeholderUse).toMatchObject({ executable: 1, inert: 0 })
	},
)

test('the fleet audit counts help methods on unresolved receivers as executable', async () => {
	const basic = '{{secret-basic:username=reader,password=writer}}'
	const audit = await scanPackageCredentials({
		files: {
			'index.ts': `
			const helpers = {
				usage() { return '${basic}' },
				docs: (host) => \`For \${host}: ${basic}\`,
			}
			const receiver = helpers
			export const run = (key) => fetch('https://example.com', {
				headers: { Authorization: receiver.usage() || receiver[key]('test') },
			})
		`,
		},
		slots: undefined,
		classifyPlaceholderUse: true,
	})
	expect(audit.placeholderUse).toMatchObject({ executable: 2, inert: 0 })
})

test('status returns the module itself reads or calls are not display-only', async () => {
	const vault =
		'{{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}'
	const query = { type: 'query', param: 't' }
	const cases: Array<[source: string, expected: Array<unknown>]> = [
		[
			`export function status() { return 'https://api.example.com/?t=${vault}' }
		export const run = () => fetch(status())`,
			[query],
		],
		[
			`export default {
			help() { return { headers: { Authorization: 'Bearer ${vault}' } } },
			run() { return fetch('https://api.example.com', this.help()) },
		}`,
			[{ type: 'header', name: 'authorization', format: 'Bearer {value}' }],
		],
		[
			`export default {
			status() { return 'https://api.example.com/?t=${vault}' },
			run() { const url = this.status; return fetch(url()) },
		}`,
			[query],
		],
		[
			`export default {
			status() { return 'https://api.example.com/?t=${vault}' },
			run() { return fetch(this['status']()) },
		}`,
			[query],
		],
		[
			`export default {
			status() { return 'https://api.example.com/?t=${vault}' },
			run(key) { return fetch(this[key]()) },
		}`,
			[query],
		],
		[
			`export default {
			status() { return 'https://api.example.com/?t=${vault}' },
			run() { const { status } = this; return fetch(status()) },
		}`,
			[query],
		],
		[
			`export default {
			status() { return 'https://api.example.com/?t=${vault}' },
			run() { const self = this as any; return fetch(self.status()) },
		}`,
			[query],
		],
		[
			`export default {
			status() { return 'https://api.example.com/?t=${vault}' },
			run() { return fetch((this as any).status()) },
		}`,
			[query],
		],
		[
			`export default {
			status() { return 'https://api.example.com/?t=${vault}' },
			run() { return go(this) },
		}`,
			[query],
		],
	]
	for (const [source, expected] of cases) {
		expect((await scan(source)).vaultPlacements).toEqual(expected)
	}
})

test('calling an unrelated client.status() keeps the own status() return display-only', async () => {
	const result = await scan(`
		export function status() {
			return { example: 'https://api.example.com/?t={{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}' }
		}
		export const run = (client) => client.status()
	`)
	expect(result.vaultPlacements).toEqual([other('display', 'example')])
})

test('vault refs in separately bound objects that feed a request stay credential uses', async () => {
	const vault =
		'{{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}'
	const cases: Array<[source: string, expected: Array<unknown>]> = [
		[
			`const spec = { description: '${vault}' }
		export const run = (url) => fetch(url, { headers: { Authorization: spec.description } })`,
			[other('object', 'description')],
		],
		[
			`const opts = { token: '${vault}' }
		export const run = (url) => fetch(url, { headers: { Authorization: opts.token } })`,
			[other('object', 'token')],
		],
		[
			`const headers = { Authorization: 'Bearer ${vault}' }
		export const run = (url) => fetch(url, { headers })`,
			[other('object', 'Authorization')],
		],
		[
			`const body = { token: '${vault}' }
		export const run = (url) => fetch(url, { method: 'POST', body: JSON.stringify(body) })`,
			[other('object', 'token')],
		],
	]
	for (const [source, expected] of cases) {
		expect((await scan(source)).vaultPlacements).toEqual(expected)
	}
})

test('unnamed nested functions inside status do not inherit display-only returns', async () => {
	const result = await scan(`
		export function status(build = () => ({
			headers: {
				Authorization: 'Bearer {{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}',
			},
		})) {
			return { example: 'docs only' }
		}
	`)
	expect(result.vaultPlacements).toContainEqual({
		type: 'header',
		name: 'authorization',
		format: 'Bearer {value}',
	})
})

test('docs-named body fields and header helpers under fetch stay credential uses', async () => {
	const bodyField = await scan(`
		await fetch('https://api.example.com/v1', {
			method: 'POST',
			body: JSON.stringify({
				description: '{{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}',
			}),
		})
	`)
	expect(bodyField.vaultPlacements).toContainEqual({
		type: 'body',
		field: 'description',
		endpoint: 'other',
	})

	const headerHelper = await scan(`
		function authHeaders() {
			return {
				headers: {
					Authorization: 'Bearer {{secret/bwvault:i/a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/password}}',
				},
			}
		}
		export default authHeaders
	`)
	expect(headerHelper.vaultPlacements).toContainEqual({
		type: 'header',
		name: 'authorization',
		format: 'Bearer {value}',
	})
})

test('isVaultCredentialUsePlacement fails closed outside display sites', () => {
	expect(
		isVaultCredentialUsePlacement({
			type: 'header',
			name: 'authorization',
			format: 'Bearer {value}',
		}),
	).toBe(true)
	expect(
		isVaultCredentialUsePlacement({
			type: 'other',
			context: 'object',
			key: 'example',
			callee: null,
		}),
	).toBe(true)
	expect(
		isVaultCredentialUsePlacement({
			type: 'other',
			context: 'display',
			key: 'example',
			callee: null,
		}),
	).toBe(false)
	expect(isVaultCredentialUsePlacement({ type: 'binding' })).toBe(false)
})

test('counts every placeholder by kind, including ones that match a declared slot', async () => {
	const result = await scan(
		`
		const a = '{{secret:RESEND_API_KEY}}'
		const b = '{{secret-basic:username=USER,password=PASS}}'
		const c = '{{integration-token:github}}'
		const d = '{{secret/1password:op://vault/item/field}}'
		const e = \`{{secret:\${name}}}\`
		const f = 'help text: {{secret:<name>}}'
		`,
		{
			RESEND_API_KEY: {
				kind: 'secret',
				provider: 'resend',
				description: 'Sends email.',
			},
		},
	)
	expect(result.placeholders).toEqual({
		secret: 1,
		'secret-basic': 1,
		'integration-token': 1,
		vault: 1,
		computed: 1,
	})
	expect(result.references.map((ref) => [ref.nameKind, ref.name])).toEqual([
		['secret', 'RESEND_API_KEY'],
		['secret', 'USER'],
		['secret', 'PASS'],
		['integration', 'github'],
	])
	expect(result.slots).toEqual([
		{ name: 'RESEND_API_KEY', kind: 'secret', provider: 'resend' },
	])
})

test('classifies header, query, path, body, and basic placements', async () => {
	const result = await scan(`
		const BASE = 'https://api.example.com'
		await fetch(\`\${BASE}/v1/send\`, {
			method: 'POST',
			headers: {
				Authorization: 'Bearer {{secret:BEARER_KEY}}',
				'X-Api-Key': '{{secret:HEADER_KEY}}',
				'X-Custom': 'k={{secret:CUSTOM_KEY}};v=1',
				Basic: 'Basic {{secret-basic:username=U,password=P}}',
			},
			body: JSON.stringify({
				token: '{{secret:BODY_KEY}}',
				callback: 'https://cb.example.com/hook?token={{secret:BODY_URL_KEY}}',
			}),
		})
		await fetch('https://api.example.com/v1/items?limit=5&api_key={{secret:QUERY_KEY}}')
		await fetch('https://api.example.com/bot{{secret:PATH_KEY}}/send')
		const headers = new Headers({ 'x-token': 'Token {{secret:NEW_HEADERS_KEY}}' })
		headers.set('X-Set', '{{secret:SET_KEY}}')
		headers.set('X-Wrapped', ('{{secret:WRAPPED_SET_KEY}}' as string))
		const url = new URL('https://api.example.com')
		url.searchParams.set('key', '{{secret:SEARCH_KEY}}')
		const stashed = '{{secret:STASHED_KEY}}'
	`)
	expect(
		Object.fromEntries(
			result.references.map((ref) => [ref.name, ref.placement]),
		),
	).toEqual({
		BEARER_KEY: {
			type: 'header',
			name: 'authorization',
			format: 'Bearer {value}',
		},
		HEADER_KEY: { type: 'header', name: 'x-api-key', format: '{value}' },
		CUSTOM_KEY: { type: 'header-custom' },
		U: { type: 'basic' },
		P: { type: 'basic' },
		BODY_KEY: { type: 'body', field: 'token', endpoint: 'other' },
		BODY_URL_KEY: { type: 'body', field: 'callback', endpoint: 'other' },
		QUERY_KEY: { type: 'query', param: 'api_key' },
		PATH_KEY: { type: 'path' },
		NEW_HEADERS_KEY: {
			type: 'header',
			name: 'x-token',
			format: 'Token {value}',
		},
		SET_KEY: { type: 'header', name: 'x-set', format: '{value}' },
		WRAPPED_SET_KEY: {
			type: 'header',
			name: 'x-wrapped',
			format: '{value}',
		},
		SEARCH_KEY: { type: 'query', param: 'key' },
		STASHED_KEY: other('unused-binding'),
	})
})

test('keeps literal scopes, skips test files, and reads unparseable modules as text', async () => {
	const result = await scanPackageCredentials({
		files: {
			'src/index.ts': `const a = '{{secret:PKG_KEY|scope=package}}'`,
			'src/index.test.ts': `const b = '{{secret:FIXTURE}}'`,
			'src/broken.ts': `const c = '{{secret:BROKEN_KEY}}' +++ {`,
			'README.md': '{{secret:DOCS_ONLY}}',
		},
		slots: undefined,
	})
	expect(result.references).toEqual([
		{
			nameKind: 'secret',
			name: 'BROKEN_KEY',
			scope: null,
			placement: other('unparsed'),
		},
		{
			nameKind: 'secret',
			name: 'PKG_KEY',
			scope: 'package',
			placement: other('unused-binding'),
		},
	])
	expect(result.unparsedModules).toBe(1)
	expect(result.placeholders.secret).toBe(2)
})

test.each([
	[
		'follows a bound placeholder to each read of the variable',
		`
		const TOP_KEY = '{{secret:TOP_KEY}}'
		export async function send(body) {
			const token = '{{secret:LOCAL_KEY}}'
			const hook = '{{secret:HOOK_URL}}'
			const bot = \`https://api.telegram.org/bot{{secret:BOT_TOKEN}}\`
			await fetch('https://api.example.com/v1', {
				headers: { 'x-api-key': token, Authorization: \`Bearer \${TOP_KEY}\` },
			})
			await fetch(hook, { method: 'POST', body })
			await fetch(\`\${bot}/sendMessage\`)
		}
		function unrelated() {
			return token
		}
	`,
		{
			TOP_KEY: [
				{ type: 'binding' },
				{ type: 'header', name: 'authorization', format: 'Bearer {value}' },
			],
			LOCAL_KEY: [
				{ type: 'binding' },
				{ type: 'header', name: 'x-api-key', format: '{value}' },
			],
			HOOK_URL: [{ type: 'binding' }, { type: 'url' }],
			BOT_TOKEN: [{ type: 'binding' }, { type: 'path' }],
		},
	],
	[
		'a name resolves to its nearest declaration, so shadows and reassigned bindings are not followed',
		`
		const key = '{{secret:OUTER_KEY}}'
		let token = '{{secret:TOP_LET}}'
		var hook = '{{secret:TOP_VAR}}'
		let moved = '{{secret:MOVED}}'
		moved = 'https://other.example.com'
		function send(key) {
			fetch('https://x.example.com', { headers: { 'x-api-key': key } })
		}
		function local() {
			const key = 'not a credential'
			try {
				fetch('https://x.example.com', { headers: { 'x-api-key': key } })
			} catch (token) {
				fetch(\`https://x.example.com/?k=\${token}\`)
			}
			fetch(\`https://x.example.com/?k=\${key}\`)
		}
		fetch('https://x.example.com', {
			headers: { Authorization: \`Bearer \${token}\`, 'x-hook': hook },
		})
		fetch(moved)
	`,
		{
			OUTER_KEY: [other('unused-binding')],
			TOP_LET: [
				{ type: 'binding' },
				{ type: 'header', name: 'authorization', format: 'Bearer {value}' },
			],
			TOP_VAR: [
				{ type: 'binding' },
				{ type: 'header', name: 'x-hook', format: '{value}' },
			],
			MOVED: [other('reassigned-binding')],
		},
	],
	[
		'a local alias resolves against the bindings visible where it is declared',
		`
		const key = 'not a credential'
		function send() {
			const k = '{{secret:LOCAL_ALIAS}}'
			const h = k
			fetch('https://x.example.com', { headers: { 'x-api-key': h } })
		}
		function moved() {
			let m = '{{secret:MOVED_LOCAL}}'
			m = 'plain'
			const alias = m
			fetch('https://x.example.com', { headers: { 'x-api-key': alias } })
		}
		function shadowed() {
			const key = '{{secret:SHADOWED}}'
			const alias = key
			fetch(\`https://x.example.com/?k=\${alias}\`)
		}
		const handlers = {
			body: async () => {
				await fetch('https://api.example.com/v1/auth/login', {
					method: 'POST',
					body: JSON.stringify({ password: '{{secret:INNER_LOGIN}}' }),
				})
			},
		}
		export default handlers
	`,
		{
			LOCAL_ALIAS: [
				{ type: 'binding' },
				{ type: 'binding' },
				{ type: 'header', name: 'x-api-key', format: '{value}' },
			],
			MOVED_LOCAL: [other('reassigned-binding')],
			SHADOWED: [
				{ type: 'binding' },
				{ type: 'binding' },
				{ type: 'query', param: 'k' },
			],
			INNER_LOGIN: [{ type: 'body', field: 'password', endpoint: 'login' }],
		},
	],
	[
		'only the key argument of a signing call is signing key material',
		`
		jwt.sign({ aud: '{{secret:AUDIENCE}}' }, '{{secret:JWT_KEY}}')
		await new SignJWT({ sub: '{{secret:SUBJECT}}' }).sign('{{secret:JOSE_KEY}}')
		crypto.subtle.sign('HMAC', '{{secret:SUBTLE_KEY}}', '{{secret:SIGNED_DATA}}')
		crypto.createHmac('sha256', '{{secret:NODE_KEY}}')
		createSign('RSA-SHA256').sign('{{secret:SIGNER_KEY}}', 'hex')
		await new SignJWT(claims).sign('{{secret:JOSE_OPTIONS_KEY}}', { crit: {} })
		jwt.sign(claims, '{{secret:JWT_VAR_PAYLOAD_KEY}}')
		toString('{{secret:PROTOTYPE_NAME}}')
	`,
		{
			AUDIENCE: [other('sdk-option', 'aud', 'sign')],
			JWT_KEY: [{ type: 'signing' }],
			SUBJECT: [other('sdk-option', 'sub', 'SignJWT')],
			JOSE_KEY: [{ type: 'signing' }],
			SUBTLE_KEY: [{ type: 'signing' }],
			SIGNED_DATA: [other('argument', null, 'sign')],
			NODE_KEY: [{ type: 'signing' }],
			SIGNER_KEY: [{ type: 'signing' }],
			JOSE_OPTIONS_KEY: [{ type: 'signing' }],
			JWT_VAR_PAYLOAD_KEY: [{ type: 'signing' }],
			PROTOTYPE_NAME: [other('argument', null, 'toString')],
		},
	],
] as const)('%s (#%#)', async (_scenario, source, expected) => {
	expect(await placementsByName(source)).toEqual(expected)
})

test('classifies signing keys, SDK options, arguments, and login bodies', async () => {
	const result = await scan(`
		const key = await crypto.subtle.importKey(
			'raw',
			new TextEncoder().encode('{{secret:HMAC_KEY}}'),
			{ name: 'HMAC', hash: 'SHA-256' },
			false,
			['sign'],
		)
		const client = new OpenAI({ apiKey: '{{secret:OPENAI_KEY}}' })
		connect('{{secret:ARG_KEY}}')
		const config = { RAW_NAME: '{{secret:RAW_NAME}}' }
		await fetch('https://api.example.com/v1/auth/login', {
			method: 'POST',
			body: JSON.stringify({ password: '{{secret:LOGIN_PASSWORD}}' }),
		})
		await fetch('https://{{secret:TENANT}}.example.com/v1')
		await fetch('https://api.example.com/v1', {
			headers: { Authorization: 'Bearer {{secret/1password:op://v/i/f}}' },
		})
		await kody.secretJwtSign({ private_key_secret_name: 'SIGNER', claims: {} })
		export default config
	`)
	expect(
		Object.fromEntries(
			result.references.map((ref) => [ref.name, ref.placement]),
		),
	).toEqual({
		HMAC_KEY: { type: 'signing' },
		OPENAI_KEY: other('sdk-option', 'apiKey', 'OpenAI'),
		ARG_KEY: other('argument', null, 'connect'),
		// A key that spells the credential name is not stored.
		RAW_NAME: other('object'),
		LOGIN_PASSWORD: { type: 'body', field: 'password', endpoint: 'login' },
		TENANT: other('url-host'),
	})
	expect(result.vaultPlacements).toEqual([
		{ type: 'header', name: 'authorization', format: 'Bearer {value}' },
	])
	expect(result.jwtSignCalls).toBe(1)
})

test('reads of a binding add placements, not placeholder occurrences', async () => {
	const result = await scan(`
		const key = '{{secret:KEY}}'
		const vault = '{{secret/1password:op://v/i/f}}'
		fetch('https://x.example.com', { headers: { Authorization: key } })
		fetch('https://x.example.com', { headers: { Authorization: key } })
		fetch(\`https://x.example.com/?k=\${vault}\`)
	`)
	expect(result.placeholders).toMatchObject({ secret: 1, vault: 1 })
	expect(result.references).toHaveLength(3)
	expect(result.vaultPlacements).toEqual([
		{ type: 'binding' },
		{ type: 'query', param: 'k' },
	])
})
