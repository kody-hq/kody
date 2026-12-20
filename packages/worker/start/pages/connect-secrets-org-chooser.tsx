import { css } from '@tokenami/css'
import {
	pageDescriptionCss,
	pageEyebrowCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { ConnectSecretsOrgChooser } from './connect-secrets-org.tsx'

/** Remove when: legacy `/connect/secrets` hits stay at zero. */
export function ConnectSecretsOrgChooserPage(props: {
	orgs: ReadonlyArray<{ slug: string; displayName: string | null }>
	preselected: string
	href: string
}) {
	return (
		<section
			{...css(stackedPageCss, { '--max-width': '32rem', '--margin': '0 auto' })}
			data-testid="connect-secrets-org-chooser-page"
		>
			<header
				{...css(pageHeaderCss, {
					'--justify-items': 'center',
					'--text-align': 'center',
				})}
			>
				<span {...css(pageEyebrowCss)}>Allow secret hosts</span>
				<h1 {...css(pageTitleCss)}>Choose an organization</h1>
				<p {...css(pageDescriptionCss)}>
					Approval links now name the organization that owns the secret.
				</p>
			</header>
			<ConnectSecretsOrgChooser {...props} />
		</section>
	)
}
