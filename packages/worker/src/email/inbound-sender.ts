import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import type { InboundEmailSender } from '#worker/request-context/request-context.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import { normalizeHeaderMailbox } from './address.ts'
import {
	failedSenderAuthenticationReason,
	resolveInboundEmailAuthVerdict,
	type EmailAuthVerdict,
} from './auth-verdict.ts'
import type { EmailMessageRecord } from './types.ts'

export type InboundEmailSenderClassification =
	| InboundEmailSender
	| { kind: 'unverified'; reason: string }

type SenderAccountRow = {
	email: string
	role: OrgRole | null
	stable_user_id: string
	username: string
	email_verified_at: string | null
	suspended_at: string | null
	deleting_at: string | null
}

function addressDomain(address: string | null) {
	if (!address) return null
	const at = address.lastIndexOf('@')
	return at === -1 ? null : address.slice(at + 1)
}

/**
 * A member identity needs the From address itself authenticated. DMARC pass
 * counts only when the stamp's `header.from=` domain is this From address's
 * domain, since the authserv may have read a different From domain than Kody
 * did. Without it, only SPF pass on an envelope sender in the From domain
 * counts. A DKIM pass alone does not: the signing domain is not parsed, so it
 * may belong to anyone, and the envelope sender is attacker-chosen unless SPF
 * vouches for it.
 */
export function authenticatesFromAddress(input: {
	verdict: EmailAuthVerdict
	fromAddress: string
	envelopeFrom: string | null
}) {
	if (!input.verdict.authenticated) return false
	const fromDomain = addressDomain(input.fromAddress)?.toLowerCase() ?? null
	if (
		input.verdict.dmarc === 'pass' &&
		fromDomain !== null &&
		input.verdict.dmarcHeaderFrom === fromDomain
	) {
		return true
	}
	if (input.verdict.spf !== 'pass') return false
	const envelopeDomain = addressDomain(
		input.envelopeFrom ? normalizeHeaderMailbox(input.envelopeFrom) : null,
	)
	return envelopeDomain !== null && envelopeDomain === fromDomain
}

export type InboundSenderLookupCache = Map<
	string,
	Promise<SenderAccountRow | null>
>

function cacheKey(orgId: string, address: string) {
	return JSON.stringify([orgId, address])
}

// Only a live membership can supply a role. An outside grant has no role and
// leaves the same sender classification as a nonmember. Use one indexed
// membership probe per account in the statement, with no separate grant read.
async function loadSenderAccounts(
	db: D1Database,
	orgId: string,
	addresses: Array<string>,
) {
	const { results } = await db
		.prepare(
			`SELECT u.email, u.stable_user_id,u.username,u.email_verified_at,u.suspended_at,u.deleting_at,
      (SELECT m.role FROM org_memberships m
        INNER JOIN orgs o ON o.id=m.org_id
        WHERE m.user_id=u.stable_user_id AND m.org_id=?
        AND m.deleted_at IS NULL${andActiveOrgSql('o')} LIMIT 1) AS role
      FROM users u
      WHERE u.email IN (${addresses.map(() => '?').join(',')})${andLiveDeletedAtSql('u')}`,
		)
		.bind(orgId, ...addresses)
		.all<SenderAccountRow>()
	return new Map(results.map((account) => [account.email, account]))
}

export async function preloadInboundSenders(input: {
	db: D1Database
	orgId: string
	messages: ReadonlyArray<
		Pick<EmailMessageRecord, 'direction' | 'fromAddress' | 'authResults'>
	>
	lookupCache: InboundSenderLookupCache
}) {
	const { db, orgId, messages, lookupCache } = input
	const addresses = new Set<string>()
	for (const message of messages) {
		if (
			message.direction !== 'inbound' ||
			!message.fromAddress ||
			resolveInboundEmailAuthVerdict(message.authResults).suspect
		)
			continue
		const address = normalizeHeaderMailbox(message.fromAddress)
		if (address && !lookupCache.has(cacheKey(orgId, address)))
			addresses.add(address)
	}
	for (const chunk of chunkArray([...addresses], maxD1BoundParameters - 1)) {
		const accounts = await loadSenderAccounts(db, orgId, chunk)
		for (const address of chunk)
			lookupCache.set(
				cacheKey(orgId, address),
				Promise.resolve(accounts.get(address) ?? null),
			)
	}
}

/**
 * Decide who an inbound email to an org's inbox runs as.
 *
 * - The existing auth verdict (#984) gates everything: a suspect message is
 *   unverified and runs nothing.
 * - A From address that is the account email of a current member of the org
 *   is a member claim. It runs as that member only when the account email is
 *   verified, the account is live, and the From address authenticated.
 *   Otherwise it is a spoofed or unverified member address and runs nothing;
 *   it never falls back to the inbox owner.
 * - Any other sender runs as `inbox-owner` only when the From address
 *   itself authenticated (DMARC pass or aligned SPF). A DKIM pass alone
 *   does not. Packages still run only through a matching sender rule;
 *   this kind does not fall back to an inbox-owner enablement.
 */
export async function classifyInboundEmailSender(input: {
	db: D1Database
	/** The org that owns the inbox (`email_messages.user_id`). */
	orgId: string
	message: Pick<
		EmailMessageRecord,
		'fromAddress' | 'envelopeFrom' | 'authResults'
	>
	/** Share account and membership reads within one mailbox page response. */
	lookupCache?: InboundSenderLookupCache
}): Promise<InboundEmailSenderClassification> {
	const verdict = resolveInboundEmailAuthVerdict(input.message.authResults)
	if (verdict.suspect) {
		return {
			kind: 'unverified',
			reason: verdict.reason ?? failedSenderAuthenticationReason,
		}
	}
	const fromAddress = input.message.fromAddress
		? normalizeHeaderMailbox(input.message.fromAddress)
		: null
	if (!fromAddress) {
		return { kind: 'unverified', reason: 'Message has no From address.' }
	}
	const key = cacheKey(input.orgId, fromAddress)
	let lookup = input.lookupCache?.get(key)
	if (!lookup) {
		lookup = loadSenderAccounts(input.db, input.orgId, [fromAddress]).then(
			(accounts) => accounts.get(fromAddress) ?? null,
		)
		input.lookupCache?.set(key, lookup)
	}
	const account = await lookup
	if (!account?.role) {
		if (
			!authenticatesFromAddress({
				verdict,
				fromAddress,
				envelopeFrom: input.message.envelopeFrom,
			})
		) {
			return {
				kind: 'unverified',
				reason:
					'From address was not authenticated (DMARC pass or aligned SPF is required).',
			}
		}
		return { kind: 'inbox-owner' }
	}
	if (!account.email_verified_at) {
		return {
			kind: 'unverified',
			reason:
				'From address is an org member account email that is not verified.',
		}
	}
	if (account.suspended_at || account.deleting_at) {
		return {
			kind: 'unverified',
			reason: 'From address belongs to a suspended or deleting member account.',
		}
	}
	if (
		!authenticatesFromAddress({
			verdict,
			fromAddress,
			envelopeFrom: input.message.envelopeFrom,
		})
	) {
		return {
			kind: 'unverified',
			reason:
				'From address is an org member account email, but the message did not authenticate it.',
		}
	}
	return {
		kind: 'member',
		actor: {
			userId: personIdFromStored(account.stable_user_id),
			username: account.username?.trim() || null,
		},
		role: account.role,
	}
}
