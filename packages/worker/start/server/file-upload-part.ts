import { z } from 'zod'
import { uploadPartBytes } from '#universal/file-uploads.ts'
import { fileIdSchema } from '#universal/files.ts'

const partSchema = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	fileId: fileIdSchema,
	writeId: fileIdSchema,
	part: z.coerce.number().int().positive(),
})
export async function putFilePart({
	request,
	params,
}: {
	request: Request
	params: Record<string, string>
}) {
	const [
		{ isSameOriginFormPost },
		{ withWebsiteMutation },
		{ websiteCapabilityContext },
		{ uploadFilePart },
		{ isMcpCallerError },
	] = await Promise.all([
		import('./auth-document-protocol.ts'),
		import('./mutation-context.ts'),
		import('#app/website-capability.ts'),
		import('#worker/files/service.ts'),
		import('#worker/errors/caller-error.ts'),
	])
	if (!isSameOriginFormPost(request)) return new Response(null, { status: 403 })
	const input = partSchema.safeParse(params)
	const bytes = Number(request.headers.get('content-length'))
	const body = request.body
	if (
		!input.success ||
		!body ||
		!Number.isSafeInteger(bytes) ||
		bytes < 1 ||
		bytes > uploadPartBytes
	)
		return new Response(null, { status: 400 })
	const { orgSlug: slug, fileId, writeId, part } = input.data
	return withWebsiteMutation(
		{ scope: { orgSlug: slug, requireMembership: false } },
		async (context) => {
			try {
				await uploadFilePart(
					websiteCapabilityContext(context),
					fileId,
					writeId,
					part,
					bytes,
					body,
				)
				return new Response(null, { status: 204 })
			} catch (error) {
				if (isMcpCallerError(error) && error instanceof Error)
					return Response.json({ message: error.message }, { status: 400 })
				throw error
			}
		},
	)
}
