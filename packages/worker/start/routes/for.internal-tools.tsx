import { staticDocumentHead } from '../components/document-head.ts'
import { createFileRoute } from '@tanstack/react-router'
import { InternalToolsPage } from '../pages/internal-tools/internal-tools.tsx'
export const Route = createFileRoute('/for/internal-tools')({
	staticData: {
		anonymousDocumentCache: 'marketing',
		shell: { gutters: 'page' },
		sessionVerification: 'public',
	},
	head: staticDocumentHead('internalTools'),
	component: InternalToolsPage,
})
