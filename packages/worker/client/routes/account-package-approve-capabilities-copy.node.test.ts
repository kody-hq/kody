import { expect, test } from 'vitest'
import {
	approvedCapabilitiesPrompt,
	uniqueReasonLines,
} from './account-package-approve-capabilities-copy.ts'

test('the approved capabilities prompt names the package and lists its capabilities without raw ids', () => {
	const payload: Parameters<typeof approvedCapabilitiesPrompt>[0] = {
		package: {
			id: 'private-package-id',
			sourceId: 'private-source-id',
			name: '@kody/mau-chart',
			kodyId: 'mau-chart',
			hasApp: true,
			isInternetVisible: true,
		},
		entries: [
			{
				kind: 'credential',
				name: 'FATHOM_API_KEY',
				credentialId: 'private-credential-id',
				hosts: ['api.usefathom.com'],
				via: [],
			},
			{ kind: 'storage', storageAccess: 'read', hosts: [], via: [] },
			{ kind: 'realtime', anonymousRealtime: 'receive', hosts: [], via: [] },
			{
				kind: 'profile-grant',
				profileGrant: {
					resourceType: 'package',
					resourceId: 'private-resource-id',
					permissions: ['package:read'],
				},
				hosts: [],
				via: [],
			},
		],
		unboundNeeds: [{ needKey: 'analytics', description: '', via: [] }],
		declaredFields: [{ field: 'jobs', via: [] }],
	}
	const prompt = approvedCapabilitiesPrompt(payload)
	expect(prompt.split('\n')).toEqual([
		'I approved the capability set for the Kody package @kody/mau-chart:',
		expect.stringMatching(
			/^- Credential FATHOM_API_KEY: .*api\.usefathom\.com/,
		),
		expect.stringContaining('- Package storage (read only):'),
		expect.stringContaining('- Anonymous realtime:'),
		expect.stringMatching(/^- App access: .*package:read/),
		expect.stringMatching(
			/^- Credential need analytics: .*No credential bound yet/,
		),
		'- Scheduled jobs: This package declares kody.jobs.',
	])
	expect(prompt).not.toContain('private-')
	expect(
		approvedCapabilitiesPrompt({
			...payload,
			entries: [],
			unboundNeeds: [],
			declaredFields: [],
		}),
	).toBe(
		'I approved the capability set for the Kody package @kody/mau-chart. This package uses no credentials or other capabilities.',
	)
})

test('profile grants render as app access with permissions', () => {
	expect(
		uniqueReasonLines(
			[{ kind: 'profile_grant_entry', permissions: ['package:read'] }],
			'app-source',
		),
	).toEqual([
		{
			kind: 'profile_grant_entry',
			text: 'It requests app access (package:read).',
		},
	])
})

test('uniqueReasonLines drops a sentence that several sources share', () => {
	const lines = uniqueReasonLines(
		[
			{ kind: 'storage_entry', sourceId: 'app-source' },
			{ kind: 'storage_entry', sourceId: 'dependency-source' },
			{ kind: 'credential_entry', name: 'token', via: ['app', 'dep'] },
			{ kind: 'storage_entry', sourceId: 'other-source' },
		],
		'app-source',
	)
	expect(lines).toEqual([
		{ kind: 'storage_entry', text: 'It can save and read its own data.' },
		{ kind: 'credential_entry', text: 'Its dependency dep can use token.' },
	])
})
