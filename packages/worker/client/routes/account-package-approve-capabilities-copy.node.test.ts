import { expect, test } from 'vitest'
import { uniqueReasonLines } from './account-package-approve-capabilities-copy.ts'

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
