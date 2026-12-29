import { expect, test } from 'vitest'
import { getPackageCodemodById } from '../registry.ts'
import type { PackageCodemodContext } from '../types.ts'

const codemod = getPackageCodemodById('0022-migrate-legacy-credentials')!
const context: PackageCodemodContext = {
	packageName: '@scope/demo',
	checkLegacyCredentialPlacement: async () => 'match',
}
const packageManifest = {
	name: context.packageName,
	kody: { id: 'demo', description: 'Example' },
}

test('migrates a fixed upload URL and Bearer header assembled from module constants only after a placement match', async () => {
	const files = {
		'package.json': JSON.stringify({
			...packageManifest,
			kody: {
				...packageManifest.kody,
				credentials: { KEY: { kind: 'secret', description: 'Key' } },
			},
		}),
		'index.ts': [
			"const filesBase = 'https://files.example.test'",
			"const key = '{{secret:KEY}}'",
			'export async function upload(form: FormData) {',
			"  return fetch(filesBase + '/v1/files', { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: form })",
			'}',
		].join('\n'),
	}
	const checkLegacyCredentialPlacement = async (
		input: Parameters<
			NonNullable<PackageCodemodContext['checkLegacyCredentialPlacement']>
		>[0],
	) => {
		expect(input.approval).toEqual({
			host: 'files.example.test',
			inject: {
				kind: 'header',
				name: 'Authorization',
				format: 'Bearer {value}',
			},
		})
		expect(input.mappings).toMatchObject([{ key: 'KEY', kind: 'secret' }])
		return 'match' as const
	}
	const result = await codemod.transform(files, {
		...context,
		checkLegacyCredentialPlacement,
	})
	expect(result.files['index.ts']).toContain(
		'(await migrationCredential("KEY")).fetch("https://files.example.test/v1/files", { method: \'POST\', body: form })',
	)
	expect((await codemod.transform(result.files, context)).changed).toBe(false)
	const denied = await codemod.transform(files, {
		...context,
		checkLegacyCredentialPlacement: async () => 'unverifiable',
	})
	expect(denied.files).toEqual(files)
	expect(denied.needsManual).toContainEqual({
		path: 'index.ts',
		message: expect.stringContaining('unverifiable'),
	})
	const shadowed = {
		...files,
		'index.ts': files['index.ts'].replace(
			'form: FormData',
			'form: FormData, filesBase: string',
		),
	}
	expect((await codemod.transform(shadowed, context)).files).toEqual(shadowed)
	const switchShadowed = {
		...files,
		'index.ts': [
			"const key = '{{secret:KEY}}'",
			'export async function upload(mode: number) {',
			'  switch (mode) {',
			'    case 1: return fetch("https://files.example.test/v1/files", { headers: { Authorization: key } })',
			'    case 2: const key = "public"; return key',
			'  }',
			'}',
		].join('\n'),
	}
	expect((await codemod.transform(switchShadowed, context)).files).toEqual(
		switchShadowed,
	)
	const multiple = {
		...files,
		'index.ts': files['index.ts'].replace(
			"'Bearer ' + key",
			"'Bearer ' + key, 'X-Key': key",
		),
	}
	expect((await codemod.transform(multiple, context)).files).toEqual(multiple)
})

test.each([
	["const payload = '{{secret:OTHER}}'", 'payload'],
	["const payload = '{{secret:OTHER}}' + ''", 'payload'],
	["const payload = '{{secret:OTHER}}'", 'JSON.stringify({ token: payload })'],
	["const payload = '{{secret:OTHER}}'", 'JSON.stringify({ payload })'],
	['', String.raw`'\u007b{secret:OTHER}}'`],
])(
	'does not rewrite a module-constant path with a second credential in body: %s / %s',
	async (declaration, body) => {
		const files = {
			'package.json': JSON.stringify({
				...packageManifest,
				kody: {
					...packageManifest.kody,
					credentials: {
						KEY: { kind: 'secret', description: 'Key' },
						OTHER: { kind: 'secret', description: 'Other key' },
					},
				},
			}),
			'index.ts': [
				"const endpoint = 'https://example.test/tenant/{{secret:KEY}}/upload'",
				declaration,
				'export async function upload() {',
				`  return fetch(endpoint, { method: 'POST', body: ${body} })`,
				'}',
			].join('\n'),
		}
		expect((await codemod.transform(files, context)).files).toEqual(files)
	},
)

test('leaves a path credential alone when a computed header uses a second credential', async () => {
	const files = {
		'package.json': JSON.stringify({
			...packageManifest,
			kody: {
				...packageManifest.kody,
				credentials: {
					KEY: { kind: 'secret', description: 'Key' },
					OTHER: { kind: 'secret', description: 'Other key' },
				},
			},
		}),
		'index.ts': [
			"const endpoint = 'https://example.test/tenant/{{secret:KEY}}/upload'",
			"const token = '{{secret:OTHER}}'",
			'export async function upload() {',
			"  return fetch(endpoint, { method: 'POST', headers: { 'X-Token': token.trim() } })",
			'}',
		].join('\n'),
	}
	expect((await codemod.transform(files, context)).files).toEqual(files)
})

test.each([
	"headers: { 'X-Token': ((part: string) => part)('public') }",
	"body: JSON.stringify((() => { const part = '{{secret:'; return part + 'OTHER}}' })())",
])('reports requests with nested bindings: %s', async (init) => {
	const files = {
		'package.json': JSON.stringify(packageManifest),
		'index.ts': [
			"const endpoint = 'https://example.test/tenant/{{secret:KEY}}/upload'",
			"const part = 'public'",
			'export async function upload() {',
			`  return fetch(endpoint, { method: 'POST', ${init} })`,
			'}',
		].join('\n'),
	}
	const result = await codemod.transform(files, context)
	expect(result.files).toEqual(files)
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message: expect.stringMatching(/Line 4:.*nested binding/),
	})
})

test.each(["{ key: 'public' }", 'input.key'])(
	'does not count noncomputed property names in a request body: %s',
	async (body) => {
		const files = {
			'package.json': JSON.stringify(packageManifest),
			'index.ts': [
				"const key = '{{secret:KEY}}'",
				'export async function upload(input: { key: string }) {',
				`  return fetch('https://example.test/v1', { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: JSON.stringify(${body}) })`,
				'}',
			].join('\n'),
		}
		const result = await codemod.transform(files, context)
		expect(result.files['index.ts']).toContain('migrationCredential("KEY")')
		expect(result.files['index.ts']).toContain(`JSON.stringify(${body})`)
	},
)

test.each([
	[
		'fetch("https://example.test/v1", { method: "POST", headers: { Authorization: "Bearer {{secret:MAIL}}", Accept: "application/json" } })',
		'fetch("https://example.test/v1", { method: "POST", headers: { Accept: "application/json" } })',
		'MAIL',
	],
	[
		'fetch("https://example.test/v1?key=%7B%7Bsecret%3AMAIL%7D%7D&size=1")',
		'fetch("https://example.test/v1?size=1")',
		'MAIL',
	],
	[
		'fetch("https://example.test/v1", { headers: { Authorization: "{{secret-basic:username=USER,password=PASS}}" } })',
		'fetch("https://example.test/v1")',
		'USER',
	],
	[
		'fetch("https://example.test/v1", { headers: { Authorization: "Bearer {{integration-token:mail}}" } })',
		'fetch("https://example.test/v1")',
		'mail',
	],
])(
	'migrates request %s and leaves inert text unchanged',
	async (before, after, key) => {
		const inert = 'const example = "Try {{secret:EXAMPLE}}"'
		const files = {
			'package.json': JSON.stringify(packageManifest),
			'index.ts': `${inert}\nexport async function run() { return ${before} }`,
		}
		const result = await codemod.transform(files, context)
		expect(result.needsManual).toEqual([])
		expect(result.files['index.ts']).toContain(inert)
		expect(result.files['index.ts']).toContain(
			`(await migrationCredential("${key}")).${after}`,
		)
		expect(result.ownerDetail).toHaveProperty('review')
		expect(await codemod.transform(result.files, context)).toMatchObject({
			files: result.files,
			changed: false,
		})
	},
)

test('reports an OAuth helper and switches a directly consumed package mount', async () => {
	const manifest = {
		...packageManifest,
		kody: {
			...packageManifest.kody,
			credentials: {
				mail: { kind: 'oauth', description: 'Mail' },
				PAT: { kind: 'secret', description: 'Key' },
			},
			secretMounts: { pat: { name: 'PAT', scope: 'package' } },
		},
	}
	const files = {
		'package.json': JSON.stringify(manifest),
		'index.ts': `
			import { createAuthenticatedFetch as open, packageSecrets } from 'kody:runtime'
			export async function run() {
				const request = await open('mail')
				await request('/v1')
				return fetch('https://example.test', { headers: { 'X-Key': packageSecrets.get('pat') } })
			}
		`,
	}
	const result = await codemod.transform(files, context)
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message: expect.stringContaining('Line 5:'),
	})
	expect(result.files['package.json']).toBe(files['package.json'])
	expect(result.files['index.ts']).toContain(
		"const request = await open('mail')",
	)
	expect(result.files['index.ts']).toContain(
		'(await migrationCredential("PAT")).fetch("https://example.test")',
	)
	expect((await codemod.transform(result.files, context)).changed).toBe(false)
})

test('reports a shadowed request and does not convert a partial name-mode package', async () => {
	const files = {
		'package.json': JSON.stringify(packageManifest),
		'index.ts': [
			'export async function run(fetch) {',
			'  return fetch("https://example.test", { headers: { "X-Key": "{{secret:MAIL}}" } })',
			'}',
		].join('\n'),
	}
	expect(await codemod.transform(files, context)).toMatchObject({
		changed: false,
		files,
		needsManual: [
			{ path: 'index.ts', message: expect.stringContaining('Line 2:') },
		],
	})
})

test.each([
	'export async function run() { return fetch("https://example.test/v1", { headers: { Authorization: "{{secret-basic:username=USER,password=PASS}}", "X-Tenant": "acme" } }) }',
	'export async function run(arg = fetch("https://example.test", { headers: { "X-Key": "{{secret:MAIL}}" } })) {}',
	'export class Request { request = fetch("https://example.test", { headers: { "X-Key": "{{secret:MAIL}}" } }) }',
	'import { packageSecrets as secrets } from "kody:runtime"; export const key = secrets.get("pat")',
	'import { createAuthenticatedFetch as open } from "kody:runtime"; export const request = await open("mail")',
])(
	'leaves unsupported calls intact with a line finding: %s',
	async (source) => {
		const files = {
			'package.json': JSON.stringify(packageManifest),
			'index.ts': source,
		}
		const result = await codemod.transform(files, context)
		expect(result.files).toEqual(files)
		expect(result.needsManual).toContainEqual({
			path: 'index.ts',
			message: expect.stringContaining('Line 1:'),
		})
	},
)

test('reports a rolled-back placeholder at its original line', async () => {
	const files = {
		'package.json': JSON.stringify(packageManifest),
		'index.ts': [
			'export async function run() {',
			'  await fetch("https://example.test", { headers: { "X-Key": "{{secret:MAIL}}" } })',
			'  return fetch("https://example.test", { body: "{{secret:OTHER}}" })',
			'}',
		].join('\n'),
	}
	const result = await codemod.transform(files, context)
	expect(result.files).toEqual(files)
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message: expect.stringContaining('Line 3:'),
	})
})

test('reports retained findings at their returned source lines', async () => {
	const files = {
		'package.json': JSON.stringify({
			...packageManifest,
			kody: {
				...packageManifest.kody,
				credentials: { MAIL: { kind: 'secret', description: 'Mail' } },
			},
		}),
		'index.ts': [
			'import { packageSecrets as secrets } from "kody:runtime"',
			'export const key = secrets.get("pat")',
			'export async function run() {',
			'  await fetch(',
			'    "https://example.test",',
			'    { headers: { "X-Key": "{{secret:MAIL}}" } },',
			'  ); secrets.get("pat")',
			'  return fetch("https://example.test", { headers: { "Other-Key": "{{secret:MAIL}}" } })',
			'}',
		].join('\n'),
	}
	const result = await codemod.transform(files, {
		...context,
		checkLegacyCredentialPlacement: async ({ approval }) =>
			(approval.inject as { name: string }).name === 'X-Key'
				? 'match'
				: 'placement mismatch',
	})
	expect(result.changed).toBe(true)
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message: expect.stringContaining('Line 3:'),
	})
	expect(result.files['index.ts']).toContain('Other-Key')
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message: 'Line 5: Legacy credential use requires manual review.',
	})
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message:
			'Line 6: Legacy credential use requires manual review: placement mismatch.',
	})
})

test.each([
	[
		'fetch("{{secret:WEBHOOK}}", { method: "POST" })',
		'fetch("/", { method: "POST" })',
		'url',
	],
	[
		'fetch("https://api.test/tenant/{{secret:KEY}}/status")',
		'fetch("https://api.test/tenant/status")',
		'path',
	],
	[
		'fetch("https://api.test/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "{{secret:KEY}}", title: "Public" }) })',
		'JSON.stringify({ title: "Public" })',
		'body',
	],
	[
		'fetch("https://api.test/token", { method: "POST", body: new URLSearchParams({ key: "{{secret:KEY}}", title: "Public" }) })',
		'new URLSearchParams({ title: "Public" })',
		'body',
	],
	[
		`fetch("https://api.test/token", { method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=test" }, body: ${JSON.stringify('--test\r\nContent-Disposition: form-data; name="key"\r\n\r\n{{secret:KEY}}\r\n--test\r\nContent-Disposition: form-data; name="public"\r\n\r\nhello\r\n--test--\r\n')} })`,
		'name=\\"public\\"',
		'body',
	],
])('proposes approved placement for %s', async (before, after, kind) => {
	const files = {
		'package.json': JSON.stringify(packageManifest),
		'index.ts': `export async function run() { return ${before} }`,
	}
	const result = await codemod.transform(files, context)
	expect(result.needsManual).toEqual([])
	expect(result.files['index.ts']).toContain(after)
	expect(result.files['index.ts']).not.toContain('{{secret:')
	expect(result.ownerDetail).toHaveProperty('review.0.approval.kind', kind)
	expect((await codemod.transform(result.files, context)).changed).toBe(false)
})

test.each([
	[
		'kody',
		'jwt',
		'kody.secretJwtSign({ private_key_secret_name: "SIGNING", claims: { aud: "https://api.test" } })',
		"tokenFormat: 'client'",
		'jwt-handle',
	],
	[
		'oauthClientCredentials',
		'access_token',
		'oauthClientCredentials({ tokenUrl: "https://api.test/token", clientIdSecret: "CLIENT", clientSecretSecret: "SECRET" })',
		"tokenFormat: 'client'",
		'structured-token-response',
	],
])(
	'migrates a solely consumed %s bearer handle',
	async (helper, field, call, change, kind) => {
		const files = {
			'package.json': JSON.stringify(packageManifest),
			'index.ts': [
				`import { ${helper} } from 'kody:runtime'`,
				'export async function run() {',
				`  const { ${field}: token } = await ${call}`,
				'  return fetch("https://api.test/resource", { headers: { Authorization: `Bearer ${token}` } })',
				'}',
			].join('\n'),
		}
		const result = await codemod.transform(files, context)
		expect(result.files['index.ts']).toContain(change)
		expect(result.files['index.ts']).toContain('token.fetch(')
		expect(result.ownerDetail).toHaveProperty('review.0.approval.kind', kind)
		expect((await codemod.transform(result.files, context)).changed).toBe(false)
	},
)

test('leaves custom JSON serialization unchanged', async () => {
	const files = {
		'package.json': JSON.stringify(packageManifest),
		'index.ts': [
			'export async function run() {',
			'  return fetch("https://api.test/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toJSON: function () { return this.key }, key: "{{secret:KEY}}" }) })',
			'}',
		].join('\n'),
	}
	const result = await codemod.transform(files, context)
	expect(result.files).toEqual(files)
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message: expect.stringContaining('Line 2:'),
	})
})

test('reports an opaque URL when its destination cannot be verified', async () => {
	const files = {
		'package.json': JSON.stringify(packageManifest),
		'index.ts':
			'export async function run() { return fetch("{{secret:WEBHOOK}}", { method: "POST" }) }',
	}
	const result = await codemod.transform(files, {
		...context,
		checkLegacyCredentialPlacement: async () => 'unverifiable',
	})
	expect(result.files).toEqual(files)
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message: expect.stringContaining('unverifiable'),
	})
})

test('defers an outer replacement that overlaps a bearer handle rewrite', async () => {
	const files = {
		'package.json': JSON.stringify({
			...packageManifest,
			kody: {
				...packageManifest.kody,
				credentials: { KEY: { kind: 'secret', description: 'Key' } },
			},
		}),
		'index.ts': [
			"import { oauthClientCredentials } from 'kody:runtime'",
			'export async function run() {',
			'  const { access_token: token } = await oauthClientCredentials({ tokenUrl: "https://api.test/token", clientIdSecret: "CLIENT", clientSecretSecret: "SECRET" })',
			'  return fetch("https://api.test/outer", { method: "POST", headers: { "X-Key": "{{secret:KEY}}" },',
			'    body: await (await fetch("https://api.test/inner", { headers: { Authorization: `Bearer ${token}` } })).text() })',
			'}',
		].join('\n'),
	}
	const result = await codemod.transform(files, context)
	expect(result.files['index.ts']).toContain(
		'return fetch("https://api.test/outer", { method: "POST", headers: { "X-Key": "{{secret:KEY}}" },',
	)
	expect(result.files['index.ts']).toContain('token.fetch(')
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message: expect.stringContaining('Line 4:'),
	})
})

test.each([
	['{}', 'Authorization: `Bearer ${grant.access_token}`'],
	[
		"{tokenFormat:'structured'}",
		"'x-kody-credential-client': JSON.stringify({handle: grant.access_token, placement:{kind:'bearer'}})",
	],
])(
	'converts direct grant use %s and reports shared grants',
	async (options, header) => {
		const source = `import { oauthClientCredentials } from 'kody:runtime'
 export async function run(){
 const grant=await oauthClientCredentials(${options})
 return fetch("https://api.test/resource",{headers:{${header}}})
 }`
		const files = {
			'package.json': JSON.stringify(packageManifest),
			'index.ts': source,
		}
		const result = await codemod.transform(files, context)
		expect(result.files['index.ts']).toContain('grant.fetch(')
		expect(result.files['index.ts']).not.toContain('access_token')
		const manual = await codemod.transform(
			{
				...files,
				'index.ts': source.replace('return fetch', 'save(grant); return fetch'),
			},
			context,
		)
		expect(manual.changed).toBe(false)
		expect(manual.needsManual).toContainEqual({
			path: 'index.ts',
			message: expect.stringContaining('Line 3:'),
		})
	},
)

test('an unrelated token field does not roll back the first approved need', async () => {
	const result = await codemod.transform(
		{
			'package.json': JSON.stringify(packageManifest),
			'index.ts': [
				'export const example = { access_token: "sample" }',
				'export async function read() { return fetch("https://api.test/data", { headers: { Authorization: "Bearer {{secret:KEY}}" } }) }',
			].join('\n'),
		},
		context,
	)
	expect(result.files['index.ts']).toContain('migrationCredential')
	expect(result.needsManual).toContainEqual({
		path: 'index.ts',
		message:
			'Line 2: Legacy credential use requires manual review: review token field access_token.',
	})
})
