/** @jsxImportSource @emotion/react */
import { staticDocumentHead } from '../components/document-head.ts'
import { createFileRoute } from '@tanstack/react-router'
import { PricingPage } from '../pages/pricing.tsx'
import { FreePricingPage } from '../pages/free-pricing.tsx'
import { loadFreePricingVisibility } from '#start/server/free-pricing-visibility'
import { useShellData } from './__root.tsx'

export const Route = createFileRoute('/pricing')({
	staticData: {
		anonymousDocumentCache: 'marketing',
		shell: { gutters: 'page' },
		sessionVerification: 'public',
	},
	head: staticDocumentHead('pricing'),
	loader: () => loadFreePricingVisibility(),
	component: Pricing,
})

function Pricing() {
	const { session } = useShellData()
	const { showFreePricing } = Route.useLoaderData()
	if (showFreePricing) {
		return <FreePricingPage isSignedIn={session !== null} />
	}
	return <PricingPage isSignedIn={session !== null} />
}
