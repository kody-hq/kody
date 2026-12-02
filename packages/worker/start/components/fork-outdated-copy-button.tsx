/** @jsxImportSource @emotion/react */
import { Tooltip } from './tooltip.tsx'
import { mergeCss } from './merge-css.ts'
import { SiteLink } from './site-link.tsx'
/** @jsxRuntime automatic */
import type { CSSObject } from '@emotion/react'
import { useCallback, useState, useRef } from 'react'
import { writeClipboardText } from '#client/clipboard.ts'
import { getBadgeCss } from './badge.tsx'
import { hoverMq } from '#universal/styles/style-primitives.ts'
import { colors } from '#universal/styles/tokens.ts'
export const FORK_OUTDATED_COPY_TOOLTIP = 'Click to copy an update prompt'
export const FORKED_COPY_TOOLTIP =
	'Click to copy a prompt to finish adapting this fork'

export const FORK_AHEAD_TOOLTIP =
	'Review the listing snapshot this fork is ahead of'

type CopyPromptPillInput = {
	label: string
	prompt: string
	testId: string
	tooltip: string
	tone: 'badge' | 'outdated'
	href?: string | null
}

type ForkOutdatedCopyButtonProps = {
	prompt: string
	testId: string
	href?: string | null
}

type ForkAheadLinkProps = {
	href: string
	testId: string
}

/**
 * Copy pill. Ships in the server HTML with `data-copy-text` and the shared
 * Tooltip (works before hydration). Click copies through the hydrated
 * handler and swaps the tooltip to Copied.
 */
export function renderCopyPromptPill(input: CopyPromptPillInput) {
	return <CopyPromptPill {...input} />
}
function CopyPromptPill(input: CopyPromptPillInput) {
	const [feedback, setFeedback] = useState<string | null>(null)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const mounted = useRef(true)
	const trackMounted = useCallback((node: HTMLElement | null) => {
		if (!node) return
		mounted.current = true
		return () => {
			mounted.current = false
			if (timer.current) clearTimeout(timer.current)
		}
	}, [])
	async function copy(event: React.MouseEvent) {
		event.preventDefault()
		let next = 'Copied'
		try {
			await writeClipboardText(input.prompt)
		} catch {
			next = 'Copy failed'
		}
		if (!mounted.current) return
		setFeedback(next)
		if (timer.current) clearTimeout(timer.current)
		timer.current = setTimeout(() => setFeedback(null), 2000)
	}

	const tooltipId = `${input.testId}-tooltip`
	const copyAttrs = {
		'data-testid': input.testId,
		'data-copy-prompt': '',
		'data-copy-text': input.prompt,
		'data-copy-tooltip': input.tooltip,
		'aria-describedby': tooltipId,
		...(input.tone === 'outdated' ? { 'data-fork-outdated-copy': '' } : {}),
	}
	const copyMix =
		input.tone === 'outdated'
			? forkOutdatedCopyButtonCss
			: badgeCopyPromptButtonCss
	const children = (
		<>
			{input.label}
			<Tooltip id={tooltipId}>{feedback ?? input.tooltip}</Tooltip>
			<span
				role="status"
				style={{
					position: 'absolute',
					width: 1,
					height: 1,
					overflow: 'hidden',
				}}
			>
				{feedback ?? ''}
			</span>
		</>
	)
	if (input.href) {
		return (
			<SiteLink
				ref={trackMounted}
				href={input.href}
				{...copyAttrs}
				css={copyMix}
				onClick={copy}
			>
				{children}
			</SiteLink>
		)
	}
	return (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- status pill that stands in for a badge, same look as its SiteLink twin above
		<button
			ref={trackMounted}
			type="button"
			{...copyAttrs}
			css={copyMix}
			onClick={copy}
		>
			{children}
		</button>
	)
}

/**
 * Yellow pill that stands in for Installed/Forked when a community listing
 * has been republished ahead of this fork.
 */
export function ForkOutdatedCopyButton(props: ForkOutdatedCopyButtonProps) {
	return renderCopyPromptPill({
		label: 'Fork outdated',
		prompt: props.prompt,
		testId: props.testId,
		tooltip: FORK_OUTDATED_COPY_TOOLTIP,
		tone: 'outdated',
		href: props.href,
	})
}

/**
 * Calm informational pill when the listing pin is an ancestor of the fork
 * tip. Links to the listing files at that pin; no absorb-prompt action.
 */
export function ForkAheadLink(props: ForkAheadLinkProps) {
	return (
		<SiteLink
			href={props.href}
			data-testid={props.testId}
			title={FORK_AHEAD_TOOLTIP}
			css={forkAheadLinkCss}
		>
			Fork ahead
		</SiteLink>
	)
}

export function renderForkAheadPill(input: { href: string; testId: string }) {
	return (
		<SiteLink
			href={input.href}
			data-testid={input.testId}
			title={FORK_AHEAD_TOOLTIP}
			css={forkAheadLinkCss}
		>
			Fork ahead
		</SiteLink>
	)
}

const copyPromptButtonBaseCss = {
	position: 'relative' as const,
	zIndex: 1,
	appearance: 'none' as const,
	cursor: 'pointer',
	textDecoration: 'none',
} satisfies CSSObject

/*
 * Shared Badge box (`getBadgeCss`) plus the shared Tooltip. A top-layer
 * popover would steal pointer events from neighboring pills; Tooltip never
 * takes pointer events. `z-index` lifts the control above a listing card's
 * stretched name-link overlay so the click hits the button instead of the
 * card.
 */
const forkOutdatedCopyButtonCss = mergeCss(
	getBadgeCss('warning'),
	copyPromptButtonBaseCss,
	{
		[hoverMq]: {
			'&:hover': {
				backgroundColor:
					'color-mix(in srgb, var(--color-warning) 28%, transparent)',
			},
		},
		'&:focus-visible': {
			outline: `2px solid ${colors.warning}`,
			outlineOffset: '2px',
		},
	},
)

const badgeCopyPromptButtonCss = mergeCss(
	getBadgeCss('accent'),
	copyPromptButtonBaseCss,
	{
		[hoverMq]: {
			'&:hover': {
				backgroundColor: `oklch(from ${colors.primary} l c h / 0.2)`,
			},
		},
		'&:focus-visible': {
			outline: `2px solid ${colors.primary}`,
			outlineOffset: '2px',
		},
	},
)

const forkAheadLinkCss = mergeCss(getBadgeCss('neutral'), {
	position: 'relative' as const,
	zIndex: 1,
	textDecoration: 'none',
	[hoverMq]: {
		'&:hover': {
			color: colors.text,
			borderColor: colors.textMuted,
		},
	},
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: '2px',
	},
})
