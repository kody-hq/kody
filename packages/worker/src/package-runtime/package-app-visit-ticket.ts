/**
 * Short-lived signed visit ticket for one package-app request.
 *
 * Visitor identity and authority live on this ticket, not the cached worker
 * template. The host mints this ticket after authenticating the visitor, sets
 * it on the request (inbound `X-Kody-*` already stripped), and the wrapper
 * attaches it to every bridge and gateway call. The ticket is HMAC-signed with a
 * host-held key package code never sees, bound to one request nonce, and
 * stamped with an expiry. Verification requires a valid HMAC and matching
 * audience. Eager visits require a live nonce row on the D1 primary. Lazy
 * anonymous visits can check liveness there without a row. Opening a credential
 * client or registering tracked work activates the nonce; response completion
 * leaves a tombstone through the signed expiry, the fixed visit lifetime cap.
 *
 * A ticket records the live grant and scopes observed at serve time. Visitor
 * credential access checks the grant again before each use.
 *
 * A request with no acting visitor gets an anonymous ticket (`kva1.`): same
 * signing, audience, nonce, and lifetime rules, but it names nobody. It only
 * carries the request's credential-client binding, so handles opened by an
 * anonymous request work on every bridge and gateway call of that request and
 * nowhere else. Every identity, storage, and capability path treats it as no
 * visit.
 */
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import {
	base64UrlToBytes,
	bytesToBase64Url,
	utf8ToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import {
	isOrgPermission,
	readStoredOrgPermissions,
	rollbackReadableOrgPermission,
	withoutRetiredOrgPermissions,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	orgRoles,
	type OrgRole,
	type RequestBilling,
	type RequestContext,
	type RequestCredential,
} from '@kody-internal/shared/request-context.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import { newRunCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export const packageAppVisitTicketHeaderName = 'X-Kody-Visit-Ticket'
export const packageAppVisitTicketTtlMs = 60_000
/**
 * Maximum lifetime of an unfinished visit, including streaming.
 */
const packageAppVisitLiveHoldMs = 5 * 60_000
export const packageAppVisitTicketPrefix = 'kvt1.'
export const packageAppAnonymousVisitTicketPrefix = 'kva1.'
const lazyAnonymousVisitTicketPrefix = 'kva1.l.'

const ticketPurpose = 'kody-package-app-visit@v1'
const anonymousTicketPurpose = 'kody-package-app-anonymous-visit@v1'
const lazyAnonymousTicketPurpose = 'kody-package-app-lazy-anonymous-visit@v1'
const signingInfo = new TextEncoder().encode('kody-package-app-visit-ticket-v1')

export type PackageAppVisitAudience = {
	host: string
	packageId: string
	kodyId: string
	sourceId: string
	publishedCommit: string | null
}

export type PackageAppVisitClaims = {
	visitor: RuntimePackageAppVisitor
	owner: {
		userId: OwnerId
		orgSlug: string | null
		email: string
		displayName: string
	}
	audience: PackageAppVisitAudience
	nonce: string
	credentialClientBinding: string
	/** The live Sign in with Kody grant used to mint this request. */
	grantId: string | null
	/** Scopes the visitor granted when this request began. */
	scopes: ReadonlyArray<string>
	/**
	 * The visitor's request credential scopes. Rebuilt requests keep them;
	 * null does not narrow.
	 */
	credentialScopes?: ReadonlyArray<OrgPermission> | null
	/** The visitor credential's profile (ADR 0092); null is the live mirror. */
	credentialProfileId?: string | null
	/** That profile's chain at mint: ids, root first (attribution). */
	credentialProfileChain?: ReadonlyArray<string> | null
	/** The org that profile lives in, when it is not the owning org. */
	credentialProfileOrgId?: OwnerId | null
	/**
	 * A visitor from outside the owning org: the ticket only opens the
	 * executor credentials they approved. Every other path treats the request
	 * as anonymous plus identity.
	 */
	executorOnly?: boolean
	/**
	 * The visitor's own org pays for this request's metered work (a visit
	 * from another org to an internal app, ADR 0095). Absent: the owner pays.
	 */
	billing?: RequestBilling
	exp: number
}

/** A verified anonymous ticket: one request's binding, and nobody. */
type PackageAppAnonymousVisitClaims = {
	visitor: null
	executorOnly?: undefined
	audience: PackageAppVisitAudience
	nonce: string
	credentialClientBinding: string
	exp: number
	lazy?: true
}

export type PackageAppVerifiedVisit =
	| PackageAppVisitClaims
	| PackageAppAnonymousVisitClaims

export type PackageAppRequestVisit = {
	ticket: string | null
	nonce: string | null
	visitor: RuntimePackageAppVisitor | null
	request: RequestContext | null
	credentialClientBinding: string
	email: string
	displayName: string
	claims: PackageAppVisitClaims | null
	lazy?: true
	exp?: number
}

type StoredVisitTicket = {
	v: 1
	nonce: string
	exp: number
	host: string
	pkg: string
	kid: string
	src: string
	commit: string | null
	oid: string
	ou: string | null
	oe: string
	od: string
	sub: string
	vu: string
	role: OrgRole | null
	binding: string
	grantId: string | null
	scopes: Array<string>
	cs?: Array<string> | null
	cpi?: string | null
	cpc?: Array<string> | null
	/** Profile home org, when it is not the owner. */
	cpo?: string
	/** Profile name, the label the app sees. */
	cpn?: string
	xo?: true
	/** Billed org id when it is not the owner (ADR 0095). */
	bo?: string
}

type StoredAnonymousVisitTicket = {
	v: 1
	anon: true
	nonce: string
	exp: number
	host: string
	pkg: string
	kid: string
	src: string
	commit: string | null
	binding: string
	l?: true
}

const signingKeys = isolateMemoByKey(async (secret) => {
	const base = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		'HKDF',
		false,
		['deriveKey'],
	)
	return await crypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(),
			info: signingInfo,
		},
		base,
		{ name: 'HMAC', hash: 'SHA-256', length: 256 },
		false,
		['sign', 'verify'],
	)
})
const localSigningSecret = isolateState((): string | null => null)

export class PackageAppVisitTicketError extends Error {
	constructor() {
		super('Package app visit ticket is not valid.')
		this.name = 'PackageAppVisitTicketError'
	}
}

function isolateLocalSigningSecret() {
	if (!localSigningSecret.current) {
		const bytes = new Uint8Array(32)
		crypto.getRandomValues(bytes)
		localSigningSecret.current = toHex(bytes)
	}
	return localSigningSecret.current
}

function signingSecret(secretStoreKey: string | undefined) {
	const key = secretStoreKey?.trim() ?? ''
	if (key.length >= 32) return key
	// Local and unit tests have no usable server key. Tickets minted here
	// only verify on this isolate, which is enough for those environments.
	return isolateLocalSigningSecret()
}

function derivationKey(secretStoreKey: string | undefined) {
	return signingKeys(signingSecret(secretStoreKey))
}

const isText = (field: unknown) => typeof field === 'string'
const isNonEmptyText = (field: unknown) =>
	typeof field === 'string' && field.trim().length > 0
const isFiniteNumber = (field: unknown) =>
	typeof field === 'number' && Number.isFinite(field)

function isStoredAnonymousVisitTicket(
	value: unknown,
): value is StoredAnonymousVisitTicket {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 1 &&
		record.anon === true &&
		isNonEmptyText(record.nonce) &&
		isFiniteNumber(record.exp) &&
		isText(record.host) &&
		isNonEmptyText(record.pkg) &&
		isText(record.kid) &&
		isText(record.src) &&
		(record.commit === null || isText(record.commit)) &&
		isNonEmptyText(record.binding) &&
		(record.l === undefined || record.l === true)
	)
}

function isStoredVisitTicket(value: unknown): value is StoredVisitTicket {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 1 &&
		isNonEmptyText(record.nonce) &&
		isFiniteNumber(record.exp) &&
		isText(record.host) &&
		isNonEmptyText(record.pkg) &&
		isText(record.kid) &&
		isText(record.src) &&
		(record.commit === null || isText(record.commit)) &&
		isNonEmptyText(record.oid) &&
		(record.ou === null || isText(record.ou)) &&
		isText(record.oe) &&
		isText(record.od) &&
		isNonEmptyText(record.sub) &&
		isText(record.vu) &&
		(record.role === null ||
			(orgRoles as ReadonlyArray<string>).includes(record.role as OrgRole)) &&
		isNonEmptyText(record.binding) &&
		(record.grantId === null || isText(record.grantId)) &&
		Array.isArray(record.scopes) &&
		record.scopes.every((scope) => typeof scope === 'string') &&
		(record.cs === undefined ||
			record.cs === null ||
			(Array.isArray(record.cs) &&
				withoutRetiredOrgPermissions(record.cs)
					.map(rollbackReadableOrgPermission)
					.every(isOrgPermission))) &&
		(record.cp === undefined || record.cp === null || isText(record.cp)) &&
		(record.cpi === undefined || record.cpi === null || isText(record.cpi)) &&
		(record.cpc === undefined ||
			record.cpc === null ||
			(Array.isArray(record.cpc) && record.cpc.every(isNonEmptyText))) &&
		(record.cpo === undefined || isNonEmptyText(record.cpo)) &&
		(record.cpn === undefined || isNonEmptyText(record.cpn)) &&
		(record.xo === undefined || record.xo === true) &&
		(record.bo === undefined || isNonEmptyText(record.bo))
	)
}

function claimsFromStored(stored: StoredVisitTicket): PackageAppVisitClaims {
	return {
		visitor: {
			userId: personIdFromStored(stored.sub),
			username: stored.vu,
			role: stored.role,
			...(stored.cpi && stored.cpn
				? { profile: { id: stored.cpi, name: stored.cpn } }
				: {}),
			...(stored.cs || stored.cpi
				? {
						credential: {
							scopes: stored.cs ? readStoredOrgPermissions(stored.cs) : null,
							...(stored.cpi
								? {
										profileId: stored.cpi,
										...(stored.cpc?.at(-1) === stored.cpi
											? { profileChain: stored.cpc }
											: {}),
										profileOrgId: ownerIdFromStored(stored.cpo ?? stored.oid),
									}
								: {}),
						},
					}
				: {}),
		},
		owner: {
			userId: ownerIdFromStored(stored.oid),
			orgSlug: stored.ou,
			email: stored.oe,
			displayName: stored.od,
		},
		audience: {
			host: stored.host,
			packageId: stored.pkg,
			kodyId: stored.kid,
			sourceId: stored.src,
			publishedCommit: stored.commit,
		},
		nonce: stored.nonce,
		credentialClientBinding: stored.binding,
		grantId: stored.grantId,
		scopes: stored.scopes,
		credentialScopes: stored.cs ? readStoredOrgPermissions(stored.cs) : null,
		credentialProfileId: stored.cpi ?? null,
		...(stored.cpi && stored.cpc?.at(-1) === stored.cpi
			? { credentialProfileChain: stored.cpc }
			: {}),
		...(stored.cpi && stored.cpo
			? { credentialProfileOrgId: ownerIdFromStored(stored.cpo) }
			: {}),
		...(stored.xo ? { executorOnly: true } : {}),
		...(stored.bo ? { billing: { orgId: ownerIdFromStored(stored.bo) } } : {}),
		exp: stored.exp,
	}
}

function anonymousClaimsFromStored(
	stored: StoredAnonymousVisitTicket,
): PackageAppAnonymousVisitClaims {
	return {
		visitor: null,
		audience: {
			host: stored.host,
			packageId: stored.pkg,
			kodyId: stored.kid,
			sourceId: stored.src,
			publishedCommit: stored.commit,
		},
		nonce: stored.nonce,
		credentialClientBinding: stored.binding,
		exp: stored.exp,
		...(stored.l && { lazy: true }),
	}
}

async function signTicket(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	purpose: string
	prefix: string
	stored: StoredVisitTicket | StoredAnonymousVisitTicket
}) {
	const payload = utf8ToBase64Url(JSON.stringify(input.stored))
	const signature = await crypto.subtle.sign(
		'HMAC',
		await derivationKey(input.env.SECRET_STORE_KEY),
		new TextEncoder().encode(`${input.purpose}.${payload}`),
	)
	return `${input.prefix}${payload}.${bytesToBase64Url(new Uint8Array(signature))}`
}

function assertTicketBinding(binding: string) {
	if (!binding.trim()) {
		throw new Error('A package app visit needs a credential client binding.')
	}
}

function audienceMatches(
	expected: PackageAppVisitAudience,
	actual: PackageAppVisitAudience,
) {
	return (
		expected.host === actual.host &&
		expected.packageId === actual.packageId &&
		expected.kodyId === actual.kodyId &&
		expected.sourceId === actual.sourceId &&
		expected.publishedCommit === actual.publishedCommit
	)
}

async function beginPackageAppVisit(
	db: D1Database,
	nonce: string,
	now: number,
) {
	await runOnD1Primary(async () => {
		const insert = db
			.prepare(
				'INSERT INTO package_app_visits (nonce, live_until) VALUES (?, ?)',
			)
			.bind(nonce, now + packageAppVisitLiveHoldMs)
		if (Math.random() >= 0.01) {
			await insert.run()
			return
		}
		await db.batch([deleteExpiredPackageAppVisits(db), insert])
	})
}

const visitDatabaseNow = "unixepoch('subsec') * 1000"

function deleteExpiredPackageAppVisits(db: D1Database) {
	return db.prepare(
		`DELETE FROM package_app_visits WHERE live_until <= ${visitDatabaseNow}`,
	)
}

export async function endPackageAppVisits(
	db: D1Database,
	nonces: ReadonlyArray<string>,
) {
	const uniqueNonces = [...new Set(nonces.filter(Boolean))]
	if (!uniqueNonces.length) return
	try {
		await runOnD1Primary(() =>
			db.batch(
				chunkArray(uniqueNonces, 50).flatMap((chunk) => {
					const placeholders = chunk.map(() => '?').join(', ')
					return [
						db
							.prepare(
								`UPDATE package_app_visits SET response_done = 1 WHERE nonce IN (${placeholders}) AND work_pending = 1 AND response_done = 0`,
							)
							.bind(...chunk),
						db
							.prepare(
								`DELETE FROM package_app_visits WHERE nonce IN (${placeholders}) AND work_pending = 0`,
							)
							.bind(...chunk),
					]
				}),
			),
		)
	} catch (error) {
		reportHandledError('package-app-visit-delete', error)
	}
}

/**
 * Mark the response complete on the D1 primary. Lazy tickets must leave a
 * tombstone even if no work ever activated their nonce.
 */
export async function endPackageAppVisit(
	db: D1Database,
	nonce: string | null | undefined,
	options?: { lazy?: boolean; exp?: number },
) {
	if (!nonce) return
	if (!options?.lazy) return endPackageAppVisits(db, [nonce])
	try {
		await runOnD1Primary(async () => {
			const deadline = options.exp ?? Date.now() + packageAppVisitLiveHoldMs
			const tombstone = db
				.prepare(
					`INSERT INTO package_app_visits (nonce, live_until, response_done)
					 SELECT ?, ?, 1 WHERE ? > ${visitDatabaseNow}
					 ON CONFLICT(nonce) DO UPDATE SET response_done = 1`,
				)
				.bind(nonce, deadline, deadline)
			if (Math.random() < 0.01) {
				await db.batch([deleteExpiredPackageAppVisits(db), tombstone])
			} else {
				await tombstone.run()
			}
		})
	} catch (error) {
		reportHandledError('package-app-visit-delete', error)
	}
}

/**
 * Signal response completion when the returned body ends, is canceled, or
 * cannot be watched. HEAD, upgrades, and bodyless responses signal immediately.
 */
export async function endPackageAppVisitWithResponse(
	response: Response,
	endVisit: (() => Promise<void>) | null | undefined,
	requestMethod?: string,
) {
	if (!endVisit) return response
	const cleanup = async () => {
		try {
			await endVisit()
		} catch (error) {
			reportHandledError('package-app-visit-response-cleanup', error)
		}
	}
	const webSocket = 'webSocket' in response ? response.webSocket : null
	if (
		requestMethod === 'HEAD' ||
		webSocket ||
		response.status === 101 ||
		!response.body
	) {
		await cleanup()
		return response
	}
	try {
		return new Response(
			watchPackageAppVisitBody(response.body, cleanup),
			response,
		)
	} catch (error) {
		await cleanup()
		throw error
	}
}

function watchPackageAppVisitBody(
	body: ReadableStream<Uint8Array>,
	endVisit: () => Promise<void>,
): ReadableStream<Uint8Array> {
	const reader = body.getReader()
	let settled: Promise<void> | undefined
	const settle = () => (settled ??= endVisit())
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read()
				if (done) {
					await settle()
					controller.close()
					return
				}
				controller.enqueue(value)
			} catch (error) {
				await settle()
				throw error
			}
		},
		async cancel(reason) {
			try {
				await reader.cancel(reason)
			} finally {
				await settle()
			}
		},
	})
}

export async function mintPackageAppVisitTicket(input: {
	env: Pick<Env, 'SECRET_STORE_KEY' | 'APP_DB'>
	visitor: RuntimePackageAppVisitor
	owner: PackageAppVisitClaims['owner']
	audience: PackageAppVisitAudience
	credentialClientBinding: string
	grantId?: string | null
	scopes?: ReadonlyArray<string>
	credential?: Pick<
		RequestCredential,
		'scopes' | 'profileId' | 'profileChain' | 'profileOrgId'
	> | null
	executorOnly?: boolean
	billing?: RequestBilling | null
	nonce?: string
	now?: number
}): Promise<{ ticket: string; nonce: string; exp: number }> {
	assertTicketBinding(input.credentialClientBinding)
	const now = input.now ?? Date.now()
	const nonce = input.nonce ?? crypto.randomUUID()
	const exp = now + packageAppVisitTicketTtlMs
	const ticket = await signTicket({
		env: input.env,
		purpose: ticketPurpose,
		prefix: packageAppVisitTicketPrefix,
		stored: {
			v: 1,
			nonce,
			exp,
			host: input.audience.host,
			pkg: input.audience.packageId,
			kid: input.audience.kodyId,
			src: input.audience.sourceId,
			commit: input.audience.publishedCommit,
			oid: input.owner.userId,
			ou: input.owner.orgSlug,
			oe: input.owner.email,
			od: input.owner.displayName,
			sub: input.visitor.userId,
			vu: input.visitor.username,
			role: input.visitor.role,
			binding: input.credentialClientBinding,
			grantId: input.grantId ?? null,
			scopes: [...(input.scopes ?? [])],
			cs: input.credential?.scopes ? [...input.credential.scopes] : null,
			...(input.credential?.profileId
				? {
						cpi: input.credential.profileId,
						...(input.credential.profileChain?.length
							? { cpc: [...input.credential.profileChain] }
							: {}),
						...(input.credential.profileOrgId &&
						input.credential.profileOrgId !== input.owner.userId
							? { cpo: input.credential.profileOrgId }
							: {}),
						...(input.visitor.profile?.id === input.credential.profileId
							? { cpn: input.visitor.profile.name }
							: {}),
					}
				: {}),
			...(input.executorOnly ? { xo: true as const } : {}),
			...(input.billing ? { bo: input.billing.orgId } : {}),
		},
	})
	await beginPackageAppVisit(input.env.APP_DB, nonce, now)
	return { ticket, nonce, exp }
}

/**
 * Mint the ticket for a request with no acting visitor. It names nobody and
 * carries only the request's credential-client binding.
 */
export async function mintPackageAppAnonymousVisitTicket(input: {
	env: Pick<Env, 'SECRET_STORE_KEY' | 'APP_DB'>
	audience: PackageAppVisitAudience
	credentialClientBinding: string
	nonce?: string
	now?: number
	deferPersistence?: boolean
}): Promise<{ ticket: string; nonce: string; exp: number }> {
	assertTicketBinding(input.credentialClientBinding)
	const now = input.now ?? Date.now()
	const nonce = input.nonce ?? crypto.randomUUID()
	const exp =
		now +
		(input.deferPersistence
			? packageAppVisitLiveHoldMs
			: packageAppVisitTicketTtlMs)
	const ticket = await signTicket({
		env: input.env,
		purpose: input.deferPersistence
			? lazyAnonymousTicketPurpose
			: anonymousTicketPurpose,
		prefix: input.deferPersistence
			? lazyAnonymousVisitTicketPrefix
			: packageAppAnonymousVisitTicketPrefix,
		stored: {
			v: 1,
			anon: true,
			nonce,
			exp,
			host: input.audience.host,
			pkg: input.audience.packageId,
			kid: input.audience.kodyId,
			src: input.audience.sourceId,
			commit: input.audience.publishedCommit,
			binding: input.credentialClientBinding,
			...(input.deferPersistence && { l: true }),
		},
	})
	if (!input.deferPersistence)
		await beginPackageAppVisit(input.env.APP_DB, nonce, now)
	return { ticket, nonce, exp }
}

function lazyVisitLiveness(
	db: D1Database,
	stored: StoredAnonymousVisitTicket,
	now: number | null,
) {
	const deadline = stored.exp
	const sqlNow = `COALESCE(?, ${visitDatabaseNow})`
	return db
		.prepare(
			`SELECT COALESCE(
				(SELECT live_until > ${sqlNow} AND (response_done = 0 OR work_pending = 1)
				 FROM package_app_visits WHERE nonce = ?),
				? > ${sqlNow}
			) AS live`,
		)
		.bind(now, stored.nonce, deadline, now)
}

async function verifyLazyPackageAppVisit(
	db: D1Database,
	stored: StoredAnonymousVisitTicket,
	input: { now?: number; startWork?: boolean; activate?: boolean },
) {
	const deadline = stored.exp
	const now = input.now ?? null
	const sqlNow = `COALESCE(?, ${visitDatabaseNow})`
	return await runOnD1Primary(async () => {
		if (input.startWork) {
			const result = await db
				.prepare(
					`INSERT INTO package_app_visits (nonce, live_until, work_pending)
				 SELECT ?, ?, 1 WHERE ? > ${sqlNow}
				 ON CONFLICT(nonce) DO UPDATE SET work_pending = 1
				 WHERE package_app_visits.live_until > ${sqlNow}
				   AND package_app_visits.response_done = 0
				 RETURNING nonce`,
				)
				.bind(stored.nonce, deadline, deadline, now, now)
				.first()
			return result !== null
		}
		const liveRow = db
			.prepare(
				`SELECT 1 FROM package_app_visits WHERE nonce = ? AND live_until > ${sqlNow}
			   AND (response_done = 0 OR work_pending = 1)`,
			)
			.bind(stored.nonce, now)
		if (input.activate) {
			const insert = db
				.prepare(
					`INSERT INTO package_app_visits (nonce, live_until)
				 SELECT ?, ? WHERE ? > ${sqlNow}
				 ON CONFLICT(nonce) DO NOTHING`,
				)
				.bind(stored.nonce, deadline, deadline, now)
			const [, live] = await db.batch([insert, liveRow])
			return live?.results.length === 1
		}
		// Identity and ordinary app calls check liveness without opening a
		// credential client or registering tracked work.
		const row = await lazyVisitLiveness(db, stored, now).first<{
			live: number
		}>()
		return row?.live === 1
	})
}

async function readSignedVisitTicket(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	ticket: string
}) {
	const fail = () => new PackageAppVisitTicketError()
	const ticket = input.ticket.trim()
	const anonymous = ticket.startsWith(packageAppAnonymousVisitTicketPrefix)
	const lazy = ticket.startsWith(lazyAnonymousVisitTicketPrefix)
	if (!anonymous && !ticket.startsWith(packageAppVisitTicketPrefix)) {
		throw fail()
	}
	const prefix = lazy
		? lazyAnonymousVisitTicketPrefix
		: anonymous
			? packageAppAnonymousVisitTicketPrefix
			: packageAppVisitTicketPrefix
	const purpose = lazy
		? lazyAnonymousTicketPurpose
		: anonymous
			? anonymousTicketPurpose
			: ticketPurpose
	const [payload, signature, extra] = ticket.slice(prefix.length).split('.')
	if (!payload || !signature || extra !== undefined) throw fail()
	let valid = false
	try {
		valid = await crypto.subtle.verify(
			'HMAC',
			await derivationKey(input.env.SECRET_STORE_KEY),
			base64UrlToBytes(signature),
			new TextEncoder().encode(`${purpose}.${payload}`),
		)
	} catch {
		throw fail()
	}
	if (!valid) throw fail()
	let parsed: unknown
	try {
		parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payload)))
	} catch {
		throw fail()
	}
	if (
		anonymous
			? !isStoredAnonymousVisitTicket(parsed)
			: !isStoredVisitTicket(parsed)
	) {
		throw fail()
	}
	const stored = parsed as StoredVisitTicket | StoredAnonymousVisitTicket
	if (lazy !== ('l' in stored && stored.l === true)) throw fail()
	return { stored, lazy }
}

/**
 * A tail runs after the visit may have closed. Verify the platform's signed
 * ticket and the isolate identity, returning only attribution, never live
 * authority. Only use this on the runtime's original Loader fetch trace.
 */
export async function readPackageAppCpuAttribution(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	ticket: string
	packageId: string
	ownerId: string
}) {
	const { stored } = await readSignedVisitTicket(input)
	if (
		stored.pkg !== input.packageId ||
		('oid' in stored && stored.oid !== input.ownerId)
	) {
		throw new PackageAppVisitTicketError()
	}
	// An executor-only ticket identifies a credential supplier, never a
	// named visitor. Keep their identity out of the app's usage breakdown.
	if ('anon' in stored || stored.xo) return { billingOrgId: input.ownerId }
	return {
		visitorId: stored.sub,
		profileId: stored.cpi ?? undefined,
		billingOrgId: stored.bo ?? stored.oid,
	}
}

type VisitTicketInput = {
	env: Pick<Env, 'SECRET_STORE_KEY' | 'APP_DB'>
	ticket: string
	audience: PackageAppVisitAudience
	now?: number
}

/** Check the signature and audience. The caller must still check live state on the primary. */
async function readVisitForAudience(input: VisitTicketInput) {
	const fail = () => new PackageAppVisitTicketError()
	const { stored, lazy } = await readSignedVisitTicket(input)
	const now = input.now ?? Date.now()
	if (
		stored.exp >
			now + (lazy ? packageAppVisitLiveHoldMs : packageAppVisitTicketTtlMs) ||
		!audienceMatches(input.audience, {
			host: stored.host,
			packageId: stored.pkg,
			kodyId: stored.kid,
			sourceId: stored.src,
			publishedCommit: stored.commit,
		})
	) {
		throw fail()
	}
	const claims =
		'anon' in stored
			? anonymousClaimsFromStored(stored)
			: claimsFromStored(stored)
	return { stored, lazy, now, claims }
}

/**
 * Settlement can only release work, including after a preview is revoked.
 * Check liveness and release in one primary transaction. Eager visits can
 * be deleted outright if the response finished. Lazy visits must retain
 * the tombstone, even when the nonce has never been activated.
 */
export async function settlePackageAppVisitWork(input: VisitTicketInput) {
	const { stored, lazy, now } = await readVisitForAudience(input)
	const db = input.env.APP_DB
	const live = await runOnD1Primary(async () => {
		if (lazy && 'anon' in stored) {
			// An unactivated but unexpired lazy ticket still passes as a no-op.
			const [checked] = await db.batch<{ live: number }>([
				lazyVisitLiveness(db, stored, input.now ?? null),
				db
					.prepare(`UPDATE package_app_visits SET work_pending = 0
					WHERE nonce = ? AND work_pending = 1 AND live_until > COALESCE(?, ${visitDatabaseNow})`)
					.bind(stored.nonce, input.now ?? null),
			])
			return checked?.results[0]?.live === 1
		}
		const results = await db.batch([
			db
				.prepare(`DELETE FROM package_app_visits
				WHERE nonce = ? AND live_until > ? AND response_done = 1`)
				.bind(stored.nonce, now),
			db
				.prepare(`UPDATE package_app_visits SET work_pending = 0
				WHERE nonce = ? AND live_until > ? AND response_done = 0`)
				.bind(stored.nonce, now),
		])
		return results.some((result) => result.meta.changes === 1)
	})
	if (!live) throw new PackageAppVisitTicketError()
}

export async function verifyPackageAppVisitTicket(
	input: VisitTicketInput & {
		startWork?: boolean
		activate?: boolean
		authorize?: (claims: PackageAppVerifiedVisit) => Promise<void>
	},
): Promise<PackageAppVerifiedVisit> {
	const { stored, lazy, now, claims } = await readVisitForAudience(input)
	const authorizesBeforeWrite = input.startWork || (lazy && input.activate)
	if (authorizesBeforeWrite && input.authorize) await input.authorize(claims)
	const db = input.env.APP_DB
	const live =
		lazy && 'anon' in stored
			? await verifyLazyPackageAppVisit(db, stored, input)
			: await runOnD1Primary(async () => {
					if (input.startWork) {
						const result = await db
							.prepare(
								'UPDATE package_app_visits SET work_pending = 1 WHERE nonce = ? AND live_until > ? AND response_done = 0',
							)
							.bind(stored.nonce, input.now ?? Date.now())
							.run()
						return result.meta.changes === 1
					}
					return await db
						.prepare(
							'SELECT 1 FROM package_app_visits WHERE nonce = ? AND live_until > ?',
						)
						.bind(stored.nonce, now)
						.first()
				})
	if (!live) throw new PackageAppVisitTicketError()
	if (!authorizesBeforeWrite && input.authorize) await input.authorize(claims)
	return claims
}

/** Read and verify the platform-set visit ticket on a package-code request. */
export async function verifyPackageAppVisitTicketFromRequest(input: {
	env: Pick<Env, 'SECRET_STORE_KEY' | 'APP_DB'>
	request: Request
	audience: PackageAppVisitAudience
	now?: number
}): Promise<PackageAppVerifiedVisit | null> {
	const ticket = input.request.headers.get(packageAppVisitTicketHeaderName)
	if (!ticket) return null
	return await verifyPackageAppVisitTicket({
		env: input.env,
		ticket,
		audience: input.audience,
		now: input.now,
	})
}

/** Set (or clear) the visit ticket on a request bound for package code. */
export function withPackageAppVisitTicket(
	request: Request,
	ticket: string | null | undefined,
) {
	const next = new Request(request)
	next.headers.delete(packageAppVisitTicketHeaderName)
	if (ticket) next.headers.set(packageAppVisitTicketHeaderName, ticket)
	return next
}

/** Rebuild the request context a verified ticket authorizes. */
export function requestContextFromVisitClaims(
	claims: PackageAppVisitClaims,
): RequestContext {
	return {
		org: {
			id: claims.owner.userId,
			slug: claims.owner.orgSlug,
		},
		actor: {
			userId: claims.visitor.userId,
			username: claims.visitor.username,
		},
		attribution: { kind: 'user', userId: claims.visitor.userId },
		credential: {
			kind: 'package-app',
			id: null,
			orgId: claims.owner.userId,
			scopes: claims.credentialScopes ?? null,
			...(claims.credentialProfileId
				? {
						profileId: claims.credentialProfileId,
						...(claims.credentialProfileChain?.length
							? { profileChain: [...claims.credentialProfileChain] }
							: {}),
						...(claims.credentialProfileOrgId
							? { profileOrgId: claims.credentialProfileOrgId }
							: {}),
					}
				: {}),
		},
		membership: claims.visitor.role ? { role: claims.visitor.role } : null,
		...(claims.billing ? { billing: claims.billing } : {}),
	}
}

export function emptyPackageAppRequestVisit(
	owner: Pick<PackageAppVisitClaims['owner'], 'email' | 'displayName'>,
): PackageAppRequestVisit {
	return {
		ticket: null,
		nonce: null,
		visitor: null,
		request: null,
		credentialClientBinding: '',
		email: owner.email,
		displayName: owner.displayName,
		claims: null,
	}
}

export async function createPackageAppRequestVisit(input: {
	env: Pick<Env, 'SECRET_STORE_KEY' | 'APP_DB'>
	visitor: RuntimePackageAppVisitor | null
	owner: PackageAppVisitClaims['owner']
	audience: PackageAppVisitAudience
	request: RequestContext | null
	grantId?: string | null
	scopes?: ReadonlyArray<string>
	/**
	 * An outside-org visitor with a live grant for this app's executor needs.
	 * Only used when there is no `visitor`: the ticket names them for
	 * `credential.visitor()` and nothing else.
	 */
	executorVisitor?: RuntimePackageAppVisitor | null
	requireAnonymousTicket?: boolean
	deferAnonymousTicket?: boolean
	now?: number
}): Promise<PackageAppRequestVisit> {
	if (
		!input.visitor &&
		!input.executorVisitor &&
		!input.requireAnonymousTicket
	) {
		return emptyPackageAppRequestVisit(input.owner)
	}
	const credentialClientBinding = newRunCredentialClientBinding()
	if (!input.visitor && input.executorVisitor) {
		const executorVisitor = { ...input.executorVisitor, role: null }
		const minted = await mintPackageAppVisitTicket({
			env: input.env,
			visitor: executorVisitor,
			owner: input.owner,
			audience: input.audience,
			credentialClientBinding,
			grantId: input.grantId,
			scopes: input.scopes,
			executorOnly: true,
			now: input.now,
		})
		return {
			ticket: minted.ticket,
			nonce: minted.nonce,
			visitor: null,
			request: null,
			credentialClientBinding,
			email: input.owner.email,
			displayName: input.owner.displayName,
			claims: {
				visitor: executorVisitor,
				owner: input.owner,
				audience: input.audience,
				nonce: minted.nonce,
				credentialClientBinding,
				grantId: input.grantId ?? null,
				scopes: [...(input.scopes ?? [])],
				executorOnly: true,
				exp: minted.exp,
			},
		}
	}
	if (!input.visitor || !input.request?.actor) {
		const deferPersistence = !input.visitor && input.deferAnonymousTicket
		const minted = await mintPackageAppAnonymousVisitTicket({
			env: input.env,
			audience: input.audience,
			credentialClientBinding,
			now: input.now,
			deferPersistence,
		})
		return {
			ticket: minted.ticket,
			nonce: minted.nonce,
			visitor: null,
			request: null,
			credentialClientBinding,
			email: input.owner.email,
			displayName: input.owner.displayName,
			claims: null,
			...(deferPersistence && { lazy: true, exp: minted.exp }),
		}
	}
	const billing = input.request.billing ?? null
	const minted = await mintPackageAppVisitTicket({
		env: input.env,
		visitor: input.visitor,
		owner: input.owner,
		audience: input.audience,
		credentialClientBinding,
		grantId: input.grantId,
		scopes: input.scopes,
		credential: input.request.credential,
		billing,
		now: input.now,
	})
	const claims: PackageAppVisitClaims = {
		visitor: input.visitor,
		owner: input.owner,
		audience: input.audience,
		nonce: minted.nonce,
		credentialClientBinding,
		grantId: input.grantId ?? null,
		scopes: [...(input.scopes ?? [])],
		credentialScopes: input.request.credential.scopes,
		credentialProfileId: input.request.credential.profileId ?? null,
		credentialProfileChain: input.request.credential.profileChain ?? null,
		...(input.request.credential.profileOrgId
			? { credentialProfileOrgId: input.request.credential.profileOrgId }
			: {}),
		...(billing ? { billing } : {}),
		exp: minted.exp,
	}
	return {
		ticket: minted.ticket,
		nonce: minted.nonce,
		visitor: input.visitor,
		request: input.request,
		credentialClientBinding,
		email: input.owner.email,
		displayName: input.owner.displayName,
		claims,
	}
}
