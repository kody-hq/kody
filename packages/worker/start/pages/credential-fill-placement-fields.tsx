import { css } from '@tokenami/css'
import {
	type FillPlacementDraft,
	fillPlacementPartIds,
	type FillPlacementPartId,
} from '#universal/credential-fill-placement.ts'
import { fieldCss, fieldLabelCss } from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Input } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

const partsLabel: Record<FillPlacementPartId, string> = {
	headers: 'Headers',
	query: 'Query',
	path: 'URL path',
	body: 'Body',
}

const listCss = {
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--display': 'grid',
	'--gap': spacing.xs,
} as const

const [rowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': 'var(--space_sm)',
	'--color': 'var(--color_text)',
	'--font-size': 'var(--size_sm)',
})()

const [hintClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const warningCss = {
	'--margin': 0,
	'--padding': spacing.sm,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.warning}`,
	'--background': `color-mix(in srgb, ${colors.warning} 10%, transparent)`,
	'--color': colors.warningText,
	'--font-size': typography.fontSize.sm,
} as const

type CredentialFillPlacementFieldsProps = {
	draft: FillPlacementDraft
	onChange: (next: FillPlacementDraft) => void
	disabled?: boolean
	/** When true, hide the field legend (parent already labeled the section). */
	hideLegend?: boolean
}

function togglePart(
	draft: FillPlacementDraft,
	part: FillPlacementPartId,
	checked: boolean,
): FillPlacementDraft {
	return { ...draft, [part]: checked }
}

export function CredentialFillPlacementFields(
	props: CredentialFillPlacementFieldsProps,
) {
	const { draft, onChange, disabled } = props
	return (
		<div {...css(fieldCss)}>
			{props.hideLegend ? null : (
				<span {...css(fieldLabelCss)}>Fill placement</span>
			)}
			<p className={hintClass}>
				Choose where Kody may place this credential on an outbound request. New
				credentials default to headers only.
			</p>
			<ul {...css(listCss)}>
				{fillPlacementPartIds.map((part) => (
					<li key={part}>
						<label className={rowClass}>
							<Checkbox
								checked={draft[part]}
								disabled={disabled}
								onChange={(event) => {
									onChange(togglePart(draft, part, event.currentTarget.checked))
								}}
							/>
							<span>{partsLabel[part]}</span>
						</label>
					</li>
				))}
			</ul>
			{draft.query || draft.path || draft.body ? (
				<p {...css(warningCss)} role="note">
					The host may store a value sent in the query, URL path, or body (for
					example in access logs or a saved record). Allow these only when the
					host needs the credential there. Saving here is your opt-in.
				</p>
			) : null}
			{draft.headers ? (
				<label {...css(fieldCss)}>
					<span {...css(fieldLabelCss)}>Named headers (optional)</span>
					<Input
						type="text"
						value={draft.namedHeaders}
						disabled={disabled}
						placeholder="Authorization, X-Api-Key"
						onInput={(event) => {
							onChange({
								...draft,
								namedHeaders: event.currentTarget.value,
							})
						}}
					/>
					<p className={hintClass}>
						Leave empty to allow any header name. Comma-separated list limits
						fill to those names.
					</p>
				</label>
			) : null}
		</div>
	)
}
