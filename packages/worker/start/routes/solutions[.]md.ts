import { createFileRoute } from '@tanstack/react-router'
import { solutionsMarkdown } from '#start/server/solutions'
export const Route = createFileRoute('/solutions.md')({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: solutionsMarkdown } },
})
