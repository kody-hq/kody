import { css } from '@tokenami/css'
import { capabilityAllowanceExample } from '#worker/package-runtime/package-app-capability-allowances.ts'
import { getAccentCalloutCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

export function PackageCapabilityAllowanceCallout(props: {
	capabilities: ReadonlyArray<string>
}) {
	if (props.capabilities.length === 0) return null
	return (
		<aside
			data-testid="package-capability-allowance"
			{...calloutProps}
			aria-labelledby="package-capability-allowance-heading"
		>
			<h3 id="package-capability-allowance-heading">
				Declare these capabilities before your next publish
			</h3>
			<p>
				Your published version calls these Kody capabilities without listing
				them in <code>kody.app.capabilities</code>. Kody lets this published
				version keep calling them, so nothing changes for your visitors today.
				The allowance does not carry over: once you publish a new version
				without them, these calls fail.
			</p>
			<ul {...css(listCss)}>
				{props.capabilities.map((name) => (
					<li key={name}>
						<code>{name}</code>
					</li>
				))}
			</ul>
			<p>Add them to package.json, for example</p>
			<code {...css(exampleCss)}>
				{capabilityAllowanceExample(props.capabilities)}
			</code>
			<p {...css(footerCss)}>
				Publish and <code>kody dev check</code> list the same names.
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

const listCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--margin': 0,
	'--padding-left': spacing.lg,
}

const exampleCss = {
	'--overflow-wrap': 'anywhere',
	'--color': colors.text,
} as const

const footerCss = { '--color': colors.textMuted }
