/** @jsxImportSource @emotion/react */
import { permissionsForGrantPreset } from '@kody-internal/shared/grant-presets.ts'
import { chatRoomPermissions } from '@kody-internal/shared/org-permissions.ts'
import type { ChatSection, ChatAccessLevel } from '#universal/chat-sections.ts'
import { chatPermissionDescriptions } from '#universal/chat-permissions.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { Checkbox } from '../../components/choice-controls.tsx'
import { Disclosure } from '../../components/disclosure.tsx'
import { Field } from '../../components/field.tsx'
import { Select } from '../../components/input.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { muted } from './shared.tsx'

export const levels = {
	read: 'Read',
	use: 'Use',
	contribute: 'Contribute',
	manage: 'Manage',
}
export function accessLabel(level: ChatAccessLevel) {
	return typeof level === 'string'
		? levels[level]
		: 'Custom (' + level.length + ')'
}
export function SectionAudience({
	section,
	teamNames,
}: {
	section: ChatSection
	teamNames?: Record<string, string>
}) {
	if (!section.rules?.length) return null
	return (
		<Stack gap="xs">
			{section.rules.map(({ teamId, access }) => {
				const permissions =
					typeof access === 'string'
						? permissionsForGrantPreset('chat', access)
						: access
				return (
					<Disclosure
						key={teamId ?? 'everyone'}
						tone="muted"
						css={{ overflowWrap: 'anywhere', '& > summary': { width: '100%' } }}
						summary={
							<Inline as="span" justify="between" gap="xs" css={{ flex: 1 }}>
								<bdi>
									{teamId
										? (teamNames?.[teamId] ?? 'Unavailable team')
										: 'Everyone in this workspace'}
								</bdi>
								<strong>{accessLabel(access)}</strong>
							</Inline>
						}
					>
						<ul css={{ ...muted, paddingInlineStart: spacing.lg }}>
							{chatRoomPermissions
								.filter((action) => permissions.includes(action))
								.map((action) => (
									<li key={action}>{chatPermissionDescriptions[action]}</li>
								))}
						</ul>
					</Disclosure>
				)
			})}
		</Stack>
	)
}

export function RoomPlacement({
	sections,
	teamNames,
	section,
	synced,
	choose,
	sync,
	creating,
	disabled,
}: {
	sections: Array<ChatSection>
	teamNames?: Record<string, string>
	section?: ChatSection
	synced: boolean
	choose?: (value?: ChatSection) => void
	sync: (value: boolean) => void
	creating?: boolean
	disabled: boolean
}) {
	return (
		<Stack gap="sm">
			{choose ? (
				<Field label="Section">
					<Select
						disabled={disabled}
						value={section?.id ?? ''}
						onChange={(e) => {
							const next = sections.find(
								(item) => item.id === e.currentTarget.value,
							)
							choose(next)
							sync(!!next)
						}}
					>
						<option value="">No section</option>
						{sections.map((item) => (
							<option key={item.id} value={item.id}>
								{item.name}
							</option>
						))}
					</Select>
				</Field>
			) : null}
			{section ? (
				<>
					<label>
						<Inline as="span" gap="sm" wrap={false}>
							<Checkbox
								disabled={disabled}
								checked={synced}
								onChange={(e) => sync(e.currentTarget.checked)}
							/>
							Sync permissions with this section
						</Inline>
					</label>
					{synced ? (
						<SectionAudience section={section} teamNames={teamNames} />
					) : null}
					<p css={muted}>
						{synced
							? section.rules?.length
								? (creating
										? 'Section permissions apply to this room.'
										: 'Section permissions include the full room history.') +
									' Future changes apply automatically.'
								: 'No one gains access now. Future changes to section permissions apply here.'
							: 'This room uses its own permissions.'}
					</p>
				</>
			) : null}
		</Stack>
	)
}
