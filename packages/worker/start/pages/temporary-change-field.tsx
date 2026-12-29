/** @jsxImportSource @emotion/react */
import { css } from '@emotion/react'
import type { ReactNode } from 'react'
import {
	type TemporaryChangeChoice,
	type TemporaryChangeDraft,
	type TemporaryGrantView,
	temporaryChangeChoices,
} from '#universal/temporary-change.ts'
import {
	fieldCss,
	fieldDescriptionCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Input, Select } from '../components/input.tsx'
import { formatTimestamp } from '../components/local-timestamp.tsx'

const controlsCss = css({
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 14rem) minmax(0, 15rem)',
	gap: spacing.sm,
	alignItems: 'center',
})

// The time input keeps its place when it is not in use, so picking
// "Until a time I pick" never moves the content around it.
const hiddenCss = css({ visibility: 'hidden' })

const messageCss = css({
	margin: 0,
	// Two lines, so a message that appears never moves the content below.
	minHeight: '2.8em',
	lineHeight: 1.4,
	fontSize: typography.fontSize.sm,
})

/**
 * A form message with its space always held. Pass the error, a status, or
 * nothing.
 */
export function ReservedMessage(props: {
	error?: string | null
	status?: ReactNode
}) {
	return (
		<p
			role={props.error ? 'alert' : 'status'}
			css={[
				messageCss,
				{ color: props.error ? colors.error : colors.textMuted },
			]}
		>
			{props.error ?? props.status ?? null}
		</p>
	)
}

/**
 * How long what a change adds should stay. The default keeps it until someone
 * removes it. The field always renders at one size.
 */
export function TemporaryChangeField(props: {
	draft: TemporaryChangeDraft
	onChange: (next: TemporaryChangeDraft) => void
	disabled?: boolean
	/** What expires, for the hint: "hosts", "packages", "request parts". */
	subject: string
}) {
	const custom = props.draft.choice === 'custom'
	return (
		<div css={fieldCss}>
			<span css={fieldLabelCss}>Keep what this adds</span>
			<div css={controlsCss}>
				<Select
					aria-label="Keep what this adds"
					data-testid="temporary-change-choice"
					value={props.draft.choice}
					disabled={props.disabled}
					onChange={(event) => {
						props.onChange({
							...props.draft,
							choice: event.currentTarget.value as TemporaryChangeChoice,
						})
					}}
				>
					{temporaryChangeChoices.map((choice) => (
						<option key={choice.value} value={choice.value}>
							{choice.label}
						</option>
					))}
				</Select>
				<Input
					type="datetime-local"
					aria-label="Expiration time"
					data-testid="temporary-change-time"
					css={custom ? undefined : hiddenCss}
					aria-hidden={custom ? undefined : true}
					tabIndex={custom ? undefined : -1}
					disabled={props.disabled || !custom}
					value={props.draft.customTime}
					onInput={(event) => {
						props.onChange({
							...props.draft,
							customTime: event.currentTarget.value,
						})
					}}
				/>
			</div>
			<p css={css(fieldDescriptionCss)}>
				Only the {props.subject} this change adds expire. Everything already
				allowed stays.
			</p>
		</div>
	)
}

const grantLabels: Record<string, string> = {
	headers: 'Headers',
	query: 'Query',
	path: 'URL path',
	body: 'Body',
}

const noteCss = css({
	margin: 0,
	padding: 0,
	listStyle: 'none',
	display: 'grid',
	gap: spacing.xs,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
})

/** The items of one kind that expire, each with its time. */
export function TemporaryGrantsNote(props: {
	grants: ReadonlyArray<TemporaryGrantView> | undefined
	dimension: TemporaryGrantView['dimension']
	/** Names for package ids. */
	labels?: ReadonlyMap<string, string>
}) {
	const grants = (props.grants ?? []).filter(
		(grant) => grant.dimension === props.dimension,
	)
	if (grants.length === 0) return null
	return (
		<ul css={noteCss} data-testid={`temporary-grants-${props.dimension}`}>
			{grants.map((grant) => (
				<li key={grant.value}>
					{props.dimension === 'placement'
						? (grantLabels[grant.value] ?? grant.value)
						: (props.labels?.get(grant.value) ?? grant.value)}{' '}
					expires {formatTimestamp(grant.expiresAt)}
				</li>
			))}
		</ul>
	)
}
