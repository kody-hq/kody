import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { RepositoryOwnerOption } from '#universal/repository-create.ts'
import { loadCommunityInstallOrgs } from '#start/server/community-mutations'
import { useMatchedPageScope } from './use-matched-page-scope.ts'

export type CommunityInstallOrgPicker = {
	owners: Array<RepositoryOwnerOption>
	/** Slug of the picked org, or null for the personal org. */
	selected: string | null
	onSelect: (slug: string) => void
}

/** `?org=` from a search string, normalized the way the server reads it. */
function requestedInstallOrg(searchStr: string): string | null {
	const value = new URLSearchParams(searchStr).get('org')
	return value?.trim().replace(/^@/, '').toLowerCase() || null
}

/**
 * The org one-click install forks into. It lives in `?org=` so a link from an
 * org's Repositories page preselects it and the page data (install badges)
 * reloads for it. Personal is the default and drops the param.
 */
export function useCommunityInstallOrg(
	loggedIn: boolean,
	pickerOpen: boolean,
): {
	org: string | null
	picker: CommunityInstallOrgPicker | null
	pickerPending: boolean
	pickerError: boolean
	/** The forkable orgs, fetched now if the list has not loaded yet. */
	loadOwners: () => Promise<Array<RepositoryOwnerOption>>
} {
	const { actorKey, pageLocation } = useMatchedPageScope()
	const navigate = useNavigate()
	const queryClient = useQueryClient()
	const requested = requestedInstallOrg(pageLocation.searchStr)
	const queryOptions = {
		queryKey: ['community-install-orgs', actorKey],
		queryFn: () => loadCommunityInstallOrgs({ data: {} }),
		staleTime: 60_000,
		meta: { actorKey },
	}
	const query = useQuery({
		...queryOptions,
		enabled: pickerOpen && loggedIn && actorKey != null,
	})
	const loadOwners = async () => {
		const { owners } = await queryClient.ensureQueryData({
			...queryOptions,
			revalidateIfStale: true,
		})
		return owners
	}
	const owners = query.data?.owners ?? []
	const match = requested
		? owners.find((owner) => owner.slug.toLowerCase() === requested)
		: undefined
	// A browser may be signed into a different account from the app that
	// opened the link. Keep an unavailable slug until the user picks another.
	const org = match ? (match.personal ? null : match.slug) : requested
	const pickerState = {
		org,
		loadOwners,
		pickerPending: query.isPending,
		pickerError: query.isError,
	}
	if (!owners.length || (owners.length === 1 && (!requested || match)))
		return { ...pickerState, picker: null }
	return {
		...pickerState,
		picker: {
			owners,
			selected: org,
			onSelect: (slug) => {
				const owner = owners.find((option) => option.slug === slug)
				const params = new URLSearchParams(pageLocation.searchStr)
				if (!owner || owner.personal) params.delete('org')
				else params.set('org', owner.slug)
				const search = params.toString()
				void navigate({
					to: `${pageLocation.pathname}${search ? `?${search}` : ''}`,
					replace: true,
					resetScroll: false,
				})
			},
		},
	}
}
