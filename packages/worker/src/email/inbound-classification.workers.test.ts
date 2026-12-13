import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { failedSenderAuthenticationReason } from './auth-verdict.ts'
import { resolveInboundEmailClassification } from './inbound-classification.ts'
import { upsertEmailSenderRule } from './sender-rules.ts'
import { ensureEmailTestSchema } from './test-schema.ts'

const dmarcFail =
	'mx.cloudflare.net; dmarc=fail (p=reject) header.from=example.net; spf=fail smtp.mailfrom=example.net; dkim=fail header.d=example.net'
const dmarcPass = 'mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass'
const bothSpfDkimFailNoDmarc =
	'mx.cloudflare.net; spf=fail smtp.mailfrom=example.net; dkim=fail header.d=example.net; dmarc=none'

const accepted = { classification: 'accepted', classificationReason: null }
const failedAuth = {
	classification: 'quarantined',
	classificationReason: failedSenderAuthenticationReason,
}

test.each([
	{
		reason: 'failed DMARC',
		address: 'stranger@example.net',
		authResults: dmarcFail,
		expected: failedAuth,
	},
	{
		reason: 'SPF and DKIM both fail without a DMARC policy',
		address: 'stranger@example.net',
		authResults: bothSpfDkimFailNoDmarc,
		expected: failedAuth,
	},
	{
		reason: 'missing auth results',
		address: 'friend@example.net',
		authResults: null,
		expected: accepted,
	},
])(
	'without a sender rule, $reason yields $expected.classification',
	async ({ address, authResults, expected }) => {
		await ensureEmailTestSchema(env.APP_DB)
		await expect(
			resolveInboundEmailClassification({
				db: env.APP_DB,
				userId: ownerIdFromStored(`class-${crypto.randomUUID()}`),
				fromAddress: address,
				envelopeFrom: address,
				authResults,
			}),
		).resolves.toEqual(expected)
	},
)

const allowFriend = {
	kind: 'address',
	value: 'friend@example.net',
	effect: 'allow',
} as const

test.each([
	{
		reason: 'address allow overrides failed authentication',
		rule: allowFriend,
		from: 'friend@example.net',
		authResults: dmarcFail,
		expected: accepted,
	},
	{
		reason: 'domain allow overrides failed authentication',
		rule: { kind: 'domain', value: 'trusted.example', effect: 'allow' },
		from: 'news@trusted.example',
		authResults: dmarcFail,
		expected: accepted,
	},
	{
		reason: 'address allow accepts authenticated mail',
		rule: allowFriend,
		from: 'friend@example.net',
		authResults: dmarcPass,
		expected: accepted,
	},
	{
		reason: 'address block quarantines authenticated mail',
		rule: { kind: 'address', value: 'blocked@spam.example', effect: 'block' },
		from: 'blocked@spam.example',
		authResults: dmarcPass,
		expected: {
			classification: 'quarantined',
			classificationReason: 'Sender matched block rule blocked@spam.example.',
		},
	},
	{
		reason:
			'allow rules match RFC5322 From even when the envelope sender is allowed',
		rule: {
			kind: 'address',
			value: 'allowed@attacker.example',
			effect: 'allow',
		},
		from: 'victim@bank.example',
		envelope: 'allowed@attacker.example',
		authResults: bothSpfDkimFailNoDmarc,
		expected: failedAuth,
	},
] as const)('$reason', async (fixture) => {
	await ensureEmailTestSchema(env.APP_DB)
	const userId = ownerIdFromStored(`class-rule-${crypto.randomUUID()}`)
	await upsertEmailSenderRule({ db: env.APP_DB, userId, ...fixture.rule })
	await expect(
		resolveInboundEmailClassification({
			db: env.APP_DB,
			userId,
			fromAddress: fixture.from,
			envelopeFrom: fixture.envelope ?? fixture.from,
			authResults: fixture.authResults,
		}),
	).resolves.toEqual(fixture.expected)
})
