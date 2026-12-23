import { createDeploySkewRecoveryError } from '#client/reload-on-deploy-skew.ts'
import { readChat, readChatStreamPart } from '#start/server/chat'
import {
	chatMediaSchema,
	chatSnapshotSchema,
	type ChatSnapshot,
} from '#universal/kody-chat.ts'

// A conversation stays open across deploys. The app-wide deploy check rejects
// every background read from a newer build, which would strand the room and
// its threads until a reload. Accept those pages here, then validate them as
// the live socket does, so an incompatible payload never reaches a component.
const fetchAnyBuild = (input: RequestInfo | URL, init?: RequestInit) =>
	fetch(input, init)

export async function readChatPage(
	data: Parameters<typeof readChat>[0]['data'],
	signal?: AbortSignal,
): Promise<ChatSnapshot> {
	const page = chatSnapshotSchema.safeParse(
		await readChat({
			data: { ...data, supportsEdits: true },
			signal,
			fetch: fetchAnyBuild,
		}),
	)
	if (!page.success) throw createDeploySkewRecoveryError()
	return page.data
}

export async function readStreamPart(
	data: Parameters<typeof readChatStreamPart>[0]['data'],
) {
	const part = chatMediaSchema
		.nullable()
		.safeParse(await readChatStreamPart({ data, fetch: fetchAnyBuild }))
	if (!part.success) throw createDeploySkewRecoveryError()
	return part.data
}
