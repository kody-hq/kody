import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_button[data-button]}_font': '1em/var(--leading_body) var(--font_body)',
	'--{&_a}_text-underline-offset': '4px',
	'--max-width': '1180px',
	'--margin': '0 auto',
	'--padding':
		'calc(var(--space_2xl) + var(--space_md)) var(--space_xl) calc(var(--space_2xl) + var(--space_xl))',
	'--color': 'var(--color_text)',
	'--{&_:is(a,button):focus-visible}_outline':
		'2px solid var(--color_primary-text)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '4px',
	'--max-760_padding': 'var(--space_xl) var(--space_lg) var(--space_2xl)',
})()

export const [opening] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.45fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--align-items': 'end',
	'--margin-bottom': 'var(--space_2xl)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
	'--max-760_margin-bottom': 'var(--space_xl)',
})()

export const [title] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 450,
	'--margin': 0,
	'--font-size': '4rem',
	'--line-height': 1.06,
	'--max-width': '780px',
	'--max-760_font-size': '2.8rem',
})()

export const [openingText] = css.compose({
	'--line-height': 1.7,
	'--font-size': '1.1rem',
	'--margin-top': 0,
	'--margin-bottom': 'var(--space_lg)',
	'--color': 'var(--color_text-muted)',
})()

export const [boardTop] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-bottom': '1px solid var(--color_border)',
	'--font-size': '0.9rem',
	'--max-760_flex-direction': 'column',
	'--max-760_gap': 'var(--space_xs)',
})()

export const [agentSide] = css.compose({
	'--padding': 'var(--space_xl)',
	'--border-right': '1px solid var(--color_border)',
	'--max-760_border-right': '0px',
	'--max-760_border-bottom': '1px solid var(--color_border)',
	'--max-760_padding': 'var(--space_lg)',
})()

export const [agentWindow] = css.compose({
	'--background': 'var(--color_background)',
	'--border': '1px solid var(--color_border)',
	'--border-radius': '8px',
	'--padding': 'var(--space_lg)',
	'--min-height': '218px',
	'--max-760_min-height': '220px',
})()

export const [resourceRow] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '100px 1fr',
	'--gap': 'var(--space_md)',
	'--padding-block': 'var(--space_md)',
	'--border-top': '1px solid var(--color_border)',
	'--max-760_grid-template-columns': '85px 1fr',
	'--max-760_gap': 'var(--space_sm)',
})()

export const [resourceLabel] = css.compose({
	'--font-size': '0.8rem',
	'--color': 'var(--color_text-muted)',
})()

export const [resourceValue] = css.compose({
	'--margin': 0,
	'--font-size': '0.95rem',
})()

export const [resourceHint] = css.compose({
	'--display': 'block',
	'--font-size': '0.8rem',
	'--color': 'var(--color_text-muted)',
	'--margin-top': 'var(--space_xs)',
})()

export const [chooserHeading] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--margin-bottom': 'var(--space_xl)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [sectionHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 450,
	'--margin': 0,
	'--font-size': '2.7rem',
	'--line-height': 1.12,
	'--max-760_font-size': '2.1rem',
})()

export const [decisionLayout] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [decisionButton] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--text-align': 'left',
	'--width': '100%',
	'--padding': 'var(--space_lg) var(--space_md)',
	'--border': '0px',
	'--border-bottom': '1px solid var(--color_border)',
	'--color': 'var(--color_text)',
	'--background': 'transparent',
	'--gap': 'var(--space_md)',
	'--pressed_background': 'var(--color_primary-soft)',
	'--pressed_color': 'var(--color_primary-text)',
})()

export const [subheading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 450,
	'--margin': 0,
	'--font-size': '1.55rem',
	'--line-height': 1.25,
})()

export const [link] = css.compose({ '--color': 'var(--color_primary-text)' })()

export const [setup] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '0.85fr 1.15fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-block': 'calc(var(--space_2xl) + var(--space_md))',
	'--border-top': '1px solid var(--color_border)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
	'--max-760_padding-block': 'var(--space_2xl)',
})()

export const [setupStep] = css.compose({
	'--padding-left': 'var(--space_md)',
	'--padding-bottom': 'var(--space_xl)',
	'--{&::marker}_color': 'var(--color_primary-text)',
	'--{&::marker}_font-family': 'var(--font_mono)',
	'--last-child_padding-bottom': 0,
})()

export const [setupCopy] = css.compose({
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
	'--margin-block': 'var(--space_md)',
})()

export const [setupLink] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--font-size': '0.85rem',
})()

export const [tryIt] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--padding': 'var(--space_2xl)',
	'--background': 'var(--color_primary-softest)',
	'--border-radius': '12px',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
	'--max-760_padding': 'var(--space_lg)',
})()

export const [next] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_md) var(--space_xl)',
	'--margin-top': 'var(--space_xl)',
	'--font-size': '0.9rem',
})()
