import { expect, test, vi } from 'vitest'
import {
	mintOrgToken,
	provisionProductionProbe,
} from './provision-deploy-probe-oauth.ts'

const oauthSecrets = [
	'DEPLOY_PROBE_MCP_CLIENT_ID',
	'DEPLOY_PROBE_MCP_CLIENT_SECRET',
	'DEPLOY_PROBE_MCP_REFRESH_TOKEN',
]
const importer = 'kody:@release-probe-7c25/probe-importer'
const start = '2026-12-06T16:00:00.000Z'
const input = {
	packageImport: importer,
	skipOAuth: true,
	startMeasurement: true,
}

function fixture(stored: Array<string>) {
	return {
		exists: vi.fn((name: string) => stored.includes(name)),
		mintOrgToken: vi.fn((org: string) => `fixture-token-for-${org}`),
		checkBot: vi.fn(),
		storeSecret: vi.fn(async () => {}),
		consent: vi.fn(async () => ['id', 'secret', 'grant'] as const),
		startMeasurement: vi.fn(),
		now: () => new Date(start),
		report: vi.fn(),
	}
}

test('backfills only missing settings using separate narrowly scoped org tokens without OAuth', async () => {
	const ops = fixture(oauthSecrets)
	await provisionProductionProbe(input, ops)
	expect(ops.mintOrgToken.mock.calls).toEqual([
		[
			'kody',
			{
				name: 'Production deployment probe GitHub bot',
				scopes: ['org:execute', 'package:execute', 'integration:use'],
			},
		],
		[
			'release-probe-7c25',
			{
				name: 'Production deployment probe public API',
				scopes: ['org:execute', 'package:read', 'package:execute'],
			},
		],
	])
	expect(ops.checkBot).toHaveBeenCalledBefore(ops.storeSecret)
	expect(ops.checkBot).toHaveBeenCalledWith('fixture-token-for-kody')
	expect(ops.storeSecret.mock.calls).toEqual([
		['DEPLOY_KODY_API_TOKEN', 'fixture-token-for-kody'],
		['DEPLOY_PROBE_API_TOKEN', 'fixture-token-for-release-probe-7c25'],
		['DEPLOY_PROBE_PACKAGE_IMPORT', importer],
	])
	expect(ops.exists).toHaveBeenCalledWith(
		'DEPLOY_PROBE_MEASUREMENT_START',
		'variable',
	)
	expect(ops.startMeasurement).toHaveBeenCalledExactlyOnceWith(start)
	expect(ops.consent).not.toHaveBeenCalled()
	expect(JSON.stringify(ops.report.mock.calls)).not.toContain('fixture-token')
})

test('a repeated run never mints, overwrites, or requests consent', async () => {
	const ops = fixture([
		...oauthSecrets,
		'DEPLOY_KODY_API_TOKEN',
		'DEPLOY_PROBE_API_TOKEN',
		'DEPLOY_PROBE_PACKAGE_IMPORT',
		'DEPLOY_PROBE_MEASUREMENT_START',
	])
	await provisionProductionProbe(
		{ skipOAuth: false, startMeasurement: true },
		ops,
	)
	expect(ops.mintOrgToken).not.toHaveBeenCalled()
	expect(ops.storeSecret).not.toHaveBeenCalled()
	expect(ops.consent).not.toHaveBeenCalled()
	expect(ops.startMeasurement).not.toHaveBeenCalled()
})

test.each([{ stored: [] }, { stored: oauthSecrets.slice(0, 1) }])(
	'skip-consent refuses missing or partial OAuth credentials (%j)',
	async ({ stored }) => {
		const ops = fixture(stored)
		await expect(provisionProductionProbe(input, ops)).rejects.toThrow(
			'OAuth secret set is incomplete',
		)
		expect(ops.consent).not.toHaveBeenCalled()
		expect(ops.storeSecret).not.toHaveBeenCalled()
	},
)

test.each([{ stored: oauthSecrets }, { stored: oauthSecrets.slice(0, 1) }])(
	'explicit replacement requests consent and stores all three OAuth secrets (%j)',
	async ({ stored }) => {
		const ops = fixture([
			...stored,
			'DEPLOY_KODY_API_TOKEN',
			'DEPLOY_PROBE_API_TOKEN',
			'DEPLOY_PROBE_PACKAGE_IMPORT',
		])
		await provisionProductionProbe(
			{ replaceOAuth: true, skipOAuth: false, startMeasurement: false },
			ops,
		)
		expect(ops.consent).toHaveBeenCalledTimes(1)
		expect(ops.storeSecret.mock.calls).toEqual([
			[oauthSecrets[0], 'id'],
			[oauthSecrets[1], 'secret'],
			[oauthSecrets[2], 'grant'],
		])
		expect(ops.mintOrgToken).not.toHaveBeenCalled()
	},
)

test('replacement and skip-consent are mutually exclusive before accessing production', async () => {
	const ops = fixture(oauthSecrets)
	await expect(
		provisionProductionProbe({ ...input, replaceOAuth: true }, ops),
	).rejects.toThrow('Use either --skip-oauth or --replace-oauth, not both.')
	expect(ops.exists).not.toHaveBeenCalled()
	expect(ops.consent).not.toHaveBeenCalled()
	expect(ops.storeSecret).not.toHaveBeenCalled()
})

test('initial setup consents once, stores the complete grant, and leaves measurement optional', async () => {
	const ops = fixture([
		'DEPLOY_KODY_API_TOKEN',
		'DEPLOY_PROBE_API_TOKEN',
		'DEPLOY_PROBE_PACKAGE_IMPORT',
	])
	await provisionProductionProbe(
		{ skipOAuth: false, startMeasurement: false },
		ops,
	)
	expect(ops.consent).toHaveBeenCalledTimes(1)
	expect(ops.storeSecret.mock.calls).toEqual(
		oauthSecrets.map((name, index) => [name, ['id', 'secret', 'grant'][index]]),
	)
	expect(ops.startMeasurement).not.toHaveBeenCalled()
})

test('the public API token is minted only for a verified Owner in the requested org', () => {
	const org = 'release-probe-7c25'
	const token = { name: 'probe', scopes: ['org:execute'] }
	const api = vi.fn<
		(operation: string, org: string, params?: object) => unknown
	>((operation) => {
		if (operation === 'metaGetCurrentUser')
			return { user_id: 'account', org: { slug: org } }
		if (operation === 'orgMemberList')
			return { members: [{ user_id: 'account', role: 'owner' }] }
		return { token: 'fixture-token', org_binding: 'org' }
	})
	expect(mintOrgToken(org, token, api)).toBe('fixture-token')
	expect(api).toHaveBeenLastCalledWith('tokenCreate', org, {
		...token,
		org_binding: 'org',
		lifetime: 'long',
	})
	api
		.mockClear()
		.mockReturnValueOnce({ user_id: 'account', org: { slug: org } })
		.mockReturnValueOnce({ members: [{ user_id: 'account', role: 'member' }] })
	expect(() => mintOrgToken(org, token, api)).toThrow('Sign in as an Owner')
	expect(api).not.toHaveBeenCalledWith('tokenCreate', org, expect.anything())
})
