import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute(
	'/file-uploads_/$orgSlug/$fileId/$writeId/$part',
)({
	staticData: { documentNavigation: true },
	server: {
		handlers: {
			PUT: async (input) => {
				const { putFilePart } = await import('#start/server/file-upload-part')
				return putFilePart(input)
			},
		},
	},
})
