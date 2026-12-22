import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'

/** Shared by the grant checklist and API token scope descriptions. */
export const chatPermissionDescriptions = {
	'chat:create': 'Create shared chat rooms.',
	'chat:dm': 'Start direct conversations.',
	'chat:read': 'Read room details and message history.',
	'chat:presence': 'Join a room and show your presence.',
	'chat:activity': 'Show typing and intent to respond.',
	'chat:subscribe': 'Subscribe to personal room notifications.',
	'chat:events': 'Send room events to package or webhook automations.',
	'chat:write': 'Post top-level messages.',
	'chat:thread': 'Reply in threads.',
	'chat:react': 'React with emoji.',
	'chat:mention': 'Notify people with mentions.',
	'chat:mention_team': 'Notify teams with mentions.',
	'chat:ask': 'Ask questions.',
	'chat:request_approval': 'Request human approval.',
	'chat:answer': 'Answer questions.',
	'chat:approve': 'Approve or decline requests as a human.',
	'chat:upload': 'Upload and attach files.',
	'chat:download': 'Download shared attachments.',
	'chat:stream': 'Publish context streams without captions.',
	'chat:transcribe': 'Publish live caption cues.',
	'chat:read_stream': 'Read context streams and live captions.',
	'chat:trust':
		'Choose whose requests your agents can act on from the website.',
	'chat:pause': 'Put a conversation on hold.',
	'chat:moderate': 'Control other people’s bots.',
	'chat:import': 'Import historical context.',
	'chat:manage_access': 'Share a room, invite people, and manage grants.',
	'chat:delete': 'Delete a room.',
} satisfies Record<Extract<OrgPermission, `chat:${string}`>, string>

export function isChatPermission(
	value: string,
): value is keyof typeof chatPermissionDescriptions {
	return Object.hasOwn(chatPermissionDescriptions, value)
}
