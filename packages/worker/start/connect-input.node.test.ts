import { expect, test } from 'vitest'
import {
	connectOauthInput,
	connectSecretsInput,
	connectWebhookInput,
} from './connect-input.ts'
import {
	connectSecretsSchema,
	connectWebhookDecisionSchema,
} from './connect-schemas.ts'

test('connect reads preserve first-value and repeated approval query semantics', () => {
	const search =
		'?org=team&org=other&name=ONE&name=TWO&host=a&hosts=b,c&selected=user%3A%3A%3A%3ATOKEN&state=opaque&state=second'
	const input = connectSecretsInput(search)
	expect(input.orgSlug).toBe('team')
	expect(input.selectedSecretId).toBe('user::::TOKEN')
	expect(input.approval.names).toEqual(['ONE', 'TWO'])
	expect(input.approval.hosts).toEqual(['b,c', 'a'])
	expect(new URLSearchParams(input.search).getAll('state')).toEqual([
		'opaque',
		'second',
	])
	expect(
		connectSecretsSchema.safeParse({ ...input, orgSlug: '../other' }).success,
	).toBe(false)
})
test('host and placement approval accept JSON arrays in existing links', () => {
	const search = new URLSearchParams({
		name: JSON.stringify(['first', 'second']),
		hosts: JSON.stringify(['api.example.com', 'files.example.com']),
		placement: JSON.stringify(['query', 'body']),
	})
	const input = connectSecretsInput(search.toString())
	expect(input.approval.names).toEqual(['first', 'second'])
	expect(input.approval.hosts).toEqual(['api.example.com', 'files.example.com'])
	expect(input.placement).toEqual(['query', 'body'])
})

test('OAuth callback and setup fields remain distinct from navigation state', () => {
	expect(connectOauthInput('?code=first&code=second&state=s')).toMatchObject({
		code: 'first',
		provider: undefined,
	})
	expect(connectOauthInput('?provider=work&app=google&org=team')).toMatchObject(
		{ provider: 'work', appSlug: 'google', orgSlug: 'team' },
	)
	expect(
		connectWebhookInput('?handle=%20abc%20&fingerprint=%20def%20'),
	).toMatchObject({ handle: 'abc', fingerprint: 'def' })
})

test('webhook apply decisions carry the link org and reject malformed scope', () => {
	const input = connectWebhookInput('?handle=h&fingerprint=f&org=acme-team')
	expect(input.orgSlug).toBe('acme-team')
	expect(
		connectWebhookDecisionSchema.parse({
			orgSlug: input.orgSlug,
			handle: input.handle,
			fingerprint: input.fingerprint,
		}),
	).toEqual({ orgSlug: 'acme-team', handle: 'h', fingerprint: 'f' })
	expect(
		connectWebhookDecisionSchema.parse({ handle: 'h', fingerprint: 'f' })
			.orgSlug,
	).toBeUndefined()
	for (const search of ['?org=', '?org=../other']) {
		expect(
			connectWebhookDecisionSchema.safeParse({
				orgSlug: connectWebhookInput(search).orgSlug,
				handle: 'h',
				fingerprint: 'f',
			}).success,
		).toBe(false)
	}
})
