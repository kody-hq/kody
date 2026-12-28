import { loadModuleSourceParser } from '#worker/module-source.ts'
import { expect, expectTypeOf, test } from 'vitest'
import {
	type WebhookSignedPayload,
	webhookSignedPayloadValues,
} from '@kody-internal/shared/webhook-signed-payload.ts'
import type { PackageWebhookListItem } from '#universal/loader-data.ts'
import type { WebhookVerificationConfig } from '#worker/webhooks/types.ts'
import {
	buildPackageSearchProjection,
	getPackageAppAssetsDeclaration,
	getPackageAppAssetsDirectory,
	getPackageAppClientReadableCookieNames,
	getPackageAppClientEntryPath,
	getPackageAppClientExternals,
	getPackageAppEntryPath,
	getPackageClientExternalsForEntry,
	listPackageEmittedEvents,
	listPackageSubscriptions,
	parseAuthoredPackageJson,
} from './manifest.ts'
import {
	assertKodyDescriptionLength,
	KODY_DESCRIPTION_MAX_LENGTH,
	getPackageWebhookDefinitionSchema,
	getPackageWebhookHmacVerificationSchema,
	getWebhookVerificationPublicSchema,
} from './types.ts'

const parser = await loadModuleSourceParser()

test('subscription sourceOrg must match the scope of a package-emitted topic', () => {
	const parse = (topic: string, sourceOrg?: string) =>
		parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@example/receiver',
				kody: {
					description: 'Receive an event.',
					subscriptions: {
						[topic]: { handler: './src/receive.ts', sourceOrg },
					},
				},
			}),
		})
	expect(
		listPackageSubscriptions(parse('@acme/redesign.queued', 'acme')),
	).toMatchObject([{ topic: '@acme/redesign.queued', sourceOrg: 'acme' }])
	expect(
		listPackageSubscriptions(parse('@acme/redesign.queued'))[0],
	).not.toHaveProperty('sourceOrg')
	expect(() => parse('@acme/redesign.queued', 'unrelated')).toThrow(
		/sourceOrg must match/,
	)
	expect(() => parse('repo.pushed', 'acme')).toThrow(/sourceOrg must match/)
})

test('manifest and public webhook verification share the signed payload enum and types', () => {
	const authored =
		getPackageWebhookHmacVerificationSchema().shape.signedPayload.unwrap()
	const publicOutput = getWebhookVerificationPublicSchema()
		.unwrap()
		.options[0].shape.signedPayload.unwrap()
	expect(authored.options).toEqual(webhookSignedPayloadValues)
	expect(publicOutput).toBe(authored)

	type LoaderHmac = Extract<
		PackageWebhookListItem['verification'],
		{ type: 'hmac-sha1' | 'hmac-sha256' }
	>
	expectTypeOf<LoaderHmac['signedPayload']>().toEqualTypeOf<
		WebhookSignedPayload | undefined
	>()
	expectTypeOf<WebhookVerificationConfig['signedPayload']>().toEqualTypeOf<
		WebhookSignedPayload | undefined
	>()
})

test('Standard Webhooks requires all replay headers and the fixed symmetric scheme', () => {
	const webhook = {
		name: 'incoming',
		export: './incoming',
		verification: {
			type: 'hmac-sha256',
			header: 'webhook-signature',
			encoding: 'base64',
			secretName: 'signing-key',
			profile: 'standard-webhooks',
		},
		replay: {
			deliveryIdHeader: 'webhook-id',
			timestampHeader: 'webhook-timestamp',
			timestampFormat: 'unix-seconds',
		},
	}
	expect(getPackageWebhookDefinitionSchema().safeParse(webhook).success).toBe(
		true,
	)
	expect(
		getPackageWebhookDefinitionSchema().safeParse({
			...webhook,
			replay: undefined,
		}).success,
	).toBe(false)
	for (const change of [
		{ deliveryIdHeader: 'Webhook-Signature' },
		{ toleranceSeconds: 301 },
		{ timestampFormat: 'unix-millis' },
	]) {
		expect(
			getPackageWebhookDefinitionSchema().safeParse({
				...webhook,
				replay: { ...webhook.replay, ...change },
			}).success,
		).toBe(false)
	}
})

function parse(
	name: string,
	kody: Record<string, unknown> = {},
	{
		exports = { '.': './index.ts' },
		...options
	}: {
		exports?: unknown
		expectedPackageScope?: string
		mode?: 'authoring' | 'published'
	} = {},
) {
	return parseAuthoredPackageJson({
		content: JSON.stringify({
			name,
			exports,
			kody: {
				id: name.split('/').pop(),
				description: 'Test package',
				...kody,
			},
		}),
		manifestPath: 'package.json',
		...options,
	})
}

test('parseAuthoredPackageJson rejects retrievers but published manifests ignore them', () => {
	const retrievers = {
		notes: {
			export: './notes',
			name: 'Notes',
			description: 'Searches saved notes.',
			scopes: ['search'],
		},
	}
	expect(() => parse('@kentcdodds/notes', { retrievers })).toThrow(
		'Invalid package.json:\nkody.retrievers was removed; package retrievers no longer run during search or context enrichment. Delete the kody.retrievers block (keep the export if other code still calls it).',
	)
	const published = parse(
		'@kentcdodds/notes',
		{ retrievers },
		{ mode: 'published' },
	)
	expect(published.kody).not.toHaveProperty('retrievers')
})

const sentryExports = {
	exports: { './handle-sentry-webhook': './src/handle-sentry-webhook.ts' },
}
const sentryHook = (extra: Record<string, unknown> = {}) => ({
	webhooks: [{ name: 'sentry', export: './handle-sentry-webhook', ...extra }],
})
const hmac = (header: string, secretName: string) => ({
	type: 'hmac-sha256',
	header,
	secretName,
	encoding: 'hex',
})
const webhookDefaults = {
	description: null,
	responseMode: 'ack',
	inputMode: 'request',
	rateLimitPerMinute: 60,
	verification: null,
	replay: null,
	challenge: null,
}
const discordEvent = { description: 'A Discord message was created.' }
const messageIdSchema = {
	type: 'object',
	properties: { messageId: { type: 'string', minLength: 1 } },
	required: ['messageId'],
	additionalProperties: false,
}

test('kody.app.desktop declares an install icon and a menu-bar page inside the app', () => {
	const manifest = parse('@kentcdodds/weather', {
		app: {
			entry: './src/app.ts',
			desktop: {
				icon: '/icons/icon-512.png',
				menuBar: { path: '/menubar', tooltip: 'Weather now' },
			},
		},
	})
	expect(manifest.kody.app?.desktop).toEqual({
		icon: '/icons/icon-512.png',
		menuBar: { path: '/menubar', tooltip: 'Weather now' },
	})
	for (const desktop of [
		{ icon: 'https://evil.example/icon.png' },
		{ icon: '//evil.example/icon.png' },
		{ menuBar: { path: 'menubar' } },
		{ menuBar: { path: '/menubar', size: '360x480' } },
		{ window: true },
	])
		expect(() =>
			parse('@kentcdodds/weather', {
				app: { entry: './src/app.ts', desktop },
			}),
		).toThrow()
})

test('kody.app.desktop validates native window settings and declarative menus', () => {
	const desktop = {
		name: 'Trash Game',
		window: {
			width: 900,
			height: 680,
			minWidth: 480,
			minHeight: 320,
			resizable: false,
			titleBarStyle: 'hiddenInset',
		},
		backgroundColor: '#120a24',
		menu: [
			{ label: 'Scores', path: '/scores?period=week' },
			{ type: 'separator' },
			{ role: 'copy' },
		],
	}
	const parseDesktop = (input: unknown) =>
		parse('@example/trash-game', {
			app: { entry: './src/app.ts', desktop: input },
		}).kody.app?.desktop
	expect(parseDesktop(desktop)).toEqual(desktop)
	for (const invalid of [
		{ name: ' ' },
		{ name: 'one\u0000two' },
		{ window: { width: 0 } },
		{ window: { maxHeight: 900 } },
		{ window: { minHeight: 241.5 } },
		{ window: { titleBarStyle: 'custom' } },
		{ backgroundColor: 'red' },
		{ backgroundColor: '#fff' },
		{ menu: [{ label: 'Outside', path: '//example.com' }] },
		{ menu: [{ label: 'Outside', path: '/%2e%2e/other' }] },
		{ menu: [{ role: 'quit' }] },
		{ menu: [{ role: 'copy', click: 'show-secret' }] },
		{ menu: Array.from({ length: 21 }, () => ({ type: 'separator' })) },
	])
		expect(() => parseDesktop(invalid)).toThrow(/Invalid package\.json/)
})

test('parseAuthoredPackageJson accepts kody.app.client and kody.app.assets next to the Worker entry', () => {
	const manifest = parse('@kentcdodds/browser-app', {
		app: {
			entry: './src/app.ts',
			client: './src/client.tsx',
			assets: './public/',
		},
	})
	expect(manifest.kody.app).toEqual({
		entry: './src/app.ts',
		client: './src/client.tsx',
		assets: './public/',
	})
	expect(getPackageAppEntryPath(manifest)).toBe('src/app.ts')
	expect(getPackageAppClientEntryPath(manifest)).toBe('src/client.tsx')
	expect(getPackageAppAssetsDirectory(manifest)).toBe('public')
	expect(getPackageAppAssetsDeclaration(manifest)).toEqual({
		directory: 'public',
		immutablePrefixes: [],
	})
	expect(getPackageAppClientExternals(manifest)).toEqual([])

	const workerOnly = parse('@kentcdodds/worker-app', {
		app: { entry: './src/app.ts' },
	})
	expect(workerOnly.kody.app).toEqual({ entry: './src/app.ts' })
	expect(getPackageAppClientEntryPath(workerOnly)).toBeNull()
	expect(getPackageAppAssetsDirectory(workerOnly)).toBeNull()

	const withExternals = parse('@kentcdodds/import-map-app', {
		app: {
			entry: './src/app.ts',
			client: {
				entry: './src/client.tsx',
				externals: ['preact', ' lit ', 'preact'],
			},
		},
	})
	expect(getPackageAppClientEntryPath(withExternals)).toBe('src/client.tsx')
	expect(getPackageAppClientExternals(withExternals)).toEqual(['lit', 'preact'])

	// `published` snapshot loads treat leftover kody.app.runtime as inert.
	const published = parse(
		'@kentcdodds/runtime-app',
		{ app: { runtime: 'remix', entry: './app/router.ts' } },
		{ mode: 'published' },
	)
	expect(published.kody.app).toEqual({ entry: './app/router.ts' })
})

test('normalizes immutable asset directory declarations and rejects unsafe paths', () => {
	const assets = (value: unknown) =>
		parse('@kentcdodds/browser-app', {
			app: { entry: './app.ts', assets: value },
		})
	expect(
		getPackageAppAssetsDeclaration(
			assets({
				directory: './public/',
				immutable: ['./chunks/', 'vendor/icons'],
			}),
		),
	).toEqual({
		directory: 'public',
		immutablePrefixes: ['chunks', 'vendor/icons'],
	})
	for (const prefix of [
		'',
		' ',
		'.',
		'../chunks',
		'foo/../chunks',
		'/chunks',
		'C:/chunks',
		'foo//chunks',
		'chunks\\images',
		'**/*.js',
	]) {
		expect(() =>
			assets({ directory: './public', immutable: [prefix] }),
		).toThrow('Invalid package.json')
	}
	expect(() => assets({ directory: 'public', immutable: [] })).toThrow(
		'Invalid package.json',
	)
	expect(() => assets({ directory: '/public', immutable: ['chunks'] })).toThrow(
		'Invalid package.json',
	)
})

test('kody.app.cookies.clientReadable accepts bounded non-empty names', () => {
	const withClientReadable = parse('@kentcdodds/client-readable-cookies', {
		app: {
			entry: './src/app.ts',
			cookies: { clientReadable: [' theme-session '] },
		},
	})
	expect(getPackageAppClientReadableCookieNames(withClientReadable)).toEqual([
		'theme-session',
	])

	const withoutClientReadable = parse('@kentcdodds/default-cookies', {
		app: { entry: './src/app.ts' },
	})
	expect(getPackageAppClientReadableCookieNames(withoutClientReadable)).toEqual(
		[],
	)

	expect(() =>
		parse('@kentcdodds/empty-client-readable-cookie', {
			app: { entry: './src/app.ts', cookies: { clientReadable: [''] } },
		}),
	).toThrow(/Invalid package.json/)
	expect(() =>
		parse('@kentcdodds/too-many-client-readable-cookies', {
			app: {
				entry: './src/app.ts',
				cookies: {
					clientReadable: Array.from({ length: 21 }, (_, i) => `c${i}`),
				},
			},
		}),
	).toThrow(/Invalid package.json/)
})

test('parseAuthoredPackageJson validates scoped package names against kody.id', () => {
	const scope = { expectedPackageScope: 'kentcdodds' }
	const manifest = parse('@kentcdodds/cursor-cloud-agents', {}, scope)
	expect(manifest.name).toBe('@kentcdodds/cursor-cloud-agents')
	expect(manifest.kody.id).toBe('cursor-cloud-agents')

	const omittedKodyId = parse(
		'@kentcdodds/cursor-cloud-agents',
		{ id: undefined },
		scope,
	)
	expect(omittedKodyId.kody.id).toBe('cursor-cloud-agents')

	// Descriptions longer than the write limit still parse (published
	// snapshots); the write path enforces the cap separately.
	const tooLongForWrite = 'a'.repeat(KODY_DESCRIPTION_MAX_LENGTH + 1)
	expect(
		parse('@kentcdodds/long-description', { description: tooLongForWrite }).kody
			.description,
	).toBe(tooLongForWrite)
	expect(() => assertKodyDescriptionLength('a'.repeat(200))).not.toThrow()
	expect(() => assertKodyDescriptionLength('a'.repeat(201))).toThrow(
		/kody\.description must be at most 200 characters/,
	)
})

test('parseAuthoredPackageJson authoring refuses package-app host reserved leaves', () => {
	expect(() => parse('@kentcdodds/packages')).toThrow(
		/reserved for package-app host paths/,
	)
	// Existing published snapshots with a reserved leaf must still load.
	expect(
		parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@kentcdodds/packages',
				private: true,
				exports: { '.': './src/index.ts' },
				kody: { description: 'legacy reserved leaf' },
			}),
			mode: 'published',
		}).kody.id,
	).toBe('packages')
})

test('parseAuthoredPackageJson rejects invalid manifests with a specific error per rule', () => {
	const discordGateway = '@kentcdodds/discord-gateway'
	type Case = [
		name: string,
		kody: Record<string, unknown>,
		error: RegExp | string,
		options?: Parameters<typeof parse>[2],
	]
	const cases: Array<Case> = [
		// Package name / scope.
		[
			'@kentcdodds/cursor-cloud-agents',
			{},
			/must use the authenticated user's package scope "@kody\/\*"/,
			{ expectedPackageScope: 'kody' },
		],
		[
			'@kentcdodds/cursor-cloud-agents',
			{ id: 'follow-up-on-pr-agent' },
			/must use a leaf package name that matches kody\.id "follow-up-on-pr-agent"/,
		],
		['cursor-cloud-agents', {}, /must be a scoped package name/],
		// kody.app.
		['@kentcdodds/bad-app', { app: { client: './src/client.ts' } }, /entry/],
		...['remix', 'fetch', 'vite'].map((runtime): Case => [
			'@kentcdodds/runtime-app',
			{ app: { runtime, entry: './src/app.ts' } },
			/kody\.app\.runtime was removed/,
		]),
		// Whitespace-only paths are rejected up front instead of trimming to an
		// empty entry that publish would then silently skip.
		...[
			{ entry: '  ' },
			{ entry: './src/app.ts', client: ' ' },
			{ entry: './src/app.ts', client: { entry: '\t' } },
			{ entry: './src/app.ts', assets: '  ' },
		].map((app): Case => ['@kentcdodds/runtime-app', { app }, /app/]),
		...['./local.ts', '/abs.js', 'kody:runtime', 'https://esm.sh/preact'].map(
			(external): Case => [
				'@kentcdodds/bad-externals',
				{
					app: {
						entry: './src/app.ts',
						client: { entry: './src/client.ts', externals: [external] },
					},
				},
				/bare package specifiers/,
			],
		),
		// Removed / unsupported extensions.
		[
			'@kentcdodds/shade-automation',
			{ workflows: { 'shade-event': { export: './run-event' } } },
			/kody\.workflows is not a supported field/,
			{ exports: { './run-event': './src/run-event.ts' } },
		],
		[
			'@kentcdodds/discord',
			{ services: { gateway: { entry: './src/services/gateway.ts' } } },
			/kody\.services is not a supported field/,
		],
		// kody.emits.
		[
			discordGateway,
			{ emits: { 'discord.message.created': discordEvent } },
			/must use the scoped form "@scope\/topic\.name"/,
		],
		[
			discordGateway,
			{ emits: { '@other/discord.message.created': discordEvent } },
			/must use the package scope "@kentcdodds"/,
		],
		[
			discordGateway,
			{
				emits: {
					'@kentcdodds/discord.message.created': {
						...discordEvent,
						payloadSchema: { type: 'string' },
					},
				},
			},
			/payloadSchema must declare "type": "object"/,
		],
		[
			discordGateway,
			{
				emits: {
					'@kentcdodds/discord.message.created': {
						...discordEvent,
						payloadSchema: {
							type: 'object',
							properties: {
								messageId: { type: 'string', pattern: '^[0-9]+$' },
							},
						},
					},
				},
			},
			/payloadSchema is not a supported JSON Schema subset/,
		],
		// kody.webhooks.
		[
			'@kentcdodds/sentry-bridge',
			{ webhooks: [{ name: 'sentry', export: './missing-export' }] },
			/export "\.\/missing-export"/,
		],
		[
			'@kentcdodds/sentry-bridge',
			{
				webhooks: [
					{ name: 'sentry', export: './handle-sentry-webhook' },
					{ name: 'sentry', export: './handle-sentry-webhook' },
				],
			},
			/Duplicate webhook name/,
			sentryExports,
		],
		[
			'@kentcdodds/sentry-bridge',
			sentryHook({
				verification: hmac('bad header\nname', 'sentryWebhookSecret'),
			}),
			/header/,
			sentryExports,
		],
		[
			'@kentcdodds/sentry-bridge',
			sentryHook({ rateLimitPerMinute: 601 }),
			/rateLimitPerMinute/,
			sentryExports,
		],
		[
			'@kentcdodds/raycast',
			{ webhooks: [{ name: 'star', export: '*' }] },
			/export "\*"/,
			{ exports: { './search': './src/search.ts' } },
		],
		[
			'@kentcdodds/sentry-bridge',
			sentryHook({
				replay: { timestampHeader: 'X-Timestamp', timestampFormat: 'rfc-2822' },
			}),
			/Unknown webhook replay timestampFormat "rfc-2822"/,
			sentryExports,
		],
		[
			'@kentcdodds/sentry-bridge',
			sentryHook({ challenge: { type: 'unknown-quiz', secretName: 'x' } }),
			/challenge/,
			sentryExports,
		],
		[
			'@kentcdodds/sentry-bridge',
			sentryHook({
				challenge: {
					type: 'subscription-challenge',
					method: 'GET',
					challenge: { in: 'query', key: 'crc_token' },
					prove: {
						kind: 'hmac',
						algorithm: 'hmac-sha256',
						encoding: 'base64',
					},
					respond: { as: 'json-hmac', key: 'response_token' },
				},
			}),
			/secretName/,
			sentryExports,
		],
		[
			'@kentcdodds/sentry-bridge',
			sentryHook({
				challenge: {
					type: 'subscription-challenge',
					method: 'GET',
					challenge: { in: 'query', key: 'crc_token' },
					prove: {
						kind: 'hmac',
						secretName: 'x',
						algorithm: 'hmac-sha256',
						encoding: 'base64',
					},
					respond: { as: 'text' },
				},
			}),
			/prove.kind=hmac requires respond.as=json-hmac/,
			sentryExports,
		],
		[
			'@kentcdodds/sentry-bridge',
			sentryHook({
				challenge: {
					type: 'subscription-challenge',
					method: 'POST',
					challenge: { in: 'json', key: 'challenge' },
					respond: { as: 'json', key: 'challenge' },
				},
			}),
			/when.json/,
			sentryExports,
		],
		[
			'@kentcdodds/sentry-bridge',
			sentryHook({
				challenge: {
					type: 'subscription-challenge',
					method: 'GET',
					challenge: { in: 'query', key: '__proto__' },
					respond: { as: 'text' },
				},
			}),
			/prototype property names|Challenge keys/,
			sentryExports,
		],
	]
	const unmatched = cases.filter(([name, kody, error, options]) => {
		try {
			parse(name, kody, options)
			return true
		} catch (thrown) {
			const message = thrown instanceof Error ? thrown.message : String(thrown)
			return typeof error === 'string'
				? !message.includes(error)
				: !error.test(message)
		}
	})
	expect(unmatched).toEqual([])
})

test('parseAuthoredPackageJson rejects once job schedules with workflow guidance', () => {
	const error = (() => {
		try {
			parse('@kentcdodds/retired-once-job', {
				jobs: {
					reminder: {
						entry: './src/reminder.ts',
						schedule: {
							type: 'once',
							runAt: '2027-01-01T16:00:00Z',
						},
					},
				},
			})
		} catch (caught) {
			return caught instanceof Error ? caught.message : String(caught)
		}
		return ''
	})()

	expect(error).toContain('at kody.jobs.reminder.schedule')
	expect(error).toContain(
		"Job schedule type \"once\" was removed: jobs are recurring (cron or interval). For a one-shot run at a set time, delete this job and start a workflow instead: import { workflows } from 'kody:runtime'; await workflows.create({ exportName: './my-export', runAt: '2027-01-01T16:00:00Z', idempotencyKey: 'my-export:2027-01-01', params: {} }). See https://kody.codes/docs/triggers.",
	)
})

test('published snapshots omit retired once jobs while preserving recurring jobs', () => {
	const manifest = parse(
		'@kentcdodds/legacy-once-job',
		{
			jobs: {
				legacy: {
					entry: './src/legacy.ts',
					schedule: {
						type: 'once',
						runAt: '2027-01-01T16:00:00Z',
					},
				},
				digest: {
					entry: './src/digest.ts',
					schedule: { type: 'interval', every: '1h' },
				},
			},
		},
		{ mode: 'published' },
	)

	expect(Object.keys(manifest.kody.jobs ?? {})).toEqual(['digest'])
	expect(
		parse(
			'@kentcdodds/legacy-once-job',
			{
				jobs: {
					legacy: {
						entry: './src/legacy.ts',
						schedule: {
							type: 'once',
							runAt: '2027-01-01T16:00:00Z',
						},
					},
				},
			},
			{ mode: 'published' },
		).kody.jobs,
	).toEqual({})
})

test('parseAuthoredPackageJson accepts subscriptions, emits, and secret mounts', () => {
	const manifest = parse('@kentcdodds/discord-gateway', {
		secretMounts: {
			discordBotToken: {
				name: 'discordBotTokenKentPersonalAutomation',
				scope: 'user',
			},
		},
		secretProvider: { id: '1password' },
		subscriptions: {
			'discord.message.created': {
				handler: './src/handle-discord-message-created.ts',
				description: 'Personal-history subscriber',
				filters: { channelIds: ['1470913684598423592'] },
			},
		},
		emits: { '@kentcdodds/discord.message.created': discordEvent },
	})

	expect(manifest.kody.secretMounts).toEqual({
		discordBotToken: {
			name: 'discordBotTokenKentPersonalAutomation',
			scope: 'user',
		},
	})
	expect(manifest.kody.secretProvider).toEqual({ id: '1password' })
	expect(manifest.kody.subscriptions).toEqual({
		'discord.message.created': {
			handler: './src/handle-discord-message-created.ts',
			description: 'Personal-history subscriber',
			filters: { channelIds: ['1470913684598423592'] },
		},
	})
	expect(manifest.kody.emits).toEqual({
		'@kentcdodds/discord.message.created': discordEvent,
	})
	expect(listPackageEmittedEvents(manifest)).toEqual([
		{
			topic: '@kentcdodds/discord.message.created',
			...discordEvent,
			payloadSchema: null,
		},
	])

	const withPayloadSchema = parse('@kentcdodds/discord-gateway', {
		emits: {
			'@kentcdodds/discord.message.created': {
				...discordEvent,
				payloadSchema: messageIdSchema,
			},
		},
	})
	expect(listPackageEmittedEvents(withPayloadSchema)).toEqual([
		{
			topic: '@kentcdodds/discord.message.created',
			...discordEvent,
			payloadSchema: messageIdSchema,
		},
	])
})

test('kody.emits mcp: true opts a topic into MCP Events; false or absent does not', () => {
	const manifest = parse('@kentcdodds/discord-gateway', {
		emits: {
			'@kentcdodds/discord.message.created': {
				description: 'A Discord message was created.',
				mcp: true,
			},
			'@kentcdodds/discord.message.deleted': {
				description: 'A Discord message was deleted.',
				mcp: false,
			},
			'@kentcdodds/discord.message.updated': {
				description: 'A Discord message was updated.',
			},
		},
	})
	const emitted = listPackageEmittedEvents(manifest)
	expect(emitted).toEqual([
		{
			topic: '@kentcdodds/discord.message.created',
			description: 'A Discord message was created.',
			payloadSchema: null,
			mcp: true,
		},
		{
			topic: '@kentcdodds/discord.message.deleted',
			description: 'A Discord message was deleted.',
			payloadSchema: null,
		},
		{
			topic: '@kentcdodds/discord.message.updated',
			description: 'A Discord message was updated.',
			payloadSchema: null,
		},
	])
	expect(
		emitted.filter((event) => event.mcp).map((event) => event.topic),
	).toEqual(['@kentcdodds/discord.message.created'])
	expect(() =>
		parse('@kentcdodds/discord-gateway', {
			emits: {
				'@kentcdodds/discord.message.created': {
					description: 'A Discord message was created.',
					mcp: 'yes',
				},
			},
		}),
	).toThrow(/expected boolean[\s\S]*\.mcp/)
})

test('form-sorted webhook signing accepts delivery-ID-only replay and no timestamp', () => {
	const verification = {
		type: 'hmac-sha1',
		header: 'x-form-signature',
		secretName: 'formSigningKey',
		encoding: 'base64',
		signedPayload: 'url.form-sorted',
	}
	for (const replay of [undefined, { deliveryIdHeader: 'x-delivery-id' }]) {
		const manifest = parse(
			'@kentcdodds/sentry-bridge',
			sentryHook({ verification, replay }),
			sentryExports,
		)
		expect(manifest.kody.webhooks?.[0]?.verification).toEqual(verification)
		expect(manifest.kody.webhooks?.[0]?.replay).toEqual(replay)
	}
})

test.each(['received', 'dedupe'] as const)(
	'form-signed webhooks preserve formFields %s',
	(formFields) => {
		const verification = {
			...hmac('x-form-signature', 'formSigningKey'),
			signedPayload: 'url.form-sorted',
			formFields,
		}
		const manifest = parse(
			'@kentcdodds/sentry-bridge',
			sentryHook({ verification }),
			sentryExports,
		)
		expect(manifest.kody.webhooks?.[0]?.verification).toEqual(verification)
	},
)

test('formFields requires form signing', () => {
	expect(() =>
		parse(
			'@kentcdodds/sentry-bridge',
			sentryHook({
				verification: {
					...hmac('x-form-signature', 'formSigningKey'),
					signedPayload: 'body',
					formFields: 'dedupe',
				},
			}),
			sentryExports,
		),
	).toThrow(/verification.formFields requires signedPayload "url.form-sorted"/)
})

test('form-signed webhooks cannot use JSON params mode', () => {
	const verification = {
		...hmac('x-form-signature', 'formSigningKey'),
		signedPayload: 'url.form-sorted',
	}
	expect(() =>
		parse(
			'@kentcdodds/sentry-bridge',
			sentryHook({ verification, inputMode: 'params' }),
			sentryExports,
		),
	).toThrow(
		/Form-signed webhooks receive the request; inputMode "params" requires a JSON body/,
	)
})

test('parseAuthoredPackageJson accepts kody.webhooks with verification, replay, challenge, and trusted rate limits', () => {
	const sentryVerification = hmac(
		'sentry-hook-signature',
		'sentryWebhookSecret',
	)
	const sentry = parse(
		'@kentcdodds/sentry-bridge',
		sentryHook({ responseMode: 'ack', verification: sentryVerification }),
		sentryExports,
	)
	expect(sentry.kody.webhooks).toEqual([
		{
			name: 'sentry',
			export: './handle-sentry-webhook',
			responseMode: 'ack',
			verification: sentryVerification,
		},
	])
	expect(buildPackageSearchProjection(sentry).webhooks).toEqual([
		{
			...webhookDefaults,
			name: 'sentry',
			exportName: './handle-sentry-webhook',
			verification: sentryVerification,
		},
	])

	const urlSecret = parse(
		'@kentcdodds/sentry-bridge',
		sentryHook({ verification: { type: 'url-secret' } }),
		sentryExports,
	)
	expect(urlSecret.kody.webhooks?.[0]?.verification).toEqual({
		type: 'url-secret',
	})
	expect(buildPackageSearchProjection(urlSecret).webhooks).toEqual([
		{
			...webhookDefaults,
			name: 'sentry',
			exportName: './handle-sentry-webhook',
			verification: { type: 'url-secret' },
		},
	])
	expect(() =>
		parse(
			'@kentcdodds/sentry-bridge',
			sentryHook({ verification: { type: 'url-secrets' } }),
			sentryExports,
		),
	).toThrow(/verification/)

	const trusted = parse(
		'@kentcdodds/discord',
		{
			webhooks: [
				{
					name: 'message-created',
					export: './dispatch-message-created',
					responseMode: 'sync',
					inputMode: 'params',
					rateLimitPerMinute: 600,
				},
			],
		},
		{
			exports: {
				'./dispatch-message-created': './src/dispatch-message-created.ts',
			},
		},
	)
	expect(buildPackageSearchProjection(trusted).webhooks).toEqual([
		{
			...webhookDefaults,
			name: 'message-created',
			exportName: './dispatch-message-created',
			responseMode: 'sync',
			inputMode: 'params',
			rateLimitPerMinute: 600,
		},
	])

	const stripeVerification = {
		...hmac('Stripe-Signature', 'stripeWebhookSecret'),
		signedPayload: 'timestamp.body',
	}
	const stripeReplay = {
		timestampHeader: 'Stripe-Signature',
		timestampFormat: 'stripe-signature',
		toleranceSeconds: 300,
	}
	const stripe = parse(
		'@kentcdodds/stripe-bridge',
		{
			webhooks: [
				{
					name: 'stripe',
					export: './handle-stripe-webhook',
					verification: stripeVerification,
					replay: stripeReplay,
				},
			],
		},
		{
			exports: { './handle-stripe-webhook': './src/handle-stripe-webhook.ts' },
		},
	)
	expect(buildPackageSearchProjection(stripe).webhooks).toEqual([
		{
			...webhookDefaults,
			name: 'stripe',
			exportName: './handle-stripe-webhook',
			verification: stripeVerification,
			replay: stripeReplay,
		},
	])

	const xVerification = {
		...hmac('X-Twitter-Webhooks-Signature', 'xConsumerSecret'),
		encoding: 'base64',
		prefix: 'sha256=',
	}
	const xChallenge = {
		type: 'subscription-challenge',
		method: 'GET',
		challenge: { in: 'query', key: 'crc_token' },
		prove: {
			kind: 'hmac',
			secretName: 'xConsumerSecret',
			algorithm: 'hmac-sha256',
			encoding: 'base64',
			prefix: 'sha256=',
		},
		respond: { as: 'json-hmac', key: 'response_token' },
	}
	const x = parse(
		'@kentcdodds/x',
		{
			webhooks: [
				{
					name: 'activity-event',
					export: './activity-event',
					challenge: xChallenge,
					verification: xVerification,
				},
			],
		},
		{ exports: { './activity-event': './src/activity-event.ts' } },
	)
	expect(buildPackageSearchProjection(x).webhooks).toEqual([
		{
			...webhookDefaults,
			name: 'activity-event',
			exportName: './activity-event',
			verification: xVerification,
			challenge: xChallenge,
		},
	])

	const hubChallenge = {
		type: 'subscription-challenge',
		method: 'GET',
		challenge: { in: 'query', key: 'hub.challenge' },
		when: { query: { 'hub.mode': 'subscribe' } },
		prove: {
			kind: 'verify-token',
			in: 'query',
			key: 'hub.verify_token',
			secretName: 'hubVerify',
		},
		respond: { as: 'json', key: 'hub.challenge' },
	} as const
	const hub = parse(
		'@kentcdodds/activity-hub',
		{
			webhooks: [
				{
					name: 'events',
					export: './handle-events',
					challenge: hubChallenge,
				},
			],
		},
		{ exports: { './handle-events': './src/handle-events.ts' } },
	)
	expect(buildPackageSearchProjection(hub).webhooks).toEqual([
		{
			...webhookDefaults,
			name: 'events',
			exportName: './handle-events',
			challenge: hubChallenge,
		},
	])
})

test('buildPackageSearchProjection extracts export metadata, referenced types, and search documents', () => {
	const weatherProjection = buildPackageSearchProjection(
		parse(
			'@kentcdodds/weather-tools',
			{},
			{
				exports: {
					'.': { import: './src/index.ts', types: './src/index.d.ts' },
				},
			},
		),
		{
			files: {
				'src/index.ts':
					'export const ignored = "types file should be preferred for metadata"',
				'src/index.d.ts': `/**
 * Look up the forecast for a city.
 */
export declare function forecast(city: string): Promise<string>

/**
 * Convert Celsius to Fahrenheit.
 */
export declare const celsiusToFahrenheit: (value: number) => number
`,
			},
			parser,
		},
	)

	expect(weatherProjection.exports).toEqual([
		expect.objectContaining({
			subpath: '.',
			runtimeTarget: 'src/index.ts',
			typesPath: 'src/index.d.ts',
			description: 'Look up the forecast for a city.',
			functions: [
				{
					name: 'forecast',
					description: 'Look up the forecast for a city.',
					typeDefinition:
						'export declare function forecast(city: string): Promise<string>',
					referencedTypes: [],
				},
				{
					name: 'celsiusToFahrenheit',
					description: 'Convert Celsius to Fahrenheit.',
					typeDefinition:
						'export declare const celsiusToFahrenheit: (value: number) => number',
					referencedTypes: [],
				},
			],
			referencedTypes: [],
		}),
	])

	const cursorProjection = buildPackageSearchProjection(
		parse(
			'@kentcdodds/cursor-cloud-agents',
			{},
			{
				exports: {
					'./launch-cursor-cloud-agent': {
						import: './src/launch-cursor-cloud-agent.ts',
						types: './src/launch-cursor-cloud-agent.d.ts',
					},
				},
			},
		),
		{
			files: {
				'src/launch-cursor-cloud-agent.d.ts': `type LaunchCursorCloudAgentInput = {
	prompt: string
	repository: RepositoryTarget
	mode?: LaunchMode
	metadata?: Record<string, string>
	createdAt?: Date
}

interface RepositoryTarget {
	owner: string
	repo: string
}

enum LaunchMode {
	Background = 'background',
	Interactive = 'interactive',
}

type UnrelatedLocalType = {
	ignored: boolean
}

/**
 * Launch a Cursor Cloud agent.
 */
export declare function launch(input: LaunchCursorCloudAgentInput): Promise<Response>
`,
			},
			parser,
		},
	)

	const [exportDetail] = cursorProjection.exports
	expect(exportDetail).toMatchObject({
		subpath: './launch-cursor-cloud-agent',
		functions: [
			expect.objectContaining({
				name: 'launch',
				description: 'Launch a Cursor Cloud agent.',
				typeDefinition:
					'export declare function launch(input: LaunchCursorCloudAgentInput): Promise<Response>',
			}),
		],
	})
	expect(
		exportDetail?.referencedTypes.map((type) => [type.name, type.kind]),
	).toEqual([
		['LaunchCursorCloudAgentInput', 'type'],
		['RepositoryTarget', 'interface'],
		['LaunchMode', 'enum'],
	])
	expect(
		exportDetail?.referencedTypes.every((type) => type.definition.length > 0),
	).toBe(true)
	expect(exportDetail?.functions[0]?.referencedTypes).toEqual(
		exportDetail?.referencedTypes,
	)
	const referencedTypeText = exportDetail?.referencedTypes
		.map((type) => type.definition)
		.join('\n')
	for (const excluded of [
		'UnrelatedLocalType',
		'type Record',
		'type Date',
		'interface Response',
	]) {
		expect(referencedTypeText).not.toContain(excluded)
	}

	const mixedProjection = buildPackageSearchProjection(
		parse(
			'@kentcdodds/mixed-runtime-tools',
			{},
			{
				exports: { '.': './src/index.ts' },
			},
		),
		{
			files: {
				'src/index.ts': `type GenericBound = {
	value: string
}

type RenderedInput = {
	value: string
}

/**
 * Package version metadata.
 */
export declare const VERSION: string

export declare const typed: (value: string) => string

export declare const typedGeneric: <T extends RenderedInput>(input: T) => string

/**
 * Runtime formatter.
 */
export const format = (value: string): string => value.trim()

export const genericFormat = <T extends GenericBound>(input: T): string => input.value
`,
			},
			parser,
		},
	)

	expect(mixedProjection.exports[0]?.functions.map((fn) => fn.name)).toEqual([
		'typed',
		'typedGeneric',
		'format',
		'genericFormat',
	])
	expect(
		mixedProjection.exports[0]?.functions
			.find((fn) => fn.name === 'typedGeneric')
			?.referencedTypes.map((type) => type.name),
	).toEqual(['RenderedInput'])
	expect(
		mixedProjection.exports[0]?.referencedTypes.map((type) => type.name),
	).toEqual(['RenderedInput'])

	const oversizedFields = Array.from(
		{ length: 1_500 },
		(_, index) => `	field${index}: string`,
	).join('\n')
	const largeProjection = buildPackageSearchProjection(
		parse(
			'@kentcdodds/large-type-tools',
			{},
			{
				exports: { '.': './src/index.ts' },
			},
		),
		{
			files: {
				'src/index.ts': `type HugeInput = {
${oversizedFields}
}

type SmallInput = {
	value: string
}

export function run(huge: HugeInput, small: SmallInput): string {
	return small.value
}
`,
			},
			parser,
		},
	)
	expect(
		largeProjection.exports[0]?.referencedTypes.map((type) => type.name),
	).toEqual(['SmallInput'])
	expect(
		largeProjection.exports[0]?.referencedTypes.every(
			(type) => type.definition.length > 0,
		),
	).toBe(true)

	const emailProjection = buildPackageSearchProjection(
		parse('@kentcdodds/email-notifier', {
			subscriptions: {
				'email.message.received': {
					handler: './src/handle-received-email.ts',
					description: 'Notify on accepted inbound email',
					filters: { policy_decisions: ['accepted'] },
				},
				'email.message.quarantined': {
					handler: './src/handle-quarantined-email.ts',
				},
			},
		}),
	)
	expect(emailProjection.subscriptions).toEqual([
		{
			topic: 'email.message.quarantined',
			handler: 'src/handle-quarantined-email.ts',
			description: null,
			filters: null,
		},
		{
			topic: 'email.message.received',
			handler: 'src/handle-received-email.ts',
			description: 'Notify on accepted inbound email',
			filters: { policy_decisions: ['accepted'] },
		},
	])
})

test('buildPackageSearchProjection follows local default-export bindings and one-hop imported types', () => {
	const project = (files: Record<string, string>, subpath = '.') =>
		buildPackageSearchProjection(
			parse(
				'@kentcdodds/default-export-tools',
				{},
				{
					exports: {
						[subpath]: `./src/${subpath === '.' ? 'index' : subpath.slice(2)}.ts`,
					},
				},
			),
			{ files: files, parser },
		).exports[0]

	const spotifyExport = project(
		{
			'src/search.ts': `import type { SearchParams } from '../lib/export-types.ts'
import { searchCatalog } from '../lib/search-catalog.ts'
import { loadModuleSourceParser } from '#worker/module-source.ts'

/**
 * Search the Spotify catalog.
 */
async function spotifySearch(params: SearchParams = {}) {
	return await searchCatalog(params)
}

export default spotifySearch
`,
			'lib/export-types.ts': `import type { PagingParams } from './paging.ts'

export type SearchParams = {
	q?: string
	types?: Array<'album' | 'artist' | 'track'>
	limit?: number
	paging?: PagingParams
}

export type UnrelatedExportType = {
	ignored: boolean
}
`,
			'lib/paging.ts': `export type PagingParams = {
	offset?: number
}
`,
			'lib/search-catalog.ts': `export async function searchCatalog(params: { q?: string }) {
	return params
}
`,
		},
		'./search',
	)
	expect(spotifyExport?.functions.map((fn) => fn.name)).toEqual(['default'])
	expect(spotifyExport?.typeDefinition).toContain('spotifySearch')
	// One hop only: PagingParams and UnrelatedExportType are excluded.
	expect(spotifyExport?.referencedTypes.map((type) => type.name)).toEqual([
		'SearchParams',
	])
	expect(spotifyExport?.referencedTypes[0]?.kind).toBe('type')
	expect(spotifyExport?.referencedTypes[0]?.definition).toContain('q?: string')

	const arrowDefaultExport = project({
		'src/index.ts': `import type { SearchParams } from '../lib/export-types.ts'

/**
 * Search with a local arrow binding.
 */
const search = async (params: SearchParams = {}) => params

export default search
`,
		'lib/export-types.ts': `export type SearchParams = {
	q?: string
}
`,
	})
	expect(arrowDefaultExport?.functions[0]?.name).toBe('default')
	expect(arrowDefaultExport?.referencedTypes.map((type) => type.name)).toEqual([
		'SearchParams',
	])

	const jsDocFallbackExport = project({
		'src/index.ts': `async function search(query: string) {
	return query
}

/**
 * Docs live on the export default line.
 */
export default search
`,
	})
	expect(jsDocFallbackExport?.typeDefinition).toContain('search(query: string)')
	expect(jsDocFallbackExport?.description).toBeTruthy()

	expect(
		project({
			'src/index.ts': `import foo from './other.ts'

/**
 * Should not be attributed to an imported re-export.
 */
export default foo
`,
			'src/other.ts': `/**
 * Implemented in another module.
 */
export default async function foo(params: { q: string }) {
	return params
}
`,
		}),
	).toMatchObject({
		description: null,
		typeDefinition: null,
		functions: [],
		referencedTypes: [],
	})

	expect(
		project({
			'src/index.ts': `/**
 * Look up a city forecast.
 */
export async function forecast(city: string): Promise<string> {
	return city
}

export default forecast
`,
		})?.functions,
	).toEqual([expect.objectContaining({ name: 'forecast' })])
})

test('apps sharing a client entry must declare the same externals', () => {
	const parse = (adminExternals: Array<string>) =>
		parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@acme/board',
				kody: {
					id: 'board',
					description: 'Two web apps on one client',
					app: {
						default: {
							entry: './src/app.ts',
							client: { entry: './src/client.ts', externals: ['react'] },
						},
						admin: {
							entry: './src/admin.ts',
							client: { entry: 'src/client.ts', externals: adminExternals },
						},
					},
				},
			}),
			manifestPath: 'package.json',
		})
	expect(() => parse([])).toThrow('declare different client.externals')
	expect(
		getPackageClientExternalsForEntry(parse(['react']), 'src/client.ts'),
	).toEqual(['react'])
})

test('client externals follow the app that owns the entry, and an MCP app has none', () => {
	const manifest = parseAuthoredPackageJson({
		content: JSON.stringify({
			name: '@acme/board',
			kody: {
				id: 'board',
				description: 'Two web apps and an MCP app',
				app: {
					default: {
						entry: './src/app.ts',
						client: { entry: './src/client.ts', externals: ['react'] },
					},
					admin: {
						entry: './src/admin.ts',
						client: { entry: './src/admin-client.ts', externals: ['vue'] },
					},
					panel: { type: 'mcp', client: './src/panel.ts' },
				},
			},
		}),
		manifestPath: 'package.json',
	})
	expect(getPackageClientExternalsForEntry(manifest, 'src/client.ts')).toEqual([
		'react',
	])
	expect(
		getPackageClientExternalsForEntry(manifest, 'src/admin-client.ts'),
	).toEqual(['vue'])
	expect(getPackageClientExternalsForEntry(manifest, 'src/panel.ts')).toEqual(
		[],
	)
})

test('an already parsed manifest must still name a default server app', () => {
	expect(() =>
		parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@acme/board',
				kody: {
					id: 'board',
					description: 'Parsed shape without default',
					apps: { admin: { entry: './src/admin.ts' } },
				},
			}),
			manifestPath: 'package.json',
		}),
	).toThrow('no "default" app')
})

test('parseAuthoredPackageJson treats a missing exports field as no exports', () => {
	const content = JSON.stringify({
		name: '@acme/board',
		kody: {
			id: 'board',
			description: 'Data-only package with an app',
			app: { entry: './src/app.ts' },
		},
	})
	for (const mode of ['authoring', 'published'] as const) {
		const manifest = parseAuthoredPackageJson({
			content,
			manifestPath: 'package.json',
			mode,
		})
		expect(manifest.exports).toEqual({})
		expect(manifest).toEqual(
			parseAuthoredPackageJson({
				content: JSON.stringify({ ...JSON.parse(content), exports: {} }),
				manifestPath: 'package.json',
				mode,
			}),
		)
	}
	expect(() => parse('@acme/board', {}, { exports: null })).toThrow(
		/Invalid package.json/,
	)
})

test('parseAuthoredPackageJson authoring refuses leaves that break the per-app host label', () => {
	expect(() => parse('@kentcdodds/xn')).toThrow(/reads as an internationalized/)
	expect(parse('@kentcdodds/xn', {}, { mode: 'published' }).kody.id).toBe('xn')
	expect(
		parse('@kentcdodds/ai', { app: { entry: './src/app.ts' } }).kody.id,
	).toBe('ai')

	// 49 + 2 + 12 = 63 fits; one more character does not.
	const fits = 'a'.repeat(49)
	const tooLong = 'a'.repeat(50)
	const app = { app: { entry: './src/app.ts' } }
	expect(parse(`@twelve-chars/${fits}`, app).kody.id).toBe(fits)
	expect(() => parse(`@twelve-chars/${tooLong}`, app)).toThrow(
		/is 64 characters, over the 63 character limit.*at most 49 characters/,
	)
	// The limit only applies to packages that serve an app, and never to a
	// published snapshot.
	expect(parse(`@twelve-chars/${tooLong}`).kody.id).toBe(tooLong)
	expect(
		parse(`@twelve-chars/${tooLong}`, app, { mode: 'published' }).kody.id,
	).toBe(tooLong)
})

test('oidc-jwt verification validates at publish and projects as its own scheme', () => {
	const pushExports = { exports: { './push': './src/push.ts' } }
	const pushHook = (verification: Record<string, unknown>) => ({
		webhooks: [{ name: 'push', export: './push', verification }],
	})
	const oidc = {
		type: 'oidc-jwt',
		issuer: 'https://idp.acme.dev',
		jwksUrl: 'https://idp.acme.dev/.well-known/jwks.json',
		audience: 'https://hooks.acme.dev/pubsub-push',
		sub: 'Acme:Push',
		email: 'push-sender@acme.dev',
	}
	const parsed = parse('@acme/pubsub-push', pushHook(oidc), pushExports)
	expect(parsed.kody.webhooks?.[0]?.verification).toEqual(oidc)
	expect(buildPackageSearchProjection(parsed).webhooks).toEqual([
		{
			...webhookDefaults,
			name: 'push',
			exportName: './push',
			verification: oidc,
		},
	])
	const { email: _email, sub: _sub, ...unpinned } = oidc
	expect(
		parse('@acme/pubsub-push', pushHook(unpinned), pushExports).kody
			.webhooks?.[0]?.verification,
	).toEqual(unpinned)

	const rejects = (verification: Record<string, unknown>) =>
		expect(() =>
			parse('@acme/pubsub-push', pushHook(verification), pushExports),
		).toThrow(/verification/)
	rejects({ ...oidc, issuer: undefined })
	rejects({ ...oidc, jwksUrl: undefined })
	rejects({ ...oidc, audience: undefined })
	rejects({ ...oidc, issuer: 'http://idp.acme.dev' })
	rejects({ ...oidc, issuer: 'idp.acme.dev' })
	rejects({ ...oidc, audience: 'pubsub-push' })
	rejects({ ...oidc, jwksUrl: 'http://idp.acme.dev/jwks' })
	rejects({ ...oidc, jwksUrl: 'https://user:pass@idp.acme.dev/jwks' })
	rejects({ ...oidc, jwksUrl: 'https://idp.acme.dev/jwks#keys' })
	rejects({ ...oidc, issuer: 'https://idp.acme.dev#tenant' })
	rejects({ ...oidc, issuer: 'https://idp.acme.dev#' })
	rejects({ ...oidc, jwksUrl: '' })
	rejects({ ...oidc, jwksUrl: 'not a url' })
	const fragmentAudience = {
		...oidc,
		audience: 'https://push.acme.dev/hook#rx',
	}
	expect(
		parse('@acme/pubsub-push', pushHook(fragmentAudience), pushExports).kody
			.webhooks?.[0]?.verification,
	).toEqual(fragmentAudience)
	rejects({ ...oidc, email: 'not-an-email' })
	rejects({ ...oidc, email: '' })
	rejects({ ...oidc, sub: '' })
	rejects({ ...oidc, sub: 123 })
	rejects({ ...oidc, claims: { sub: '123' } })
	rejects({ ...oidc, header: 'x-token' })
	rejects({ ...oidc, type: 'google-oidc' })
})
