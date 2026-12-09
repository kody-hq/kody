import { orgResourcePath } from '#universal/org-pages.ts'

export const credentialEditHostsAnchor = 'edit-hosts'

export function credentialEditHostsHref(orgSlug: string, credentialId: string) {
	return `${orgResourcePath(orgSlug, 'credentials', encodeURIComponent(credentialId))}#${credentialEditHostsAnchor}`
}
