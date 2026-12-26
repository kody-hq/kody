import type { GrantPreset } from '@kody-internal/shared/grant-presets.ts'
import type { OrgSubjectAccessItem } from '#universal/org-people-mutations.ts'

export const orgResourcePresetChoices: Record<
	OrgSubjectAccessItem['resourceType'],
	ReadonlyArray<{ value: GrantPreset; label: string }>
> = {
	package: [
		{ value: 'read', label: 'Read: see and fork the source' },
		{ value: 'use', label: 'Use: run it' },
		{ value: 'contribute', label: 'Contribute: run and change it' },
		{ value: 'manage', label: 'Manage: also publish, delete, and share' },
	],
	app: [
		{ value: 'use', label: 'Use: open the app' },
		{ value: 'manage', label: 'Manage: also share the app' },
	],
	credential: [
		{ value: 'use', label: 'Use: runs can use it, value stays hidden' },
		{ value: 'contribute', label: 'Contribute: use and update it' },
		{ value: 'manage', label: 'Manage: also delete and share it' },
	],
	chat: [
		{ value: 'read', label: 'Read messages, streams, and attachments' },
		{ value: 'use', label: 'Use presence, alerts, trust, and events' },
		{
			value: 'contribute',
			label: 'Contribute messages, replies, and approvals',
		},
		{
			value: 'manage',
			label: 'Manage access, moderation, imports, and deletion',
		},
	],
}
