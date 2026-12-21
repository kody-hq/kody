import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { listPinnedConnectionsForOrg } from '#worker/integrations/pinned-connections.ts'
import {
	loadOrgBindingForOrg,
	loadOrgBindingForPerson,
} from '#worker/orgs/repo.ts'
import {
	deriveRequestContext,
	type RequestOrgBinding,
} from '#worker/request-context/request-context.ts'
import {
	listUsableCredentials,
	liveUsableCredentials,
} from './credential-candidates.ts'

function bindVisitor(request: RequestContext, binding: RequestOrgBinding) {
	return deriveRequestContext({
		user: {
			userId: request.actor!.userId,
			username: request.actor!.username ?? undefined,
		},
		source: { kind: 'package-app' },
		orgBinding: binding,
		scopes: request.credential.scopes,
		profileId: request.credential.profileId,
		profileChain: request.credential.profileChain,
		profileOrgId: request.credential.profileOrgId ?? request.org.id,
	})
}

export async function loadAppVisitorCredentialRequests(input: {
	db: D1Database
	visitor: RequestContext
	appOrgId: OwnerId
}) {
	const { db, visitor, appOrgId } = input
	const personId = visitor.actor!.userId
	const [personal, appOrg] = await Promise.all([
		loadOrgBindingForPerson(db, personId),
		loadOrgBindingForOrg(db, personId, appOrgId),
	])
	return {
		personal: bindVisitor(visitor, personal),
		team:
			appOrg?.role && appOrgId !== personal.org.id
				? bindVisitor(visitor, appOrg)
				: null,
	}
}

export async function listAppVisitorCredentialPicks(input: {
	env: Env
	requests: Awaited<ReturnType<typeof loadAppVisitorCredentialRequests>>
	packageId?: string | null
}) {
	const { env, requests, packageId } = input
	const { personal, team } = requests
	const [personalRows, teamRows, pinned] = await Promise.all([
		listUsableCredentials({ env, request: personal, packageId }),
		team ? listUsableCredentials({ env, request: team }) : [],
		team
			? listPinnedConnectionsForOrg({
					db: env.APP_DB,
					pinnedOrgId: team.org.id,
					ownerPersonId: team.actor!.userId,
				})
			: [],
	])
	const pinnedIds = new Set(pinned.map(({ credentialId }) => credentialId))
	return [
		...liveUsableCredentials(personalRows).map((credential) => ({
			credential,
			request: personal,
			teamSlug: null,
		})),
		...(team
			? liveUsableCredentials(teamRows)
					.filter(({ id }) => pinnedIds.has(id))
					.map((credential) => ({
						credential,
						request: team,
						teamSlug: team.org.slug,
					}))
			: []),
	]
}

export async function appVisitorOwnsPinnedConnection(input: {
	db: D1Database
	team: RequestContext
	credentialId: string
}) {
	const rows = await listPinnedConnectionsForOrg({
		db: input.db,
		pinnedOrgId: input.team.org.id,
		ownerPersonId: input.team.actor!.userId,
		credentialId: input.credentialId,
	})
	return rows.length > 0
}
