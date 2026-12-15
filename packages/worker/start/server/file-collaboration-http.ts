import { z } from 'zod'
import { fileIdSchema } from '#universal/files.ts'
import { presentationMemberAudienceToken } from '#universal/presentation-session.ts'
const scope = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	fileId: fileIdSchema,
})

export async function fileCollaborationHttp({
	params,
}: {
	params: { orgSlug: string; fileId: string }
}): Promise<Response> {
	const [
		{ getRequest },
		{ withWebsiteRead },
		{ websiteCapabilityContext },
		{ connectFileCollaboration },
		{ readParsedAuthSession, getAuthSessionExpiresAtMs },
	] = await Promise.all([
		import('@tanstack/react-start/server'),
		import('./mutation-context.ts'),
		import('../../src/app/website-capability.ts'),
		import('../../src/files/service.ts'),
		import('../../src/app/auth-session.ts'),
	])
	const request = getRequest(),
		url = new URL(request.url)
	if (
		request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
		request.headers.get('Origin') !== url.origin
	)
		return new Response('Invalid connection', { status: 403 })
	const parsed = scope
		.extend({ sessionId: fileIdSchema })
		.safeParse({ ...params, sessionId: url.searchParams.get('session') })
	if (!parsed.success) return new Response('Not found', { status: 404 })
	try {
		if (url.searchParams.has('audience'))
			return await openPresentationAudience(request, url, parsed.data)
		return await withWebsiteRead(
			{ scope: { orgSlug: params.orgSlug, requireMembership: false } },
			async (context) => {
				const parsedSession = await readParsedAuthSession(request)
				if (!parsedSession?.issuedAt) throw new Error('Session expired.')
				return connectFileCollaboration(
					websiteCapabilityContext(context),
					params.fileId,
					parsed.data.sessionId,
					{
						issuedAt: parsedSession.issuedAt,
						expiresAt: getAuthSessionExpiresAtMs({
							rememberMe: parsedSession.session.rememberMe,
							issuedAt: parsedSession.issuedAt,
						}),
					},
					url.searchParams.get('observe') === '1',
				)
			},
		)
	} catch {
		return new Response('File unavailable', {
			status: 403,
			headers: { 'Cache-Control': 'private, no-store' },
		})
	}
}

async function openPresentationAudience(
	request: Request,
	url: URL,
	{ orgSlug, fileId, sessionId }: z.infer<typeof scope> & { sessionId: string },
) {
	const token = url.searchParams.get('audience')
	const revision = fileIdSchema
		.optional()
		.parse(url.searchParams.get('revision') ?? undefined)
	const { fileRoomRpc } = await import('../../src/files/room-client.ts')
	if (token === presentationMemberAudienceToken) {
		const [
			{ withWebsiteRead },
			{ readParsedAuthSession, getAuthSessionExpiresAtMs },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/auth-session.ts'),
		])
		return withWebsiteRead(
			{ scope: { orgSlug, requireMembership: false } },
			async ({ env, user }) => {
				const auth = await readParsedAuthSession(request)
				if (!auth?.issuedAt) throw new Error('Session expired.')
				const ownerId = user.request.org.id
				return fileRoomRpc(env, ownerId, fileId).openAudience(
					{
						ownerId,
						fileId,
						sessionId,
						access: {
							kind: 'member',
							request: user.request,
							session: {
								issuedAt: auth.issuedAt,
								expiresAt: getAuthSessionExpiresAtMs({
									issuedAt: auth.issuedAt,
									rememberMe: auth.session.rememberMe,
								}),
							},
						},
					},
					revision,
				)
			},
		)
	}
	if (!token || !/^[a-f0-9]{64}$/.test(token))
		throw new Error('Presentation unavailable.')
	const rootId = fileIdSchema.parse(url.searchParams.get('root'))
	const invite = url.searchParams.get('invite') === '1'
	if (invite && rootId !== fileId) throw new Error('Presentation unavailable.')
	const [
		{ getStartRequestEnv },
		{ resolveLivePresentationFile, resolvePublicPresentationFile },
		{ sha256Hex },
	] = await Promise.all([
		import('./request-env.ts'),
		import('../../src/files/public-links.ts'),
		import('@kody-internal/shared/sha256.ts'),
	])
	const env = getStartRequestEnv()
	const tokenHash = await sha256Hex(new TextEncoder().encode(token))
	const { ownerId } = invite
		? await resolveLivePresentationFile(env, orgSlug, fileId)
		: await resolvePublicPresentationFile(
				env,
				orgSlug,
				rootId,
				fileId,
				tokenHash,
			)
	return fileRoomRpc(env, ownerId, fileId).openAudience(
		{
			ownerId,
			fileId,
			sessionId,
			access: invite
				? { kind: 'invite', orgSlug, tokenHash }
				: { kind: 'public', orgSlug, rootId, tokenHash },
		},
		revision,
	)
}
