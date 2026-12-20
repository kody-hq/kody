import { css, type TokenamiProperties } from '@tokenami/css'
import type { ComponentProps, ReactNode } from 'react'
import type { spacing } from '#universal/styles/tokens.ts'

export type SpaceToken = keyof typeof spacing

type Align = 'start' | 'center' | 'end' | 'baseline' | 'stretch'
type Justify = 'start' | 'center' | 'end' | 'between'

const gapCss = {
	xs: { '--gap': 'var(--space_xs)' },
	sm: { '--gap': 'var(--space_sm)' },
	md: { '--gap': 'var(--space_md)' },
	lg: { '--gap': 'var(--space_lg)' },
	xl: { '--gap': 'var(--space_xl)' },
	'2xl': { '--gap': 'var(--space_2xl)' },
} satisfies Record<SpaceToken, TokenamiProperties>

const listReset = {
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
} satisfies TokenamiProperties

const stackAlignCss = {
	start: { '--justify-items': 'flex-start' },
	center: { '--justify-items': 'center' },
	end: { '--justify-items': 'flex-end' },
	baseline: { '--justify-items': 'baseline' },
	stretch: { '--justify-items': 'stretch' },
} satisfies Record<Align, TokenamiProperties>

const stack = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--align-content': 'start',
	'--gap': 'var(--space_md)',
	variants: {
		gap: gapCss,
		align: stackAlignCss,
		list: { true: listReset },
	},
})

type StackTag = 'div' | 'section' | 'ul' | 'ol' | 'header' | 'footer' | 'form'

type StackProps = ComponentProps<'div'> & {
	as?: StackTag
	gap?: SpaceToken
	align?: Align
}

export function stackCss(
	gap: SpaceToken = 'md',
	align?: Align,
): TokenamiProperties {
	return stack({ gap, align })[1]
}

/**
 * Vertical rhythm between siblings. Spacing belongs to the parent: children
 * keep `margin: 0` and the Stack's `gap` separates them.
 */
export function Stack({ as = 'div', gap, align, ...props }: StackProps) {
	const Tag = as as 'div'
	const [className, style] = stack(
		{ gap, align, list: as === 'ul' || as === 'ol' },
		props,
	)
	return <Tag {...props} className={className} style={style} />
}

const inlineAlignCss = {
	start: { '--align-items': 'flex-start' },
	center: { '--align-items': 'center' },
	end: { '--align-items': 'flex-end' },
	baseline: { '--align-items': 'baseline' },
	stretch: { '--align-items': 'stretch' },
} satisfies Record<Align, TokenamiProperties>

const justifyCss = {
	start: { '--justify-content': 'flex-start' },
	center: { '--justify-content': 'center' },
	end: { '--justify-content': 'flex-end' },
	between: { '--justify-content': 'space-between' },
} satisfies Record<Justify, TokenamiProperties>

const inline = css.compose({
	'--display': 'flex',
	'--min-width': '0px',
	'--gap': 'var(--space_sm)',
	'--align-items': 'center',
	'--justify-content': 'flex-start',
	'--flex-wrap': 'wrap',
	variants: {
		gap: gapCss,
		align: inlineAlignCss,
		justify: justifyCss,
		wrap: { false: { '--flex-wrap': 'nowrap' } },
		list: { true: listReset },
	},
})

type InlineProps = ComponentProps<'div'> & {
	as?: 'div' | 'span' | 'ul' | 'header' | 'footer'
	gap?: SpaceToken
	align?: Align
	justify?: Justify
	/** Defaults to wrapping so narrow widths never push items off screen. */
	wrap?: boolean
}

export function inlineCss(
	gap: SpaceToken = 'sm',
	align: Align = 'center',
	justify: Justify = 'start',
	wrap = true,
): TokenamiProperties {
	return inline({ gap, align, justify, wrap })[1]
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
	const [className, style] = inline(
		{ gap, align, justify, wrap, list: as === 'ul' },
		props,
	)
	return <Tag {...props} className={className} style={style} />
}

type SectionProps = Omit<ComponentProps<'section'>, 'title'> & {
	title: ReactNode
	description?: ReactNode
	/** Controls on the heading row, aligned to the end. */
	actions?: ReactNode
	/** `h3` inside a panel (default), `h4` inside a nested section. */
	headingLevel?: 3 | 4
	headingId?: string
	gap?: SpaceToken
}

const [subsectionTitleClass] = css.compose({
	'--margin': 0,
	'--min-width': '0px',
	'--overflow-wrap': 'anywhere',
	'--font-size': 'var(--size_base)',
	'--font-weight': 'var(--weight_semibold)',
	'--line-height': 1.3,
	'--color': 'var(--color_text)',
})()

const [subsectionDescriptionClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--max-width': '60ch',
})()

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
	const [className, style] = stack({ gap }, props)
	const Heading = headingLevel === 3 ? 'h3' : 'h4'
	const heading = (
		<Heading id={headingId} className={subsectionTitleClass}>
			{title}
		</Heading>
	)
	return (
		<section
			aria-labelledby={headingId}
			{...props}
			className={className}
			style={style}
		>
			<Stack gap="xs">
				{actions ? (
					<Inline justify="between">
						{heading}
						<Inline>{actions}</Inline>
					</Inline>
				) : (
					heading
				)}
				{description ? (
					<p className={subsectionDescriptionClass}>{description}</p>
				) : null}
			</Stack>
			{children}
		</section>
	)
}

type ToolbarProps = ComponentProps<'div'> & {
	/** Search or filter control; grows to fill the row. */
	search?: ReactNode
	/** Sort toggles and other controls next to the search. */
	controls?: ReactNode
	/** Result count line ("Showing 2 of 2"). */
	count?: ReactNode
}

/** Search, sort and count above a list or table. */
export function Toolbar({ search, controls, count, ...props }: ToolbarProps) {
	return (
		<Stack role="group" gap="sm" {...props}>
			<Inline align="end">
				{search ? (
					<div {...css({ '--flex': '1 1 16rem', '--min-width': '0px' })}>
						{search}
					</div>
				) : null}
				{controls ? <Inline>{controls}</Inline> : null}
			</Inline>
			{count ? (
				<p
					{...css({
						'--margin': 0,
						'--color': 'var(--color_text-muted)',
						'--font-size': 'var(--size_sm)',
					})}
				>
					{count}
				</p>
			) : null}
		</Stack>
	)
}
