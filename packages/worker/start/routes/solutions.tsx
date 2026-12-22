import { createFileRoute } from '@tanstack/react-router'
import { staticDocumentHead } from '../components/document-head.ts'
import { negotiatedDocument } from '../document-negotiation.ts'
import { negotiateSolutions } from '#start/server/solutions'
import { SolutionsPage } from '../pages/solutions.tsx'

export const Route = createFileRoute('/solutions')({
	staticData: {
		anonymousDocumentCache: 'marketing',
		shell: { gutters: 'page' },
		sessionVerification: 'public',
	},
	server: {
		middleware: [negotiatedDocument],
		handlers: { GET: negotiateSolutions },
	},
	head: staticDocumentHead('solutions'),
	component: SolutionsPage,
})
