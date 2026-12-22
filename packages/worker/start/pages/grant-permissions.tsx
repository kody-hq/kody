/** @jsxImportSource @emotion/react */
import {
	chatCreationPermissions,
	chatRoomPermissions,
} from '@kody-internal/shared/org-permissions.ts'
import {
	chatPermissionDescriptions,
	isChatPermission,
} from '#universal/chat-permissions.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Checkbox } from '../components/choice-controls.tsx'

/** Profile grants, token scopes and custom room grants all select exact permissions. */
export function GrantPermissionChecklist({
	permissions,
	selected,
	onChange,
	token = false,
}: {
	permissions: ReadonlyArray<string>
	selected: ReadonlySet<string>
	onChange: (next: Set<string>) => void
	token?: boolean
}) {
	const other = permissions.filter(
		(permission) => !isChatPermission(permission),
	)
	const chat = [...chatCreationPermissions, ...chatRoomPermissions].filter(
		(permission) => permissions.includes(permission),
	)
	function checkbox(permission: string) {
		return (
			<Checkbox
				value={permission}
				checked={selected.has(permission)}
				onChange={(event) => {
					const next = new Set(selected)
					if (event.currentTarget.checked) next.add(permission)
					else next.delete(permission)
					onChange(next)
				}}
			/>
		)
	}
	return (
		<>
			{other.length ? (
				<div
					css={{
						display: token ? 'grid' : 'flex',
						flexWrap: 'wrap',
						gap: token ? spacing.sm : `${spacing.xs} ${spacing.md}`,
					}}
				>
					{other.map((permission) => (
						<label key={permission} css={checkLabelCss}>
							{checkbox(permission)}
							{!token && permission === 'secret:read_local' ? (
								'read locally'
							) : (
								<code>{permission}</code>
							)}
						</label>
					))}
				</div>
			) : null}
			{chat.length ? (
				<div
					css={{
						display: 'grid',
						gridTemplateColumns:
							'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))',
						gridAutoRows: 'max-content',
						gap: spacing.sm,
						padding: spacing.xs,
						maxBlockSize: 'min(50dvh, 28rem)',
						overflowY: 'auto',
					}}
				>
					{chat.map((permission) => (
						<label
							key={permission}
							css={[
								checkLabelCss,
								{ alignItems: 'flex-start', gap: spacing.sm },
							]}
						>
							{checkbox(permission)}
							<span css={{ display: 'grid', gap: spacing.xs, minWidth: 0 }}>
								{chatPermissionDescriptions[permission]}
								<code
									css={{ color: colors.textMuted, overflowWrap: 'anywhere' }}
								>
									{permission}
								</code>
							</span>
						</label>
					))}
				</div>
			) : null}
		</>
	)
}

const checkLabelCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.xs,
	fontSize: typography.fontSize.sm,
	cursor: 'pointer',
}
