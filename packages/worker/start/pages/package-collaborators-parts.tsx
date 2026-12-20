import { css, type TokenamiProperties } from '@tokenami/css'
import { nativeDisclosureCss } from '#universal/styles/style-primitives.ts'
import {
	type PackageCollaboratorPermission,
	type PackageCollaboratorPreset,
	type PackageCollaboratorView,
	isPackageCollaboratorPreset,
	packageCollaboratorKindLabel,
	packageCollaboratorPermissionOptions,
	packageCollaboratorPresetLabel,
	packageCollaboratorPresets,
} from '#universal/package-collaborators.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Checkbox } from '../components/choice-controls.tsx'

export function collaboratorName(collaborator: PackageCollaboratorView) {
	if (collaborator.subjectType !== 'user') return collaborator.label
	return collaborator.displayName?.trim() || collaborator.label
}

export function collaboratorDetail(collaborator: PackageCollaboratorView) {
	const kind = packageCollaboratorKindLabel(collaborator.kind)
	if (collaborator.subjectType === 'org') {
		const count = collaborator.teamMemberCount
		const members =
			count === null ? null : `${count} ${count === 1 ? 'member' : 'members'}`
		return [members, 'including anyone who joins later']
			.filter(Boolean)
			.join(' · ')
	}
	if (collaborator.subjectType === 'team') {
		const count = collaborator.teamMemberCount
		return count === null
			? kind
			: `${kind} · ${count} ${count === 1 ? 'member' : 'members'}`
	}
	return collaborator.displayName?.trim()
		? `${collaborator.label} · ${kind}`
		: kind
}

export function readPreset(event: {
	currentTarget: HTMLSelectElement
}): PackageCollaboratorPreset | null {
	const value = (event.currentTarget as HTMLSelectElement).value
	return isPackageCollaboratorPreset(value) ? value : null
}

export function renderPresetOptions(
	_selected: PackageCollaboratorPreset | null,
) {
	return packageCollaboratorPresets.map((preset) => (
		<option key={preset} value={preset}>
			{packageCollaboratorPresetLabel(preset)}
		</option>
	))
}

/**
 * Escape hatch under a preset picker: an explicit permission list, the same
 * one the API accepts. Any checked permission replaces the preset.
 */
export function AdvancedPermissionsField(props: {
	value: Array<PackageCollaboratorPermission>
	onChange: (value: Array<PackageCollaboratorPermission>) => void
	disabled?: boolean
	testId: string
}) {
	return (
		<details {...css(nativeDisclosureCss)} data-testid={props.testId}>
			<summary>Advanced: choose permissions</summary>
			<fieldset {...css(advancedFieldsetCss)} disabled={props.disabled}>
				<legend {...css(mutedCopyCss)}>
					Checking any permission replaces the preset. Leave all unchecked to
					use the preset.
				</legend>
				{packageCollaboratorPermissionOptions.map((option) => {
					const checked = props.value.includes(option.permission)
					return (
						<label key={option.permission} className={advancedOptionClass}>
							<Checkbox
								checked={checked}
								value={option.permission}
								{...css({
									'--margin-top': spacing.xs,
									'--accent-color': colors.primary,
								})}
								onChange={() => {
									props.onChange(
										checked
											? props.value.filter(
													(permission) => permission !== option.permission,
												)
											: packageCollaboratorPermissionOptions
													.map((entry) => entry.permission)
													.filter(
														(permission) =>
															permission === option.permission ||
															props.value.includes(permission),
													),
									)
								}}
							/>
							<span {...css({ '--display': 'grid', '--gap': '0.1rem' })}>
								<span {...css({ '--font-weight': 600 })}>{option.label}</span>
								<span {...css(rowDetailCss)}>{option.description}</span>
							</span>
						</label>
					)
				})}
			</fieldset>
		</details>
	)
}

/** Preset or permission list for a write, whichever the form holds. */
export function presetOrPermissions(
	preset: PackageCollaboratorPreset,
	permissions: Array<PackageCollaboratorPermission>,
) {
	return permissions.length > 0
		? { preset: null, permissions }
		: { preset, permissions: undefined }
}

const advancedFieldsetCss: TokenamiProperties = {
	'--margin': 0,
	'--margin-top': spacing.sm,
	'--padding': 0,
	'--border': 'none',
	'--display': 'grid',
	'--gap': spacing.sm,
	'--min-width': '0',
}

const [advancedOptionClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': 'var(--space_sm)',
	'--cursor': 'pointer',
})()

export const mutedCopyCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
}

export const listCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.sm,
}

export const rowCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.md,
	'--min-width': '0',
	'--padding': `${spacing.md} ${spacing.md}`,
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--mobile_flex-wrap': 'wrap',
	'--mobile_align-items': 'flex-start',
}

export const rowTextCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--min-width': '0',
	'--flex': '1 1 auto',
	'--mobile_flex': '1 1 0%',
	'--mobile_max-width': '100%',
}

export const rowNameCss: TokenamiProperties = {
	'--font-weight': 650,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
	'--mobile_white-space': 'normal',
	'--mobile_overflow-wrap': 'anywhere',
}

export const rowDetailCss: TokenamiProperties = {
	'--font-size': typography.fontSize.sm,
	'--color': colors.textMuted,
	'--min-width': '0',
	'--mobile_overflow-wrap': 'anywhere',
}

export const rowActionsCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
	'--align-items': 'center',
	'--flex-shrink': 0,
	'--mobile_flex': '1 0 100%',
	'--mobile_max-width': '100%',
	'--mobile_min-width': '0',
}

export const selectCss: TokenamiProperties = {
	'--width': 'auto',
	'--min-width': '8rem',
	'--padding': `${spacing.sm} ${spacing.sm}`,
	'--mobile_min-width': 'min(100%, 8rem)',
	'--mobile_max-width': '100%',
}

export const formCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.lg,
}

export const iconWellCss: TokenamiProperties = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '2.75rem',
	'--height': '2.75rem',
	'--flex-shrink': 0,
	'--border-radius': radius.full,
	'--color': colors.textMuted,
	'--background-color': colors.background,
}

export const unmappableWarningCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.warningText,
	'--font-size': '0.875rem',
	'--line-height': 1.45,
}

export const unmappableAllowCss: TokenamiProperties = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--font-size': '0.875rem',
	'--color': colors.text,
}
