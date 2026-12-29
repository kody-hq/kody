import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type {
	RuntimePackageAppIdentity,
	RuntimePackageAppVisitSession,
	RuntimePackageAppVisitor,
} from '@kody-internal/shared/runtime-worker.ts'
import { resolvePackageAppOwnerByStableUserId } from '#app/package-app-owner.ts'
import {
	isPackageAppFrameRevoked,
	type ParsedPackageAppSession,
} from '#app/package-app-session.ts'
import {
	packageAppSessionCredentialIsLive,
	visitSessionRequestFor,
} from '#worker/authorization/package-viewer-access.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	authorizeAppVisit,
	type AppVisitAuthorization,
} from '#worker/app-visit/authorize.ts'
import type { AppVisitSessionCredential } from '#worker/app-visit/session-credential.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
import type { PackageAppServeOwner } from '#worker/package-runtime/package-app-serve.ts'

/**
 * The one access decision for a signed-in package-app visit session, shared
 * by HTTP requests on a package-app host and by realtime sockets opened from
 * those requests while they stay open. A browser session's request that holds
 * a valid access ticket is served from the ticket instead.
 */

export type AuthorizedPackageAppServe =
	| {
			kind: 'ok'
			owner: PackageAppServeOwner
			visitor: RuntimePackageAppVisitor
			/** The live app the slug names; null when the visit named none. */
			appId: string | null
			/** Whether serve will ask this outside visitor for "Run as me" first. */
			needsRunConsent: boolean
			/** Org `access_epoch` the decision was made at. */
			epoch: number
			visitorEmail: string
			sessionIssuedAt: number
			/** True for a visit session an agent opened with `appOpenLink`. */
			agent: boolean
	  }
	| { kind: 'session-required' }
	| {
			kind: 'forbidden'
			visitorEmail: string
			/** The live session person, for an identity-only internet-visible serve. */
			person: RuntimePackageAppIdentity
	  }

export type PackageAppVisitAuthorizations = Map<
	string,
	Promise<AppVisitAuthorization>
>

/**
 * Confirm the session person is still live, then authorize the visit with
 * {@link authorizeAppVisit}, the check `appFetch` also uses. A person's own
 * browser session carries no profile and no token scopes; a session an agent
 * opened with `appOpenLink` carries its credential's, so it is authorized
 * exactly like that token's `appFetch`. The visitor keeps their live org
 * role; the owner is the org, not the visitor's personal account.
 */
export async function authorizePackageAppVisitorForOrg(
	input: {
		env: Env
		stableUserId: string
		issuedAt: number
		handle: string
		/** Package slug so app:execute is checked on that app, not any grant. */
		kodyId?: string
		/** Named app of the package; omitted is its `default` app. */
		packageAppId?: string | null
		/** The agent credential the visit session carries, when it has one. */
		credential?: AppVisitSessionCredential | null
	},
	authorizations?: PackageAppVisitAuthorizations,
): Promise<AuthorizedPackageAppServe> {
	const person = await resolvePackageAppOwnerByStableUserId({
		env: input.env,
		stableUserId: input.stableUserId,
		issuedAt: input.issuedAt,
	})
	if (!person) return { kind: 'session-required' }
	const credential = input.credential ?? null
	const viewerUserId = personIdFromStored(input.stableUserId)
	const authorize = async (): Promise<AppVisitAuthorization> => {
		if (
			credential &&
			!(await packageAppSessionCredentialIsLive({
				env: input.env,
				stableUserId: input.stableUserId,
				credential,
			}))
		) {
			return { kind: 'not-found' }
		}
		const viewer = {
			userId: viewerUserId,
			username: person.username,
			personalOrgId: await loadPersonalOrgIdForPerson(
				input.env.APP_DB,
				viewerUserId,
			),
		}
		return authorizeAppVisit({
			env: input.env,
			callerRequest: visitSessionRequestFor(viewer, credential),
			ownerHandle: input.handle,
			appSlug: input.kodyId,
			packageAppId: input.packageAppId,
		})
	}
	let visit: AppVisitAuthorization
	if (authorizations) {
		const key = JSON.stringify([
			viewerUserId,
			input.handle,
			input.kodyId,
			input.packageAppId ?? null,
			credential,
		])
		let pending = authorizations.get(key)
		if (!pending) {
			pending = authorize().catch((error: unknown) => {
				authorizations.delete(key)
				throw error
			})
			authorizations.set(key, pending)
		}
		visit = await pending
	} else {
		visit = await authorize()
	}
	if (visit.kind === 'not-found') return { kind: 'session-required' }
	if (visit.kind === 'forbidden') {
		return {
			kind: 'forbidden',
			visitorEmail: person.email,
			person: { userId: viewerUserId, username: person.username },
		}
	}

	// Team org entitlements resolve by org id alone. Pairing the visitor's
	// email with the team org id would miss the users row and fall to Free.
	const ownerEmail =
		visit.owner.userId === person.personalOrgId ? person.email : ''
	return {
		kind: 'ok',
		owner: {
			userId: visit.owner.userId,
			username: visit.owner.username,
			email: ownerEmail,
			displayName: visit.owner.displayName,
		},
		visitor: visit.visitor,
		appId: visit.app?.id ?? null,
		needsRunConsent: visit.needsRunConsent,
		epoch: visit.epoch,
		visitorEmail: person.email,
		sessionIssuedAt: input.issuedAt,
		agent: credential !== null,
	}
}

/** What a realtime socket opened from this session needs to be re-authorized. */
export function packageAppVisitSessionFor(input: {
	parsed: ParsedPackageAppSession
	handle: string
	kodyId: string
	packageAppId?: string | null
}): RuntimePackageAppVisitSession {
	const { parsed } = input
	return {
		stableUserId: parsed.session.stableUserId,
		issuedAt: parsed.issuedAt,
		expiresAt: parsed.expiresAt,
		handle: input.handle,
		kodyId: input.kodyId,
		...(parsed.session.frame && {
			frame: {
				sessionId: parsed.session.frame.sessionId,
				activationId: parsed.session.frame.activationId,
			},
		}),
		...(input.packageAppId ? { packageAppId: input.packageAppId } : {}),
		credential: parsed.session.credential ?? null,
	}
}

const inFlightAssetAuthorizations =
	createPromiseLruCacheByBinding<AuthorizedPackageAppServe>({
		retainSettled: false,
		// Joiners share the owner's answer, including an overload error it
		// already retried. Only an ended owner request hands the read over.
		retryInFlightRejection: 'ended-request',
	})

/**
 * {@link authorizePackageAppVisitorForOrg} for a static `/_assets` read. One
 * page load asks for many assets at once and each needs the same decision, so
 * concurrent reads of one visit session share a single access check. The
 * credential itself is read for every request, so a check that began
 * while a token was live never admits a read made after its revocation. Nothing is kept after the check
 * settles.
 */
export async function authorizePackageAppAssetVisitorForOrg(
	input: Parameters<typeof authorizePackageAppVisitorForOrg>[0],
): Promise<AuthorizedPackageAppServe> {
	const [credentialIsLive, authorized] = await Promise.all([
		input.credential
			? packageAppSessionCredentialIsLive({
					env: input.env,
					stableUserId: input.stableUserId,
					credential: input.credential,
				})
			: true,
		inFlightAssetAuthorizations.for(input.env.APP_DB).getOrCreate({
			cacheKey: JSON.stringify([
				input.stableUserId,
				input.issuedAt,
				input.handle,
				input.kodyId ?? null,
				input.packageAppId ?? null,
				input.credential ?? null,
			]),
			create: () => authorizePackageAppVisitorForOrg(input),
		}),
	])
	return credentialIsLive ? authorized : { kind: 'session-required' }
}

export type PackageAppVisitSessionStatus = 'live' | 'expired' | 'revoked'

/**
 * Recheck a socket's cookie and its visitor's access using the HTTP visit
 * authorization. The socket also requires the slug to still name the app it
 * opened and, for an outside visitor, any required "Run as me" approval.
 */
export async function checkPackageAppVisitSession(input: {
	env: Env
	session: RuntimePackageAppVisitSession
	/** Saved package the socket runs; the session's slug must still name it. */
	appId: string
	now?: number
	/** Scoped to one alarm. Cookie expiry and issuance are checked per visit. */
	authorizations?: PackageAppVisitAuthorizations
}): Promise<PackageAppVisitSessionStatus> {
	const { session } = input
	if (session.expiresAt <= (input.now ?? Date.now())) return 'expired'
	if (await isPackageAppFrameRevoked(input.env, session)) return 'revoked'
	const authorized = await authorizePackageAppVisitorForOrg(
		{
			env: input.env,
			stableUserId: session.stableUserId,
			issuedAt: session.issuedAt,
			handle: session.handle,
			kodyId: session.kodyId,
			packageAppId: session.packageAppId,
			credential: session.credential ?? null,
		},
		input.authorizations,
	)
	// Serve also refuses an outside visitor whose "Run as me" approval is gone.
	return authorized.kind === 'ok' &&
		authorized.appId === input.appId &&
		!authorized.needsRunConsent
		? 'live'
		: 'revoked'
}
