import {
	readGrantProfileId,
	readOrgAccessClaim,
} from '#worker/orgs/oauth-grant.ts'

export function oidcSubject(props: {
	userId: string
	personId?: string
	orgId?: string
	orgAccess?: unknown
}) {
	const claim = readOrgAccessClaim(props)
	const personId = props.personId ?? props.userId
	if (claim?.mode !== 'single') return personId
	if (
		!('orgAccess' in props) &&
		claim.orgId === props.userId &&
		readGrantProfileId(props) === null
	)
		return props.userId
	return `org:${encodeURIComponent(claim.orgId)}:user:${encodeURIComponent(personId)}`
}

/** Only use with a verified ID token when matching a browser login. */
export function oidcSubjectBelongsToUser(subject: string, userId: string) {
	if (subject === userId) return true
	const orgSubject = /^org:([^:]+):user:([^:]+)$/.exec(subject)
	return orgSubject?.[2] === encodeURIComponent(userId)
}
