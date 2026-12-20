import '../../.generated/tokenami-marketing.css'
import { css } from '@tokenami/css'
import type { ReactNode } from 'react'
import { trackAcquisitionOnboardingClick } from '#client/acquisition-analytics.ts'

export function AcquisitionPage({
	pageKey,
	children,
}: {
	pageKey: string
	children: ReactNode
}) {
	return (
		<div
			{...css({ '--display': 'contents' })}
			data-acquisition-page={pageKey}
			onClick={(event) => {
				const target = event.target instanceof Element ? event.target : null
				if (target?.closest('a')?.getAttribute('href') === '/onboarding')
					trackAcquisitionOnboardingClick(pageKey)
			}}
		>
			{children}
		</div>
	)
}
