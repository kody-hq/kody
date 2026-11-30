/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import type { ComponentProps, ReactNode } from 'react'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

export type SpaceToken = keyof typeof spacing

type Align = 'start' | 'center' | 'end' | 'baseline' | 'stretch'
type Justify = 'start' | 'center' | 'end' | 'between'

const justifyValues: Record<Justify, CSSObject['justifyContent']> = {
	start: 'flex-start',
	center: 'center',
	end: 'flex-end',
	between: 'space-between',
}

const alignValues: Record<Align, CSSObject['alignItems']> = {
	start: 'flex-start',
	center: 'center',
	end: 'flex-end',
	baseline: 'baseline',
	stretch: 'stretch',
}

type StackTag = 'div' | 'section' | 'ul' | 'ol' | 'header' | 'footer' | 'form'

type StackProps = Omit<ComponentProps<'div'>, 'ref'> & {
	as?: StackTag
	gap?: SpaceToken
	align?: Align
	ref?: ComponentProps<'div'>['ref']
}

export function stackCss(gap: SpaceToken = 'md', align?: Align): CSSObject {
	return {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr)',
		alignContent: 'start',
		gap: spacing[gap],
		...(align ? { justifyItems: alignValues[align] } : {}),
	}
}

/**
 * Vertical rhythm between siblings. Spacing belongs to the parent: children
 * keep `margin: 0` and the Stack's `gap` separates them.
 */
export function Stack({ as = 'div', gap, align, ...props }: StackProps) {
	const Tag = as as 'div'
	return (
		<Tag
			css={[
				stackCss(gap, align),
				as === 'ul' || as === 'ol' ? listReset : null,
			]}
			{...props}
		/>
	)
}

type InlineProps = Omit<ComponentProps<'div'>, 'ref'> & {
	as?: 'div' | 'span' | 'ul' | 'header' | 'footer'
	gap?: SpaceToken
	align?: Align
	justify?: Justify
	/** Defaults to wrapping so narrow widths never push items off screen. */
	wrap?: boolean
	ref?: ComponentProps<'div'>['ref']
}

export function inlineCss(
	gap: SpaceToken = 'sm',
	align: Align = 'center',
	justify: Justify = 'start',
	wrap = true,
): CSSObject {
	return {
		display: 'flex',
		flexWrap: wrap ? 'wrap' : 'nowrap',
		alignItems: alignValues[align],
		justifyContent: justifyValues[justify],
		gap: spacing[gap],
		minWidth: 0,
	}
}

/** Horizontal row for button groups, toolbars and meta rows. */
export function Inline({
	as = 'div',
	gap,
	align,
	justify,
	wrap,
	...props
}: InlineProps) {
	const Tag = as as 'div'
	return (
		<Tag
			css={[
				inlineCss(gap, align, justify, wrap),
				as === 'ul' ? listReset : null,
			]}
			{...props}
		/>
	)
}

const listReset: CSSObject = { margin: 0, padding: 0, listStyle: 'none' }

type SectionProps = Omit<ComponentProps<'section'>, 'title' | 'ref'> & {
	title: ReactNode
	description?: ReactNode
	/** Controls on the heading row, aligned to the end. */
	actions?: ReactNode
	/** `h3` inside a panel (default), `h4` inside a nested section. */
	headingLevel?: 3 | 4
	headingId?: string
	gap?: SpaceToken
	ref?: ComponentProps<'section'>['ref']
}

export const subsectionTitleCss: CSSObject = {
	margin: 0,
	minWidth: 0,
	overflowWrap: 'anywhere',
	fontSize: typography.fontSize.base,
	fontWeight: typography.fontWeight.semibold,
	lineHeight: 1.3,
	color: colors.text,
}

export const subsectionDescriptionCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	maxWidth: '60ch',
}

/**
 * A titled block inside a panel: heading, optional description and actions,
 * then children in a Stack.
 */
export function Section({
	title,
	description,
	actions,
	headingLevel = 3,
	headingId,
	gap = 'sm',
	children,
	...props
}: SectionProps) {
	const Heading = headingLevel === 3 ? 'h3' : 'h4'
	const heading = (
		<Heading id={headingId} css={subsectionTitleCss}>
			{title}
		</Heading>
	)
	return (
		<section aria-labelledby={headingId} css={stackCss(gap)} {...props}>
			<div css={stackCss('xs')}>
				{actions ? (
					<Inline justify="between" gap="sm">
						{heading}
						<Inline gap="sm">{actions}</Inline>
					</Inline>
				) : (
					heading
				)}
				{description ? (
					<p css={subsectionDescriptionCss}>{description}</p>
				) : null}
			</div>
			{children}
		</section>
	)
}

type ToolbarProps = Omit<ComponentProps<'div'>, 'ref'> & {
	/** Search or filter control; grows to fill the row. */
	search?: ReactNode
	/** Sort toggles and other controls next to the search. */
	controls?: ReactNode
	/** Result count line ("Showing 2 of 2"). */
	count?: ReactNode
	ref?: ComponentProps<'div'>['ref']
}

/** Search, sort and count above a list or table. */
export function Toolbar({ search, controls, count, ...props }: ToolbarProps) {
	return (
		<div role="group" css={stackCss('sm')} {...props}>
			<Inline gap="sm" align="end">
				{search ? (
					<div css={{ flex: '1 1 16rem', minWidth: 0 }}>{search}</div>
				) : null}
				{controls ? <Inline gap="sm">{controls}</Inline> : null}
			</Inline>
			{count ? (
				<p
					css={{
						margin: 0,
						color: colors.textMuted,
						fontSize: typography.fontSize.sm,
					}}
				>
					{count}
				</p>
			) : null}
		</div>
	)
}
