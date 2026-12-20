import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_a}_text-underline-offset': '0.25em',
	'--max-width': '1200px',
	'--margin-inline': 'auto',
	'--padding':
		'calc(var(--space_2xl) + var(--space_lg)) var(--space_xl) calc(var(--space_2xl) + var(--space_xl))',
	'--color': 'var(--color_text)',
	'--{&_:is(a,button):focus-visible}_outline':
		'3px solid var(--color_primary-text)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '5px',
	'--max-760_padding': 'var(--space_2xl) var(--space_lg)',
})()

export const [opening] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.15fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--align-items': 'end',
	'--padding-bottom': 'calc(var(--space_2xl) + var(--space_sm))',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
	'--max-760_padding-bottom': 'var(--space_xl)',
})()

export const [title] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '4.7rem',
	'--line-height': 1.02,
	'--max-width': '12ch',
	'--max-760_font-size': '3.1rem',
})()

export const [lead] = css.compose({
	'--line-height': 1.3,
	'--color': 'var(--color_text)',
	'--font-size': '1.55rem',
	'--max-width': '32rem',
	'--margin-top': 0,
	'--max-760_font-size': '1.3rem',
})()

export const [decision] = css.compose({
	'--scroll-margin-top': '6rem',
	'--display': 'grid',
	'--grid-template-columns': '0.85fr 1.3fr',
	'--border-block': '1px solid var(--color_border)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 0,
})()

export const [decisionHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '1.65rem',
	'--line-height': 1.12,
	'--margin-bottom': 'var(--space_xl)',
	'--max-760_margin-bottom': 'var(--space_md)',
})()

export const [decisionButton] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--width': '100%',
	'--text-align': 'left',
	'--background': 'transparent',
	'--color': 'var(--color_text-muted)',
	'--border': '0px',
	'--border-bottom': '1px solid var(--color_border)',
	'--padding': 'var(--space_md)',
	'--pressed_background': 'var(--color_primary-soft)',
	'--pressed_color': 'var(--color_primary-text)',
	'--pressed_font-weight': 'var(--weight_semibold)',
})()

export const [recommendation] = css.compose({
	'--padding': 'var(--space_2xl)',
	'--background': 'var(--color_surface)',
	'--border-left': '1px solid var(--color_border)',
	'--max-760_padding': 'var(--space_lg)',
	'--max-760_border-left': '0px',
	'--max-760_border-top': '1px solid var(--color_border)',
})()

export const [artifactSteps] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': '1px',
	'--background': 'var(--color_border)',
	'--border': '1px solid var(--color_border)',
	'--list-style': 'none',
	'--padding': 0,
	'--margin': 0,
})()

export const [artifactStep] = css.compose({
	'--padding': 'var(--space_md)',
	'--background': 'var(--color_background)',
})()

export const [subheading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '1.4rem',
	'--line-height': 1.2,
})()

export const [stepCopy] = css.compose({
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
	'--margin-bottom': 0,
})()

export const [check] = css.compose({
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
	'--margin-bottom': 0,
	'--font-size': '0.9rem',
	'--border-top': '1px solid var(--color_border)',
	'--padding-top': 'var(--space_md)',
})()

export const [shortlistHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '2.35rem',
	'--line-height': 1.12,
	'--max-760_font-size': '2rem',
})()

export const [columnHeading] = css.compose({
	'--text-align': 'left',
	'--vertical-align': 'top',
	'--padding': 'var(--space_lg) var(--space_lg) var(--space_lg) 0',
	'--border-bottom': '1px solid var(--color_border)',
	'--font-size': '0.85rem',
	'--color': 'var(--color_text-muted)',
	'--font-weight': 'var(--weight_medium)',
})()

export const [rowHeading] = css.compose({
	'--text-align': 'left',
	'--vertical-align': 'top',
	'--padding': 'var(--space_lg) var(--space_lg) var(--space_lg) 0',
	'--border-bottom': '1px solid var(--color_border)',
	'--min-width': '10rem',
	'--font-size': '1.1rem',
})()

export const [comparisonCell] = css.compose({
	'--text-align': 'left',
	'--vertical-align': 'top',
	'--padding': 'var(--space_lg) var(--space_lg) var(--space_lg) 0',
	'--border-bottom': '1px solid var(--color_border)',
	'--min-width': '13rem',
	'--color': 'var(--color_text-muted)',
})()

export const [notice] = css.compose({
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
	'--border-left': '3px solid var(--color_warning-text)',
	'--padding-left': 'var(--space_md)',
	'--font-size': '0.9rem',
	'--margin-top': 'var(--space_lg)',
	'--max-width': '55rem',
})()

export const [link] = css.compose({ '--color': 'var(--color_primary-text)' })()

export const [trial] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-block': 'var(--space_2xl)',
	'--border-block': '1px solid var(--color_border)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
})()

export const [trialHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '2.35rem',
	'--line-height': 1.12,
	'--max-width': '15ch',
	'--max-760_font-size': '2rem',
	'--max-760_max-width': 'none',
})()

export const [paragraph] = css.compose({
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
})()

export const [outputRow] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '6rem 1fr',
	'--gap': 'var(--space_md)',
	'--padding-block': 'var(--space_sm)',
})()

export const [outputLabel] = css.compose({
	'--color': 'var(--color_text-muted)',
})()

export const [outputValue] = css.compose({ '--margin': 0 })()

export const [evaluationStep] = css.compose({
	'--padding': '0 0 var(--space_lg) var(--space_md)',
	'--{&::marker}_font-family': 'var(--font_mono)',
	'--{&::marker}_color': 'var(--color_primary-text)',
})()

export const [verdict] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-block': 'calc(var(--space_2xl) + var(--space_md))',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
	'--max-760_padding-block': 'var(--space_2xl)',
})()

export const [verdictHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '1.9rem',
	'--line-height': 1.12,
})()

export const [start] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.15fr',
	'--gap': 'var(--space_2xl)',
	'--padding': 'var(--space_2xl)',
	'--background': 'var(--color_primary-softest)',
	'--border-block': '1px solid var(--color_border)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
	'--max-760_padding': 'var(--space_lg)',
})()

export const [startHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '2rem',
	'--line-height': 1.12,
})()

export const [primary] = css.compose({
	'--color': 'var(--color_on-primary)',
	'--display': 'inline-flex',
	'--gap': 'var(--space_md)',
	'--background': 'var(--color_primary)',
	'--padding': 'var(--space_md)',
	'--border-radius': '0.4rem',
	'--text-decoration': 'none',
	'--font-weight': 'var(--weight_semibold)',
})()

export const [pricing] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--display': 'block',
	'--width': 'fit-content',
	'--margin-top': 'var(--space_md)',
	'--font-size': '0.9rem',
})()

export const [readingHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '1.4rem',
	'--line-height': 1.12,
	'--margin-bottom': 'var(--space_md)',
})()

export const [sources] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--column-gap': 'var(--space_lg)',
	'--row-gap': 'var(--space_md)',
	'--font-size': '0.9rem',
})()

export const [relatedLinks] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--column-gap': 'var(--space_lg)',
	'--row-gap': 'var(--space_md)',
	'--font-size': '0.9rem',
	'--margin-top': 'var(--space_xl)',
	'--border-top': '1px solid var(--color_border)',
	'--padding-top': 'var(--space_lg)',
})()
