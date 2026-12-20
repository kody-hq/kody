import { css } from '@tokenami/css'
import { getAccentCalloutCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

export function PackageUnmappableCredentialsCallout(props: {
	notice: string | undefined
	collaboratorsHref: string
}) {
	if (!props.notice) return null
	return (
		<aside
			data-testid="package-unmappable-credentials-notice"
			{...calloutProps}
			aria-labelledby="package-unmappable-credentials-heading"
		>
			<h3 id="package-unmappable-credentials-heading">
				Changes are owner-only
			</h3>
			<p>{props.notice}</p>
			<p>
				<a href={props.collaboratorsHref}>Open Collaborators</a> to allow a
				specific person or team.
			</p>
		</aside>
	)
}

const calloutProps = css(getAccentCalloutCss(), {
	'--margin': 0,
	'--display': 'grid',
	'--gap': spacing.sm,
	'--max-width': '62ch',
	'--{&_h3}_margin': 0,
	'--{&_h3}_font-size': typography.fontSize.base,
	'--{&_h3}_font-weight': typography.fontWeight.semibold,
	'--{&_h3}_color': colors.text,
	'--{&_p}_margin': 0,
	'--{&_p}_color': colors.text,
})
