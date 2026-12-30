/** @jsxImportSource @emotion/react */
import { staticDocumentHead } from '../components/document-head.ts'
import { createFileRoute } from '@tanstack/react-router'
import { PartnersPage } from '../pages/partners.tsx'
import { loadPartners } from '#start/server/partners'
import { useShellData } from './__root.tsx'

export const Route = createFileRoute('/partners')({
	staticData: { shell: { gutters: 'page' }, sessionVerification: 'public' },
	head: staticDocumentHead('partners'),
	loader: () => loadPartners(),
	component: Partners,
})
function Partners() {
	const { session } = useShellData()
	return (
		<PartnersPage
			isSignedIn={session !== null}
			email={session?.email ?? ''}
			siteKey={Route.useLoaderData().siteKey}
		/>
	)
}
