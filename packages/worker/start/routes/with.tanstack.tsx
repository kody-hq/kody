/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { staticDocumentHead } from '../components/document-head.ts'
import { WithTanStackPage } from '../pages/with-tanstack.tsx'

export const Route = createFileRoute('/with/tanstack')({
	staticData: {
		anonymousDocumentCache: 'marketing',
		shell: { gutters: 'page' },
		sessionVerification: 'public',
	},
	head: staticDocumentHead('withTanStack'),
	component: WithTanStackPage,
})
