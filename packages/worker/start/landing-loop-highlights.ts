import { queryOptions } from '@tanstack/react-query'
import { loadLandingLoopHighlights } from '#start/server/landing-loop-highlights'

export type LandingLoopHighlights = Awaited<
	ReturnType<typeof loadLandingLoopHighlights>
>

export function landingLoopHighlightsQuery() {
	return queryOptions({
		queryKey: ['landing-loop-highlights'] as const,
		queryFn: ({ signal }) => loadLandingLoopHighlights({ signal }),
		staleTime: Infinity,
	})
}
