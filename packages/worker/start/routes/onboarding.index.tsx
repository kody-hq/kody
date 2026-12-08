/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { redirectOnboardingEntry } from '#start/server/onboarding'

export const Route = createFileRoute('/onboarding/')({
	staticData: { sessionVerification: 'page-data' },
	validateSearch: (search: Record<string, unknown>) => search,
	loaderDeps: ({ search }) => search,
	loader: ({ location, abortController }) =>
		redirectOnboardingEntry({
			data: location.searchStr,
			signal: abortController.signal,
		}),
})
