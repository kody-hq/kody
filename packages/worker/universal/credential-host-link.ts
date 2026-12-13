import { orgResourcePath } from '#universal/org-pages.ts'

export const credentialEditHostsAnchor = 'edit-hosts'
export const builtInOAuthHostsGuidance =
	'Kody sets the hosts of a connection to a built-in app. Ask support to add a host.'

export function credentialEditHostsHref(orgSlug: string, credentialId: string) {
	return `${orgResourcePath(orgSlug, 'credentials', encodeURIComponent(credentialId))}#${credentialEditHostsAnchor}`
}
