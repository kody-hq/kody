import { createFileRoute } from '@tanstack/react-router'
import { audienceMarkdown } from '#start/server/solutions'
export const Route = createFileRoute('/for_/{$audience}.md')({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: audienceMarkdown } },
})
