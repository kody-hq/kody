/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { restoreAccountDocumentPost } from '#start/server/auth-document-protocol'
import { loadRestoreAccountPage } from '#start/server/restore-account'
import { RestoreAccountPage } from '../pages/restore-account.tsx'

export const Route = createFileRoute('/restore-account')({
	server: { handlers: { POST: restoreAccountDocumentPost } },
	// Personalized: the account email and CSRF must not be publicly cached.
	staticData: { sessionVerification: 'page-data', shell: { mode: 'auth' } },
	loader: ({ abortController }) =>
		loadRestoreAccountPage({ signal: abortController.signal }),
	head: () => ({ meta: [{ title: 'Restore your account' }] }),
	component: RestoreAccountRoute,
})

function RestoreAccountRoute() {
	const data = Route.useLoaderData()
	return <RestoreAccountPage {...data} />
}
