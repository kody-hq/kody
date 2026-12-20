import { css } from '@tokenami/css'
import type { RepositoryOwnerOption } from '#universal/repository-create.ts'
import { spacing } from '#universal/styles/tokens.ts'
import type { CommunityInstallOrgPicker } from '../use-community-install-org.ts'
import { compactControlCss } from './field-control-styles.ts'
import { Select } from './input.tsx'

export function installOrgOptionLabel(owner: RepositoryOwnerOption) {
	if (owner.personal) return 'Personal workspace'
	return owner.displayName?.trim() || `@${owner.slug}`
}

/**
 * Picks the org one-click install forks into. Only orgs where the viewer may
 * create packages are offered, personal first.
 */
export function CommunityInstallOrgSelect(props: {
	picker: CommunityInstallOrgPicker
	disabled?: boolean
	/** Pill-height control for the package title action row. */
	compact?: boolean
}) {
	const { owners, selected, onSelect } = props.picker
	const personal = owners.find((owner) => owner.personal)
	const value = selected ?? personal?.slug ?? owners[0]?.slug ?? ''
	return (
		<label {...css(fieldCss, props.compact && compactControlCss)}>
			<span className={labelClass}>Fork into</span>
			<Select
				data-testid="community-install-org"
				disabled={props.disabled}
				value={value}
				onChange={(event) => onSelect(event.currentTarget.value)}
			>
				{owners.map((owner) => (
					<option key={owner.slug} value={owner.slug}>
						{installOrgOptionLabel(owner)}
					</option>
				))}
			</Select>
		</label>
	)
}

const fieldCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
}

const [labelClass] = css.compose({
	'--color': 'var(--color_text)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': 'var(--size_sm)',
	'--white-space': 'nowrap',
})()
