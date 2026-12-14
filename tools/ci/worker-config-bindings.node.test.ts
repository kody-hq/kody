import { expect, test } from 'vitest'
import { resolveEmailSendingEventSubscriptionDomains } from './production-resources.ts'

test.each([
	['kody.codes', 'kody.codes', [{ domain: 'kody.codes', kind: 'user' }]],
	[
		'inbox.kody.codes',
		'kody.codes',
		[
			{ domain: 'inbox.kody.codes', kind: 'user' },
			{ domain: 'kody.codes', kind: 'system' },
		],
	],
	[
		'Inbox.Kody.Codes.',
		'KODY.CODES',
		[
			{ domain: 'inbox.kody.codes', kind: 'user' },
			{ domain: 'kody.codes', kind: 'system' },
		],
	],
] as const)(
	'normalizes and deduplicates subscriptions for %s and %s',
	(userDomain, systemDomain, expected) => {
		expect(
			resolveEmailSendingEventSubscriptionDomains({ userDomain, systemDomain }),
		).toEqual(expected)
	},
)
