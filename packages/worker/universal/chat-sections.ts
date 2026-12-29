import { z } from 'zod'
import { grantPresets } from '@kody-internal/shared/grant-presets.ts'
import { chatRoomPermissions } from '@kody-internal/shared/org-permissions.ts'

const id = z.string().min(1).max(128)
const version = z.int().nonnegative()
const name = z.string().trim().min(1).max(80)
const invite = z.enum(['read', 'use', 'contribute'])
const access = z.union([
	z.enum(grantPresets),
	z
		.array(z.enum(chatRoomPermissions))
		.min(1)
		.max(chatRoomPermissions.length)
		.refine(
			(list) => new Set(list).size === list.length,
			'Choose each permission once.',
		),
])
export const sectionDefaults = z
	.array(
		z.object({
			teamId: id.nullable(),
			access: access.refine(
				(level) => typeof level === 'string' || level.includes('chat:read'),
				'Include room history in section defaults.',
			),
		}),
	)
	.max(100)
	.refine(
		(rules) => new Set(rules.map((rule) => rule.teamId)).size === rules.length,
		'Choose one default per team.',
	)

export type ChatAccessLevel = z.infer<typeof access>
export type SectionRule = z.infer<typeof sectionDefaults>[number]
export type InvitePreset = z.infer<typeof invite>
export type ChatSection = {
	id: string
	name: string
	revision: number
	invitePreset: InvitePreset
	// Only workspace managers receive the rules.
	rules?: Array<SectionRule>
}
export type RoomSettings = {
	sectionId: string | null
	synced: boolean
	topic: string
	revision: number
}
export type ChatLayout = {
	canOrganize: boolean
	teamNames?: Record<string, string>
	sections: Array<ChatSection>
	rooms: Record<string, RoomSettings>
}
export const emptyChatLayout: ChatLayout = {
	canOrganize: false,
	sections: [],
	rooms: {},
}
export const defaultRoomSettings: RoomSettings = {
	sectionId: null,
	synced: false,
	topic: '',
	revision: 0,
}

const current = { id, revision: version }
const placement = z.object({ ...current, synced: z.boolean() })
export const chatSettingsChange = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('section'),
		current: z.object(current).nullable(),
		name,
		rules: sectionDefaults,
		invitePreset: invite,
	}),
	z.object({ type: z.literal('removeSection'), ...current }),
	z.object({
		type: z.literal('reorder'),
		ids: z.array(id).min(2).max(100),
		previous: z.array(id).min(2).max(100),
	}),
	z.object({
		type: z.literal('room'),
		...current,
		name,
		topic: z.string().trim().max(500),
		placement: placement.nullable().optional(),
	}),
	z.object({ type: z.literal('createRoom'), name, placement }),
	z.object({
		type: z.literal('grant'),
		roomId: id,
		subject: z.discriminatedUnion('type', [
			z.object({
				type: z.literal('user'),
				username: z.string().trim().min(1).max(64),
				memberId: id.optional(),
			}),
			z.object({ type: z.literal('team'), id }),
			z.object({ type: z.literal('org') }),
			z.object({ type: z.literal('existing'), grantId: id }),
		]),
		access,
		expiresAt: z.iso.datetime().nullable().optional(),
	}),
	z.object({ type: z.literal('revoke'), roomId: id, grantId: id }),
])
export type ChatSettingsChange = z.infer<typeof chatSettingsChange>
