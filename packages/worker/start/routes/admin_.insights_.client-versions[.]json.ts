import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/admin_/insights_/client-versions.json')({
	staticData: { documentNavigation: true },
	server: {
		handlers: {
			GET: async ({ request }) => {
				const [{ handleAdminClientVersions }, { getStartRequestEnv }] =
					await Promise.all([
						import('#app/handlers/admin-client-versions.ts'),
						import('../server/request-env.ts'),
					])
				return handleAdminClientVersions(request, getStartRequestEnv())
			},
		},
	},
})
