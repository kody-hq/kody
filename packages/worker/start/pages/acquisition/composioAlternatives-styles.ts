import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_a}_text-underline-offset': '0.2em',
	'--margin': '0 auto',
	'--padding':
		'calc(var(--space_2xl) + var(--space_md)) var(--space_lg) calc(var(--space_2xl) + var(--space_2xl))',
	'--color': 'var(--color_text)',
	'--{&_:is(a,button):focus-visible}_outline': '3px solid var(--color_primary)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '5px',
	'--max-760_padding':
		'var(--space_xl) var(--space_lg) calc(var(--space_2xl) + var(--space_md))',
})()

export const [opening] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.3fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--align-items': 'end',
	'--margin-bottom': 'calc(var(--space_2xl) + var(--space_sm))',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
	'--max-760_margin-bottom': 'var(--space_xl)',
})()

export const [title] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '3.6rem',
	'--line-height': 1.08,
	'--max-width': '17ch',
	'--max-760_font-size': '2.65rem',
})()

export const [link] = css.compose({ '--color': 'var(--color_primary-text)' })()

export const [choiceButton] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--font-weight': 'var(--weight_semibold)',
	'--padding': 'var(--space_lg)',
	'--border': '0px',
	'--background': 'var(--color_surface)',
	'--color': 'var(--color_text)',
	'--text-align': 'left',
	'--pressed_background': 'var(--color_primary)',
	'--pressed_color': 'var(--color_on-primary)',
	'--max-760_padding': 'var(--space_md)',
	'--max-760_font-size': '0.9rem',
})()

export const [mapTitle] = css.compose({
	'--line-height': 1.7,
	'--margin': '0 0 var(--space_lg)',
	'--font-family': 'var(--font_mono)',
	'--font-size': '0.8rem',
	'--color': 'var(--color_text-muted)',
})()

export const [endpoints] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_md)',
	'--max-760_gap': 'var(--space_sm)',
})()

export const [endpoint] = css.compose({
	'--border': '1px solid var(--color_border)',
	'--border-radius': '0.4rem',
	'--background': 'var(--color_background)',
	'--padding': 'var(--space_md)',
	'--font-size': '0.9rem',
	'--text-align': 'center',
	'--max-760_padding': 'var(--space_md) var(--space_sm)',
	'--max-760_font-size': '0.8rem',
})()

export const [connector] = css.compose({
	'--text-align': 'center',
	'--color': 'var(--color_primary-text)',
	'--font-size': '1.7rem',
	'--line-height': 1.6,
})()

export const [sectionHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '2rem',
	'--line-height': 1.15,
})()

export const [explanation] = css.compose({
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
})()

export const [alternativesHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '2rem',
	'--line-height': 1.15,
	'--max-width': '22ch',
})()

export const [alternativesList] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--margin': 'var(--space_2xl) 0 0',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
})()

export const [alternativeTitle] = css.compose({
	'--font-size': '1.2rem',
	'--font-weight': 'var(--weight_semibold)',
})()

export const [alternativeCopy] = css.compose({
	'--margin': 'var(--space_md) 0 0',
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
})()

export const [evaluation] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.2fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_xl))',
	'--padding': 'calc(var(--space_2xl) + var(--space_xl)) 0',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
	'--max-760_padding': 'var(--space_2xl) 0',
})()

export const [evaluationStep] = css.compose({
	'--padding': '0 0 var(--space_md) var(--space_sm)',
	'--line-height': 1.6,
	'--{&::marker}_color': 'var(--color_primary-text)',
	'--{&::marker}_font-family': 'var(--font_mono)',
})()

export const [trial] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.2fr',
	'--gap': 'var(--space_2xl)',
	'--padding': 'var(--space_2xl)',
	'--background': 'var(--color_primary-soft)',
	'--border-radius': '1rem',
	'--scroll-margin-top': '6rem',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
	'--max-760_padding': 'var(--space_lg)',
})()

export const [references] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--padding-top': 'calc(var(--space_2xl) + var(--space_md))',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
})()

export const [referencesHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '1.25rem',
	'--line-height': 1.15,
	'--margin-bottom': 'var(--space_md)',
})()

export const [referenceLink] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--display': 'block',
	'--padding': 'var(--space_sm) 0',
	'--font-size': '0.9rem',
})()
