/** @jsxImportSource @emotion/react */
import { css } from '@emotion/react'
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

const listCss = css({
	margin: 0,
	padding: 0,
	listStyle: 'none',
	display: 'grid',
	gap: spacing.xs,
})

const rowCss = css({
	display: 'flex',
	alignItems: 'flex-start',
	gap: spacing.sm,
	color: colors.text,
	fontSize: typography.fontSize.sm,
})

const hintCss = css({
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
})

const warningCss = css({
	margin: 0,
	padding: spacing.sm,
	borderRadius: radius.md,
	border: `1px solid ${colors.warning}`,
	background: `color-mix(in srgb, ${colors.warning} 10%, transparent)`,
	color: colors.warningText,
	fontSize: typography.fontSize.sm,
})

const hiddenCss = css({ visibility: 'hidden' })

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
		<div css={fieldCss}>
			{props.hideLegend ? null : (
				<span css={fieldLabelCss}>Fill placement</span>
			)}
			<p css={hintCss}>
				Choose where Kody may place this credential on an outbound request. New
				credentials default to headers only.
			</p>
			<ul css={listCss}>
				{fillPlacementPartIds.map((part) => (
					<li key={part}>
						<label css={rowCss}>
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
			{/* Both blocks keep their space while hidden, so a checkbox never moves the page. */}
			<p
				css={[
					warningCss,
					draft.query || draft.path || draft.body ? null : hiddenCss,
				]}
				role="note"
			>
				The host may store a value sent in the query, URL path, or body (for
				example in access logs or a saved record). Allow these only when the
				host needs the credential there. Saving here is your opt-in.
			</p>
			<label css={[fieldCss, draft.headers ? null : hiddenCss]}>
				<span css={fieldLabelCss}>Named headers (optional)</span>
				<Input
					type="text"
					value={draft.namedHeaders}
					disabled={disabled || !draft.headers}
					placeholder="Authorization, X-Api-Key"
					onInput={(event) => {
						onChange({
							...draft,
							namedHeaders: event.currentTarget.value,
						})
					}}
				/>
				<p css={hintCss}>
					Leave empty to allow any header name. Comma-separated list limits fill
					to those names.
				</p>
			</label>
		</div>
	)
}
