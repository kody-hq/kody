import { css, type TokenamiProperties } from '@tokenami/css'
import type { ReactNode } from 'react'

import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Checkbox } from './choice-controls.tsx'

/**
 * First-party figures that docs place with `> [!DIAGRAM] <id>`. The
 * blockquote's remaining text is the caption, which is also what agents read
 * in the raw markdown, so a figure only illustrates what the caption says.
 * An unknown id renders as an ordinary blockquote.
 */
const docDiagrams: ReadonlyMap<string, () => ReactNode> = new Map([
	['placeholder-fill', renderPlaceholderFillDiagram],
])

export function renderDocDiagram(input: {
	id: string
	key: number
	caption: ReactNode
}): ReactNode | null {
	const draw = docDiagrams.get(input.id)
	if (!draw) return null
	return (
		<figure key={input.key} data-doc-diagram={input.id} className={figureClass}>
			<label className={pauseClass}>
				<Checkbox {...css(pauseInputCss)} />
				Pause animation
			</label>
			{draw()}
			<figcaption className={captionClass}>{input.caption}</figcaption>
		</figure>
	)
}

/**
 * Ten seconds, so a keyframe at N% happens N/10 s into the cycle: the
 * request leaves at 0.8 s, the gateway checks run 2–3.2 s, the filled request
 * reaches the service at 5 s, and the redacted reply lands at 7.4 s. Each
 * piece starts dim and lights up at its step. After the last cycle the
 * figure rests on its finished state, which is also what reduced motion
 * shows.
 */
const cycleSeconds = 10
const cycles = 3

function animated(name: string) {
	return {
		'--motion_animation': `${name} ${cycleSeconds}s linear ${cycles} both`,
	}
}

/** Stacked cards run the wire top to bottom, so the dot travels on y. */
function renderWire(input: { name: string; stacked: string; label: string }) {
	return (
		<div {...css(wireCss)}>
			<span className={wireLineClass} />
			<span
				{...css(wireDotCss, animated(input.name), {
					'--stacked-motion_animation-name': input.stacked,
				})}
			/>
			<span className={wireLabelClass}>{input.label}</span>
		</div>
	)
}

function renderPlaceholderFillDiagram() {
	return (
		<div className={stageClass} aria-hidden="true">
			<section {...css(cardCss)}>
				<p className={cardTitleClass}>Your code</p>
				<div className={codeClass}>
					{`const github = await `}
					<mark className={placeholderClass}>{`credential('github')`}</mark>
					{`\nawait github.fetch(reposUrl)`}
				</div>
				<p {...css(replyCss, animated('var(--anim_reveal-reply)'))}>
					An echoed value comes back as <code>[REDACTED SECRET]</code>
				</p>
			</section>

			{renderWire({
				name: 'var(--anim_travel-to-gateway)',
				stacked: 'var(--anim_travel-to-gateway-y)',
				label: 'request',
			})}

			<section {...css(cardCss, gatewayCardCss)}>
				<p className={cardTitleClass}>Kody gateway</p>
				<ul className={checkListClass}>
					<li {...css(animated('var(--anim_reveal-https)'))}>HTTPS request</li>
					<li {...css(animated('var(--anim_reveal-host)'))}>
						api.github.com is an allowed host for <code>github</code>
					</li>
					<li {...css(animated('var(--anim_reveal-fill)'))}>Value filled in</li>
					<li {...css(animated('var(--anim_reveal-echo)'))}>
						Echoed value redacted
					</li>
				</ul>
			</section>

			{renderWire({
				name: 'var(--anim_travel-to-service)',
				stacked: 'var(--anim_travel-to-service-y)',
				label: 'filled',
			})}

			<section {...css(cardCss, animated('var(--anim_reveal-service)'))}>
				<p className={cardTitleClass}>api.github.com</p>
				<div className={codeClass}>
					{'Authorization:\n  Bearer '}
					<span className={maskClass}>{'••••••••••'}</span>
				</div>
				<p className={noteClass}>Only the service sees the value.</p>
			</section>
		</div>
	)
}

const [figureClass] = css.compose({
	'--margin': '0 0 var(--space_lg)',
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--{&:hover_*,&:has(input:checked)_*}_animation-play-state': 'paused',
})()

const [pauseClass] = css.compose({
	'--display': 'none',
	'--justify-self': 'end',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--font-size': 'var(--size_xs)',
	'--color': 'var(--color_text-muted)',
	'--cursor': 'pointer',
	'--motion_display': 'inline-flex',
})()

const pauseInputCss: TokenamiProperties = {
	'--margin': 0,
	'--accent-color': colors.primary,
}

const [stageClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns':
		'minmax(0, 1.25fr) 3.5rem minmax(0, 1fr) 3.5rem minmax(0, 1fr)',
	'--align-items': 'stretch',
	'--padding': 'var(--space_md)',
	'--border': '1px solid var(--color_border)',
	'--border-radius': 'var(--radius_lg)',
	'--background': 'var(--color_surface)',
	'--tablet_grid-template-columns': 'minmax(0, 1fr)',
})()

const cardCss: TokenamiProperties = {
	'--margin': 0,
	'--padding': spacing.sm,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.md,
	'--background': colors.background,
	'--display': 'grid',
	'--align-content': 'start',
	'--gap': spacing.xs,
	'--min-width': '0',
}

const gatewayCardCss: TokenamiProperties = {
	'--border-color': colors.primary,
	'--background': colors.primarySoftest,
}

const [cardTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_xs)',
	'--font-weight': 'var(--weight_semibold)',
	'--letter-spacing': '0.04em',
	'--text-transform': 'uppercase',
	'--color': 'var(--color_text-muted)',
})()

const [codeClass] = css.compose({
	'--font-family': 'var(--font_mono)',
	'--font-size': '0.78rem',
	'--line-height': 1.5,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
})()

const [placeholderClass] = css.compose({
	'--padding': '0 var(--space_xs)',
	'--border-radius': 'var(--radius_sm)',
	'--background': 'var(--color_primary-soft-strong)',
	'--color': 'var(--color_text)',
})()

const [maskClass] = css.compose({
	'--padding': '0 var(--space_xs)',
	'--border-radius': 'var(--radius_sm)',
	'--background': 'var(--color_text)',
	'--color': 'var(--color_text)',
	'--letter-spacing': '-0.05em',
})()

const [checkListClass] = css.compose({
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--font-size': 'var(--size_sm)',
	'--{&>li::before}_content': '"✓ "',
	'--{&>li::before}_color': 'var(--color_primary)',
	'--{&>li::before}_font-weight': 'var(--weight_bold)',
})()

const replyCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': typography.fontSize.xs,
	'--color': colors.textMuted,
}

const [noteClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_xs)',
	'--color': 'var(--color_text-muted)',
})()

const wireCss: TokenamiProperties = {
	'--position': 'relative',
	'--min-height': '2.5rem',
}

const [wireLineClass] = css.compose({
	'--position': 'absolute',
	'--left': '0.25rem',
	'--right': '0.25rem',
	'--top': '50%',
	'--border-top': '2px dashed var(--color_border)',
	'--tablet_left': '50%',
	'--tablet_right': 'auto',
	'--tablet_top': '0.25rem',
	'--tablet_bottom': '0.25rem',
	'--tablet_border-top': 'none',
	'--tablet_border-left': '2px dashed var(--color_border)',
})()

const wireDotCss: TokenamiProperties = {
	'--position': 'absolute',
	'--left': '0%',
	'--top': '50%',
	'--width': '0.7rem',
	'--height': '0.7rem',
	'--margin-left': `calc(-1 * ${spacing.xs})`,
	'--margin-top': `calc(-1 * ${spacing.xs})`,
	'--border-radius': radius.full,
	'--background': colors.primary,
	'--opacity': 0,
}

const [wireLabelClass] = css.compose({
	'--position': 'absolute',
	'--left': '0',
	'--right': '0',
	'--top': 'calc(50% + 0.4rem)',
	'--text-align': 'center',
	'--font-size': '0.68rem',
	'--color': 'var(--color_text-muted)',
	'--tablet_top': '50%',
	'--tablet_left': 'calc(50% + 0.6rem)',
	'--tablet_right': 'auto',
	'--tablet_transform': 'translateY(-50%)',
})()

const [captionClass] = css.compose({
	'--max-width': '62ch',
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
	'--{&>p}_margin': 0,
})()
