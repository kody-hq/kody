import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test } from 'vitest'
import { declareCredentialNeedsCodemod } from './0013-declare-credential-needs.ts'

const packageContext = { packageName: '@acme/demo' }

function manifest(kody: Record<string, unknown> = {}, indent = '\t') {
	return `${JSON.stringify(
		{
			name: '@acme/demo',
			exports: { '.': './index.ts' },
			kody: { description: 'Demo package.', ...kody },
		},
		null,
		indent,
	)}\n`
}

async function transform(source: string, kody: Record<string, unknown> = {}) {
	return await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				{ 'package.json': manifest(kody), 'index.ts': source },
				packageContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
}

function declaredSlots(result: { files: Record<string, string> }) {
	return JSON.parse(result.files['package.json']!).kody.credentials as Record<
		string,
		unknown
	>
}

const slot = {
	description:
		'Used by this package by name. Declared automatically from its source; describe what it is for.',
}
const messages = {
	declare:
		'Uses credentials by name that kody.credentials does not declare. Add a kody.credentials slot for each.',
	computed:
		'Builds a credential name or credential() key at run time, and its source does not bound it to literal names or a "<name>-<purpose>" convention. Declare each credential it can use as a kody.credentials slot by hand (prefix: true on a slot covers "<slot>-<purpose>" names).',
	vault:
		'Uses a vault ref ({{secret/provider:ref}}). Declare a kody.credentials slot keyed by the provider by hand.',
	invalidKey:
		'Uses a credential name that is not a valid kody.credentials slot key (a letter, then letters, numbers, dots, underscores, or hyphens; max 64). Rename it or declare it by hand.',
	kindMismatch:
		'Uses a credential that kody.credentials declares with a kind that cannot fill it. Fix the slot kind by hand.',
	undeclaredCredentialKey:
		'Calls credential() with a key that kody.credentials does not declare. Declare the slot with the kind it takes (a slot with no kind takes only secret, oauth, or login credentials) by hand.',
	indirectCredential:
		'Passes credential or credentials around instead of calling it. Declare each key it reads as a kody.credentials slot by hand.',
	invalidManifest:
		'package.json or its kody.credentials is not valid. Fix it, then declare each credential the package uses.',
	unparsedModule:
		'A module could not be parsed, so the credential names it uses were not read reliably. Declare each credential it uses as a kody.credentials slot by hand.',
}

test('0013 declares every literal name the fetch gateway fills', async () => {
	const result = await transform(
		[
			"import { createAuthenticatedFetch, secretHeaders, oauthClientCredentials } from 'kody:runtime'",
			"const TOKEN = 'RESEND_API_KEY'",
			'export default async function run() {',
			"\tconst google = await createAuthenticatedFetch('google')",
			"\tsecretHeaders.basic({ usernameSecret: 'U', passwordSecret: 'P' })",
			"\toauthClientCredentials({ clientIdSecret: 'CID', clientSecretSecret: 'CSECRET' })",
			'\tawait fetch(`https://api.resend.com?key={{secret:${TOKEN}}}`, {',
			"\t\theaders: { authorization: 'Bearer {{integration-token:github}}', x: '{{secret:STRIPE|scope=user}}' },",
			'\t})',
			"\treturn google('https://www.googleapis.com/calendar/v3/users/me')",
			'}',
		].join('\n'),
	)
	expect(result.changed).toBe(true)
	expect(result.changedPaths).toEqual(['package.json'])
	expect(result.needsManual).toEqual([])
	expect(declaredSlots(result)).toEqual({
		CID: slot,
		CSECRET: slot,
		P: slot,
		RESEND_API_KEY: slot,
		STRIPE: slot,
		U: slot,
		github: slot,
		google: slot,
	})
})

test('0013 leaves undeclared credential() keys for the owner and accepts declared ones', async () => {
	const source = [
		"import { credential as cred, credentials } from 'kody:runtime'",
		"import kody from 'kody:runtime'",
		"const KEY = 'linear'",
		'export default async function run() {',
		"\tawait cred('resend')",
		'\tawait credentials(KEY)',
		"\tawait kody.credential('slack')",
		"\tconst signer = await cred('docusign')",
		'\tawait signer.sign?.({})',
		"\treturn cred.named('legacy')",
		'}',
	].join('\n')
	expect(await transform(source)).toMatchObject({
		changed: false,
		needsManual: [
			{
				path: 'index.ts',
				message: messages.undeclaredCredentialKey,
			},
		],
	})
	const declared = { description: 'Owner text.' }
	expect(
		await transform(source, {
			credentials: {
				docusign: { kind: 'keypair', description: 'Owner text.' },
				linear: declared,
				resend: declared,
				slack: declared,
			},
		}),
	).toMatchObject({ changed: false, needsManual: [] })
})

test('0013 does not read a kody.credential member as passing credential around', async () => {
	const result = await transform(
		[
			"import { credential } from 'kody:runtime'",
			"import kody from 'kody:runtime'",
			'export default async function run() {',
			"\tawait credential('resend')",
			"\treturn { credential: await kody.credential('resend') }",
			'}',
		].join('\n'),
		{ credentials: { resend: { description: 'Owner text.' } } },
	)
	expect(result).toMatchObject({ changed: false, needsManual: [] })
})

test('0013 keeps declared slots and helpers that bypass the gateway, and declares mounted names', async () => {
	const result = await transform(
		[
			"import { packageSecrets, secretJwtSign, integrationTokenRefresh } from 'kody:runtime'",
			'export default async function run() {',
			"\tawait packageSecrets.get('mounted')",
			"\tawait secretJwtSign({ private_key_secret_name: 'JWT_KEY' })",
			"\tawait integrationTokenRefresh({ name: 'gmail' })",
			"\treturn fetch('https://x.test', { headers: { a: '{{secret:DECLARED}}', b: '{{secret:REAL_NAME}}' } })",
			'}',
		].join('\n'),
		{
			credentials: { DECLARED: { kind: 'secret', description: 'Owner text.' } },
			secretMounts: { mounted: { name: 'REAL_NAME' } },
		},
	)
	expect(result.needsManual).toEqual([])
	expect(declaredSlots(result)).toEqual({
		DECLARED: { kind: 'secret', description: 'Owner text.' },
		REAL_NAME: slot,
	})
	expect(
		await runEdge(
			Effect.suspend(() => {
				const codemodOutput = declareCredentialNeedsCodemod.detect(
					{ 'package.json': manifest(), 'index.ts': 'export default 1' },
					packageContext,
				)
				return Effect.isEffect(codemodOutput)
					? codemodOutput
					: Effect.succeed(codemodOutput)
			}),
		),
	).toEqual([])
})

test('0013 flags what it cannot declare and still declares the rest', async () => {
	const result = await transform(
		[
			"import { credential } from 'kody:runtime'",
			'export default async function run(input: { key: string; name: string }) {',
			'\tawait credential(input.key)',
			"\tawait fetch('https://x.test', { headers: {",
			'\t\ta: `{{secret:${input.name}}}`,',
			"\t\tb: '{{secret/1password:op://v/i/f}}',",
			"\t\tc: '{{secret:9bad}}',",
			"\t\td: '{{integration-token:MCP_ONLY}}',",
			"\t\te: '{{secret:FINE}}',",
			'\t} })',
			'\treturn [credential].length',
			'}',
		].join('\n'),
		{ credentials: { MCP_ONLY: { kind: 'mcp', description: 'Owner text.' } } },
	)
	expect(result.changed).toBe(true)
	expect(declaredSlots(result)).toEqual({
		FINE: slot,
		MCP_ONLY: { kind: 'mcp', description: 'Owner text.' },
	})
	expect(result.needsManual.map((finding) => finding.message).sort()).toEqual(
		[
			messages.computed,
			messages.indirectCredential,
			messages.invalidKey,
			messages.kindMismatch,
			messages.vault,
		].sort(),
	)
	expect(
		result.needsManual.every((finding) => finding.path === 'index.ts'),
	).toBe(true)
})

test('0013 reads a nested package from its source root', async () => {
	const files = {
		'package.json': '{ "name": "repo-root", "private": true }\n',
		'packages/demo/package.json': manifest(),
		'packages/demo/index.ts':
			"export default () => fetch('https://x.test?k={{secret:K}}')",
		'packages/other/index.ts':
			"export default () => fetch('https://x.test?k={{secret:OTHER}}')",
	}
	const nestedContext = {
		...packageContext,
		manifestPath: 'packages/demo/package.json',
		sourceRoot: '/packages/demo/',
	}
	const result = await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				files,
				nestedContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
	expect(result).toMatchObject({
		changed: true,
		changedPaths: ['packages/demo/package.json'],
		needsManual: [],
	})
	expect(result.files['package.json']).toBe(files['package.json'])
	expect(
		JSON.parse(result.files['packages/demo/package.json']!).kody.credentials,
	).toEqual({ K: slot })
	const rootKeyed = await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				{
					'package.json': manifest(),
					'index.ts': files['packages/demo/index.ts'],
				},
				nestedContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
	expect(rootKeyed.changedPaths).toEqual(['package.json'])
	expect(declaredSlots(rootKeyed)).toEqual({ K: slot })
	const sourceRelativeManifest = await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				{
					'package.json': manifest(),
					'index.ts': files['packages/demo/index.ts'],
				},
				{ ...nestedContext, manifestPath: 'package.json' },
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
	expect(sourceRelativeManifest.changedPaths).toEqual(['package.json'])
	expect(declaredSlots(sourceRelativeManifest)).toEqual({ K: slot })
})

test('0013 does not declare names read from a module it cannot parse', async () => {
	const result = await transform(
		[
			"// createAuthenticatedFetch('commented') is not a call",
			'export default async function run( {',
		].join('\n'),
	)
	expect(result).toMatchObject({
		changed: false,
		needsManual: [
			{
				path: 'index.ts',
				message: messages.unparsedModule,
			},
		],
	})
})

test('0013 keeps manifest indentation, other kody fields, and is idempotent', async () => {
	const files = {
		'package.json': manifest(
			{ jobs: { tick: { handler: './tick.ts' } } },
			'  ',
		),
		'index.ts': "export default () => fetch('https://x.test?k={{secret:K}}')",
	}
	const once = await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				files,
				packageContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
	expect(once.files['package.json']).toContain('\n  "name"')
	expect(JSON.parse(once.files['package.json']!).kody).toMatchObject({
		jobs: { tick: { handler: './tick.ts' } },
		credentials: { K: slot },
	})
	expect(
		await runEdge(
			Effect.suspend(() => {
				const codemodOutput = declareCredentialNeedsCodemod.detect(
					files,
					packageContext,
				)
				return Effect.isEffect(codemodOutput)
					? codemodOutput
					: Effect.succeed(codemodOutput)
			}),
		),
	).toEqual([{ path: 'package.json', message: messages.declare }])
	const twice = await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				once.files,
				packageContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
	expect(twice).toMatchObject({ changed: false, needsManual: [] })
	expect(
		await runEdge(
			Effect.suspend(() => {
				const codemodOutput = declareCredentialNeedsCodemod.detect(
					once.files,
					packageContext,
				)
				return Effect.isEffect(codemodOutput)
					? codemodOutput
					: Effect.succeed(codemodOutput)
			}),
		),
	).toEqual([])
})

test('0013 reports an invalid manifest without writing', async () => {
	const result = await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				{
					'package.json': '{ not json',
					'index.ts': "export default () => '{{secret:K}}'",
				},
				packageContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
	expect(result).toMatchObject({
		changed: false,
		needsManual: [
			{
				path: 'package.json',
				message: messages.invalidManifest,
			},
		],
	})
})

test('0013 findings never carry credential names', async () => {
	const findings = await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.detect(
				{
					'package.json': manifest(),
					'index.ts':
						"export default (n: string) => ['{{secret:SECRET_NAME_123}}', `{{secret:${n}}}`]",
				},
				packageContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
	expect(findings.length).toBeGreaterThan(0)
	for (const finding of findings) {
		expect(finding.message).not.toContain('SECRET_NAME_123')
	}
})

const prefixSlot = {
	description:
		'Used by this package by name: this name, or this name, a hyphen, then an account or purpose. Declared automatically from its source; describe what it is for.',
	prefix: true,
}

async function transformFiles(
	sources: Record<string, string>,
	kody: Record<string, unknown> = {},
) {
	return await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				{ 'package.json': manifest(kody), ...sources },
				packageContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
}

test('0013 does not read typeof credential in a type as passing it around', async () => {
	// The @kody/github shape: one declared key, and a client type.
	const source = [
		"import { credential, credentials } from 'kody:runtime'",
		'type GithubCredentialClient = Awaited<ReturnType<typeof credential>>',
		'type Many = ReturnType<typeof credentials>',
		'export type Opener = typeof credential',
		'let cached: GithubCredentialClient | undefined',
		'export async function client(): Promise<GithubCredentialClient> {',
		"	if (typeof credential !== 'function') throw new Error('no runtime')",
		'	return (cached ??= await credential("github"))',
		'}',
	].join('\n')
	const result = await transform(source, {
		credentials: { github: { description: 'GitHub.' } },
	})
	expect(result.changed).toBe(false)
	expect(result.needsManual).toEqual([])

	const passed = await transform(
		`${source}\nexport const open = credential\nexport const all = [credentials]`,
		{ credentials: { github: { description: 'GitHub.' } } },
	)
	expect(passed.needsManual).toEqual([
		{ path: 'index.ts', message: messages.indirectCredential },
	])
})

test('0013 declares a prefix slot for a provider-purpose convention and reports an unchecked override', async () => {
	// The @kody/google shape: default `google`, or `google-<purpose>`.
	const result = await transformFiles({
		'index.ts': [
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"import { resolveGoogleAccount } from './accounts.ts'",
			'export async function listFiles(params: { account?: string }) {',
			'	const account = resolveGoogleAccount(params)',
			'	const fetch = createAuthenticatedFetch(account.integrationName)',
			"	return await fetch('https://www.googleapis.com/drive/v3/files')",
			'}',
		].join('\n'),
		'accounts.ts': [
			"export const DEFAULT_GOOGLE_INTEGRATION = 'google'",
			'function normalizeIntegrationName(value: string) {',
			"	return value.trim().toLowerCase().replace(/[\\s_]+/g, '-')",
			'}',
			'export function describeGoogleAccount(integrationName: string) {',
			'	const name = normalizeIntegrationName(integrationName)',
			'	return { integrationName: name, label: `Google (${name})` }',
			'}',
			'export function resolveGoogleAccount(raw: { integration?: string; account?: string } = {}) {',
			'	const explicit = raw.integration',
			'	if (explicit && explicit.trim()) return describeGoogleAccount(explicit)',
			'	const account = raw.account?.trim()',
			"	if (!account || account === 'default') {",
			'		return describeGoogleAccount(DEFAULT_GOOGLE_INTEGRATION)',
			'	}',
			'	const normalized = normalizeIntegrationName(account)',
			'	return describeGoogleAccount(`${DEFAULT_GOOGLE_INTEGRATION}-${normalized}`)',
			'}',
		].join('\n'),
	})
	expect(declaredSlots(result)).toEqual({ google: prefixSlot })
	// `raw.integration` reaches the fetch with nothing checking it.
	expect(result.needsManual).toEqual([
		{ path: 'index.ts', message: messages.computed },
	])

	const again = await runEdge(
		Effect.suspend(() => {
			const codemodOutput = declareCredentialNeedsCodemod.transform(
				result.files,
				packageContext,
			)
			return Effect.isEffect(codemodOutput)
				? codemodOutput
				: Effect.succeed(codemodOutput)
		}),
	)
	expect(again.changed).toBe(false)
	expect(again.needsManual).toEqual(result.needsManual)
})

test('0013 declares a prefix slot for each catalog prefix a secret name is built from', async () => {
	// The @kody/ai shape: a closed prefix set, plus `prefix-account`.
	const result = await transformFiles(
		{
			'index.ts': [
				"import { secretNameFor, secretPlaceholder } from './validation.ts'",
				'const providers = {',
				"	openai: { secretPrefix: 'openaiApiKey' as const },",
				"	anthropic: { secretPrefix: 'anthropicApiKey' as const },",
				'}',
				'export async function chat(input: { provider: keyof typeof providers; account?: string; apiKeySecret?: string }) {',
				'	const provider = providers[input.provider]',
				'	const secretName = secretNameFor(provider.secretPrefix, input.account, input.apiKeySecret)',
				"	return await fetch('https://api.example.com', {",
				'		headers: { authorization: `Bearer ${secretPlaceholder(secretName)}` },',
				'	})',
				'}',
			].join('\n'),
			'validation.ts': [
				"const SECRET_PREFIXES = ['openaiApiKey', 'anthropicApiKey'] as const",
				'type SecretPrefix = (typeof SECRET_PREFIXES)[number]',
				'export function secretNameFor(prefix: SecretPrefix, account?: string, override?: string) {',
				'	if (override != null && override.trim()) {',
				'		const name = override.trim()',
				"		if (!SECRET_PREFIXES.some((item) => name === item || name.startsWith(item + '-'))) {",
				"			throw new Error('apiKeySecret is not allowed.')",
				'		}',
				'		return name',
				'	}',
				'	const label = account?.trim()',
				"	return label ? prefix + '-' + label : prefix",
				'}',
				'export function secretPlaceholder(secretName: string) {',
				"	return '{{secret:' + secretName + '}}'",
				'}',
			].join('\n'),
		},
		{
			credentials: { openaiApiKey: { kind: 'secret', description: 'OpenAI.' } },
		},
	)
	expect(declaredSlots(result)).toEqual({
		openaiApiKey: { kind: 'secret', description: 'OpenAI.', prefix: true },
		anthropicApiKey: prefixSlot,
	})
	// `secretNameFor` is exported, so a caller outside could pass any prefix.
	expect(result.needsManual).toEqual([
		{ path: 'validation.ts', message: messages.computed },
	])
})

test('0013 declares a prefix written into the placeholder and a concatenated one', async () => {
	const result = await transformFiles({
		'index.ts': [
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"const PREFIX = 'linear'",
			'function connect(workspace: string) {',
			"	return createAuthenticatedFetch(PREFIX + '-' + workspace)",
			'}',
			"export const team = () => connect('team')",
			'export const header = (env: string) => `Bearer {{secret:stripe-${env}}}`',
		].join('\n'),
	})
	expect(declaredSlots(result)).toEqual({
		linear: prefixSlot,
		stripe: prefixSlot,
	})
	expect(result.needsManual).toEqual([])
})

test('0013 declares a literal default and still leaves an unbounded name for the owner', async () => {
	// The @kody/slack shape: default `slack`, or any string the caller passes.
	const result = await transformFiles({
		'index.ts': [
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			'function resolveIntegrationName(name?: string) {',
			"	return name?.trim() || 'slack'",
			'}',
			'export function post(input: { integration?: string; token?: string }) {',
			'	const slack = createAuthenticatedFetch(resolveIntegrationName(input.integration))',
			"	const header = `Bearer {{secret:${input.token ?? 'cloudflareApiToken'}}}`",
			'	return { slack, header }',
			'}',
		].join('\n'),
	})
	expect(declaredSlots(result)).toEqual({
		cloudflareApiToken: slot,
		slack: slot,
	})
	expect(result.needsManual).toEqual([
		{ path: 'index.ts', message: messages.computed },
	])
})

test('0013 clears a name that only takes literal values and invents no prefix', async () => {
	const closed = await transformFiles({
		'index.ts': [
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"const name = process.env.STAGING ? 'acme-staging' : 'acme'",
			'export const api = createAuthenticatedFetch(name)',
		].join('\n'),
	})
	expect(declaredSlots(closed)).toEqual({ acme: slot, 'acme-staging': slot })
	expect(closed.needsManual).toEqual([])

	const unbounded = await transformFiles({
		'index.ts': [
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			'export function api(name: string, region: string) {',
			'	const a = createAuthenticatedFetch(name)',
			'	const b = createAuthenticatedFetch(`${name}-${region}`)',
			"	const c = `{{secret:${region + 'Key'}}}`",
			'	return { a, b, c }',
			'}',
		].join('\n'),
	})
	expect(unbounded.changed).toBe(false)
	expect(unbounded.needsManual).toEqual([
		{ path: 'index.ts', message: messages.computed },
	])
})

test('0013 treats a name under a declared prefix slot as declared', async () => {
	const result = await transformFiles(
		{
			'index.ts': [
				"import { createAuthenticatedFetch } from 'kody:runtime'",
				"export const work = createAuthenticatedFetch('google-work')",
				"export const key = '{{secret:google-work}}'",
				"export const other = createAuthenticatedFetch('github')",
			].join('\n'),
		},
		{
			credentials: {
				google: { kind: 'oauth', description: 'Google.', prefix: true },
			},
		},
	)
	expect(Object.keys(declaredSlots(result))).toEqual(['google', 'github'])
	expect(result.needsManual).toEqual([
		{ path: 'index.ts', message: messages.kindMismatch },
	])
})

test('0013 does not read a parameter that shadows a module constant as that constant', async () => {
	const result = await transformFiles({
		'index.ts': [
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"const name = 'acme'",
			'const pick = (name: string) => name',
			'function choose(name: string) {',
			'	return name',
			'}',
			'export function api(input: { a: string; b: string }) {',
			'	return [',
			'		createAuthenticatedFetch(pick(input.a)),',
			'		createAuthenticatedFetch(choose(input.b)),',
			'	]',
			'}',
		].join('\n'),
	})
	// Still reported: the passed names are not the constant.
	expect(result.needsManual).toEqual([
		{ path: 'index.ts', message: messages.computed },
	])
})

test('0013 keeps the prefix when one variable is both the default and the prefix head', async () => {
	const result = await transformFiles({
		'index.ts': [
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			'function connect(provider: string, account?: string) {',
			'	return createAuthenticatedFetch(account ? `${provider}-${account}` : provider)',
			'}',
			"export const linear = (account?: string) => connect('linear', account)",
		].join('\n'),
	})
	expect(declaredSlots(result)).toEqual({ linear: prefixSlot })
	expect(result.needsManual).toEqual([])
})

test('0013 matches a name to the covering prefix slot whose kind fills it', async () => {
	const result = await transformFiles(
		{
			'index.ts': [
				"import { createAuthenticatedFetch } from 'kody:runtime'",
				"export const api = createAuthenticatedFetch('acme-oauth-work')",
				"export const key = '{{secret:acme-billing}}'",
			].join('\n'),
		},
		{
			credentials: {
				acme: { kind: 'secret', description: 'Keys.', prefix: true },
				'acme-oauth': { kind: 'oauth', description: 'OAuth.', prefix: true },
				'acme-billing': { kind: 'oauth', description: 'Billing.' },
			},
		},
	)
	expect(result.changed).toBe(false)
	expect(result.needsManual).toEqual([])
})

test('0013 clears a name the package checks against its prefix before use', async () => {
	const source = (check: string) =>
		[
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"const DEFAULT = 'google'",
			'function resolve(input: { integration?: string; account?: string }) {',
			'	const explicit = input.integration?.trim()',
			'	if (explicit) {',
			check,
			'		return explicit',
			'	}',
			'	return input.account ? `${DEFAULT}-${input.account}` : DEFAULT',
			'}',
			'export function files(input: { integration?: string; account?: string }) {',
			'	return createAuthenticatedFetch(resolve(input))',
			'}',
		].join('\n')
	const checked = await transformFiles({
		'index.ts': source(
			"		if (explicit !== DEFAULT && !explicit.startsWith(DEFAULT + '-')) throw new Error('Not a Google account.')",
		),
	})
	expect(declaredSlots(checked)).toEqual({ google: prefixSlot })
	expect(checked.needsManual).toEqual([])

	const unchecked = await transformFiles({ 'index.ts': source('') })
	expect(declaredSlots(unchecked)).toEqual({ google: prefixSlot })
	expect(unchecked.needsManual).toEqual([
		{ path: 'index.ts', message: messages.computed },
	])
})

test('0013 does not read a return inside a nested callback as the return of the helper', async () => {
	const result = await transformFiles({
		'index.ts': [
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			'function pick(labels: Array<string>) {',
			"	labels.map((label) => { return 'not a slot: ' + label })",
			"	return 'acme'",
			'}',
			'export const api = (labels: Array<string>) => createAuthenticatedFetch(pick(labels))',
		].join('\n'),
	})
	expect(declaredSlots(result)).toEqual({ acme: slot })
	expect(result.needsManual).toEqual([])
})

test('0013 does not declare plain strings passed to unrelated helpers', async () => {
	const result = await transform(
		[
			"const API_KEY_SECRET = 'calComApiKey'",
			'function hasHeader(headers, name) {',
			'	return Object.keys(headers).some((key) => key.toLowerCase() === name)',
			'}',
			'function assertSecretName(name) {',
			"	if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error('bad name')",
			'	return name',
			'}',
			'function resolveSecretName(input = {}) {',
			'	if (input.secretName) return assertSecretName(input.secretName.trim())',
			'	if (input.account) return assertSecretName(`${API_KEY_SECRET}-${input.account}`)',
			'	return API_KEY_SECRET',
			'}',
			'export async function call(input = {}) {',
			"	const headers = { 'content-type': 'application/json' }",
			"	if (!hasHeader(headers, 'content-type')) headers.accept = 'x'",
			'	return fetch("https://api.cal.com/v2/me", {',
			'		headers: { ...headers, Authorization: `Bearer {{secret:${resolveSecretName(input)}|scope=user}}` },',
			'	})',
			'}',
		].join('\n'),
	)
	expect(declaredSlots(result)).toEqual({
		calComApiKey: {
			description:
				'Used by this package by name: this name, or this name, a hyphen, then an account or purpose. Declared automatically from its source; describe what it is for.',
			prefix: true,
		},
	})
})

test('0013 does not declare a literal an unrelated object holds in a field of the same name', async () => {
	const result = await transform(
		[
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"const DEFAULT = 'google'",
			'function describe(name) {',
			"	const purpose = name.startsWith('google-') ? name.slice(7) : null",
			"	return { account: purpose ?? 'default', integrationName: name }",
			'}',
			'function resolveAccount(input = {}) {',
			'	const account = input.account?.trim()',
			'	if (!account) return describe(DEFAULT)',
			"	return describe('google-' + account)",
			'}',
			'export async function request(input) {',
			'	const account = resolveAccount(input)',
			'	return await createAuthenticatedFetch(account.integrationName)',
			'}',
		].join('\n'),
	)
	expect(Object.keys(declaredSlots(result))).toEqual(['google'])
})

test('0013 reads a shared helper only through the call it traces', async () => {
	const result = await transform(
		[
			"import { secretHeaders } from 'kody:runtime'",
			'function requireString(value, label) {',
			'	const trimmed = String(value).trim()',
			'	if (!trimmed) throw new Error(label)',
			'	return trimmed',
			'}',
			"export const path = requireString('/tickets', 'path')",
			"export const host = requireString('acme', 'subdomain')",
			'export function auth(input = {}) {',
			"	const secretName = input.account ? requireString('zendeskApiToken-' + input.account, 'account') : 'zendeskApiToken'",
			'	return secretHeaders.basic({ usernameSecret: secretName, passwordSecret: secretName })',
			'}',
		].join('\n'),
	)
	expect(Object.keys(declaredSlots(result))).toEqual(['zendeskApiToken'])
})

test('0013 keeps same-named variables in separate blocks apart', async () => {
	const result = await transform(
		[
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			'export async function run(input = {}) {',
			"	if (input.debug) { const name = 'not-a-credential'; console.log(name) }",
			"	const name = input.account ? 'slack-' + input.account : 'slack'",
			'	{',
			'		return await createAuthenticatedFetch(name)',
			'	}',
			'}',
		].join('\n'),
	)
	expect(Object.keys(declaredSlots(result))).toEqual(['slack'])
})

test('0013 reads a helper default only for a call that leaves the argument out', async () => {
	const passed = await transform(
		[
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"function pick(name = 'fallback') { return name }",
			"export async function run() { return await createAuthenticatedFetch(pick('slack')) }",
		].join('\n'),
	)
	expect(Object.keys(declaredSlots(passed))).toEqual(['slack'])
	const omitted = await transform(
		[
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"function pick(name = 'slack') { return name }",
			"export const other = pick('other')",
			'export async function run() { return await createAuthenticatedFetch(pick()) }',
		].join('\n'),
	)
	expect(Object.keys(declaredSlots(omitted))).toEqual(['slack'])
})

test('0013 keeps a helper default for an argument that can be undefined, and reads arguments before a spread', async () => {
	const result = await transform(
		[
			"import { createAuthenticatedFetch } from 'kody:runtime'",
			"function pick(name = 'slack', ...rest) { return name }",
			'export async function run(input) {',
			"	await createAuthenticatedFetch(pick('github', ...input.extra))",
			'	return await createAuthenticatedFetch(pick(undefined))',
			'}',
		].join('\n'),
	)
	expect(Object.keys(declaredSlots(result)).sort()).toEqual(['github', 'slack'])
})
