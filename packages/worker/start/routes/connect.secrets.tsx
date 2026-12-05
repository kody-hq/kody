/** @jsxImportSource @emotion/react */
import { connectSecretsInput } from '../connect-input.ts'
import { createFileRoute } from '@tanstack/react-router'
import { resolveLegacyConnectSecrets } from '#start/server/connect'
import { ConnectSecretsOrgChooserPage } from '../pages/connect-secrets-org-chooser.tsx'
import { documentHead } from '../components/document-head.ts'
/**
 * Old approval links without an org in the path. Redirects to
 * `/@{slug}/-/connect/secrets` or asks which org when several hold the secrets.
 * Remove when: legacy `/connect/secrets` hits stay at zero.
 */
export const Route = createFileRoute('/connect/secrets')({
	staticData: { sessionVerification: 'page-data' },
	validateSearch: (search: Record<string, unknown>) => search,
	loaderDeps: ({ search }) => search,
	loader: ({ location }) =>
		resolveLegacyConnectSecrets({
			data: connectSecretsInput(location.searchStr),
		}),
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: Page,
})
function Page() {
	const { orgs, preselected } = Route.useLoaderData()
	const href = Route.useRouteContext().pageLocation.href
	return (
		<ConnectSecretsOrgChooserPage
			orgs={orgs}
			preselected={preselected}
			href={href}
		/>
	)
}
