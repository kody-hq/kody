import { z } from 'zod'
import type { PresentationAudienceData } from './workspace-presentation.ts'

export const presentationMemberAudienceToken = 'member'

export const presentationMediaStateSchema = z
	.array(
		z.object({
			key: z.string().min(1).max(256),
			time: z.number().nonnegative().max(86_400),
			paused: z.boolean(),
			rate: z.number().min(0.0625).max(16),
		}),
	)
	.max(16)

export type PresentationMediaState = z.infer<
	typeof presentationMediaStateSchema
>

export const presentationPositionSchema = z.object({
	slideId: z.uuid(),
	fragment: z.number().int().min(0).max(99),
	media: presentationMediaStateSchema.optional(),
})

export type PresentationPosition = z.infer<typeof presentationPositionSchema>

export type PresentationSession = PresentationPosition & {
	id: string
	presenterId: string
	revisionId: string
	startedAt: number
	lastSeenAt: number
	mediaObservedAt?: number
	endedAt?: number
	invitationHash?: string
	audienceData?: PresentationAudienceData
}

export function presentationSessionStatus(
	session: PresentationSession,
	now = Date.now(),
): 'live' | 'reconnecting' | 'ended' {
	if (session.endedAt !== undefined || now - session.lastSeenAt > 86_400_000)
		return 'ended'
	return now - session.lastSeenAt > 12_000 ? 'reconnecting' : 'live'
}

export function presentationAudiencePosition(
	session: PresentationSession,
	now = Date.now(),
) {
	return {
		status: presentationSessionStatus(session, now),
		position: {
			slideId: session.slideId,
			fragment: session.fragment,
			media: session.media,
			mediaElapsedMs:
				session.mediaObservedAt === undefined
					? undefined
					: Math.max(0, now - session.mediaObservedAt),
			revisionId: session.revisionId,
		},
	}
}
