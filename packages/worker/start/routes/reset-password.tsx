/** @jsxImportSource @emotion/react */
import { staticDocumentHead } from '../components/document-head.ts'
import { createFileRoute } from '@tanstack/react-router'
import { ResetPasswordRoute } from '../pages/reset-password.tsx'
import { readWebsiteAuthProviders } from '#start/server/auth-mutations'

export const Route = createFileRoute('/reset-password')({
	staticData: { sessionVerification: 'public' },
	head: staticDocumentHead('resetPassword'),
	loader: async ({ abortController }) => {
		const { signal } = abortController
		try {
			const { turnstileSiteKey } = await readWebsiteAuthProviders({ signal })
			return { turnstileSiteKey }
		} catch {
			signal.throwIfAborted()
			return { turnstileSiteKey: null }
		}
	},
	component: ResetPassword,
})

function ResetPassword() {
	const search = Route.useRouteContext().pageLocation.searchStr
	const { turnstileSiteKey } = Route.useLoaderData()
	return <ResetPasswordRoute key={search} turnstileSiteKey={turnstileSiteKey} />
}
