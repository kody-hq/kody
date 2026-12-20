import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_button[data-button]}_font': '1em/var(--leading_body) var(--font_body)',
	'--{&_a}_text-underline-offset': '0.22em',
	'--max-width': '1160px',
	'--margin-inline': 'auto',
	'--padding':
		'var(--space_2xl) var(--space_xl) calc(var(--space_2xl) + var(--space_xl))',
	'--color': 'var(--color_text)',
	'--{&_:is(a,button):focus-visible}_outline':
		'3px solid var(--color_primary-text)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '4px',
	'--max-760_padding': 'var(--space_xl) var(--space_lg) var(--space_2xl)',
})()

export const [intro] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.25fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--align-items': 'end',
	'--padding-block': 'var(--space_lg) var(--space_2xl)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [title] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 550,
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '3.7rem',
	'--line-height': 1.05,
	'--max-width': '640px',
	'--max-760_font-size': '2.7rem',
})()

export const [workspaceBar] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--align-items': 'center',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-bottom': '1px solid var(--color_border)',
	'--background': 'var(--color_surface)',
	'--font-weight': 'var(--weight_semibold)',
	'--max-760_align-items': 'start',
	'--max-760_flex-direction': 'column',
	'--max-760_gap': 'var(--space_xs)',
})()

export const [inbox] = css.compose({
	'--padding': 'var(--space_lg) 0',
	'--border-right': '1px solid var(--color_border)',
	'--background': 'var(--color_surface)',
	'--max-760_border-right': '0px',
	'--max-760_border-bottom': '1px solid var(--color_border)',
	'--max-760_padding-bottom': 0,
})()

export const [inboxHeading] = css.compose({
	'--font-family': 'var(--font_body)',
	'--font-weight': 550,
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '0.85rem',
	'--line-height': 1.15,
	'--padding': '0 var(--space_lg) var(--space_md)',
})()

export const [threadButton] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--width': '100%',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--text-align': 'left',
	'--background': 'transparent',
	'--color': 'var(--color_text)',
	'--border': '0px',
	'--border-left': '3px solid transparent',
	'--border-bottom': '1px solid var(--color_border)',
	'--pressed_background': 'var(--color_primary-soft)',
	'--pressed_border-left-color': 'var(--color_primary-text)',
	'--hover_background': 'var(--color_primary-softest)',
	'--max-760_padding': 'var(--space_md)',
	'--max-760_border-left': '0px',
	'--max-760_border-bottom': '3px solid transparent',
	'--max-760_pressed_border-bottom-color': 'var(--color_primary-text)',
})()

export const [sender] = css.compose({
	'--font-size': '0.8rem',
	'--color': 'var(--color_text-muted)',
})()

export const [threadSubject] = css.compose({
	'--font-size': '0.95rem',
	'--font-weight': 'var(--weight_semibold)',
	'--max-760_font-size': '0.8rem',
})()

export const [preview] = css.compose({
	'--font-size': '0.8rem',
	'--color': 'var(--color_text-muted)',
	'--line-height': 1.5,
	'--max-760_display': 'none',
})()

export const [scopeNote] = css.compose({
	'--line-height': 1.7,
	'--font-size': '0.75rem',
	'--color': 'var(--color_text-muted)',
	'--padding': '0 var(--space_lg)',
	'--margin-top': 'var(--space_lg)',
	'--max-760_display': 'none',
})()

export const [messageTitle] = css.compose({
	'--font-family': 'var(--font_body)',
	'--font-weight': 550,
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '1.35rem',
	'--line-height': 1.15,
	'--margin-top': 'var(--space_sm)',
})()

export const [paragraph] = css.compose({ '--line-height': 1.7 })()

export const [draftNote] = css.compose({
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.8rem',
	'--border-left': '2px solid var(--color_primary-text)',
	'--padding-left': 'var(--space_md)',
})()

export const [workspaceFoot] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--flex-wrap': 'wrap',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-top': '1px solid var(--color_border)',
	'--font-size': '0.75rem',
	'--color': 'var(--color_text-muted)',
})()

export const [link] = css.compose({ '--color': 'var(--color_primary-text)' })()

export const [choice] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-block': 'calc(var(--space_2xl) + var(--space_xl))',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
	'--max-760_padding-block': 'var(--space_2xl)',
})()

export const [sectionHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 550,
	'--margin': 0,
	'--text-wrap': 'balance',
	'--font-size': '2.25rem',
	'--line-height': 1.15,
	'--max-760_font-size': '1.9rem',
})()

export const [boundary] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding': 'var(--space_2xl)',
	'--background': 'var(--color_primary-softest)',
	'--border-block': '1px solid var(--color_border)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
	'--max-760_padding': 'var(--space_lg)',
})()

export const [boundaryStep] = css.compose({
	'--padding': '0 0 var(--space_lg) var(--space_md)',
	'--line-height': 1.7,
	'--{&::marker}_color': 'var(--color_primary-text)',
	'--{&::marker}_font-family': 'var(--font_mono)',
})()

export const [stepCopy] = css.compose({
	'--line-height': 1.7,
	'--margin': 'var(--space_sm) 0',
	'--font-size': '0.95rem',
})()

export const [stepLink] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--font-size': '0.85rem',
})()

export const [workflowRow] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_lg)',
	'--align-items': 'center',
	'--border-block': '1px solid var(--color_border)',
	'--padding-block': 'var(--space_lg)',
	'--margin-top': 'var(--space_xl)',
	'--font-family': 'var(--font_mono)',
	'--font-size': '0.95rem',
	'--max-760_flex-direction': 'column',
	'--max-760_align-items': 'start',
	'--max-760_gap': 'var(--space_sm)',
})()

export const [arrow] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--max-760_transform': 'rotate(90deg)',
})()

export const [beyondCopy] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--margin-block': 'var(--space_sm) var(--space_md)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 0,
})()

export const [start] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '0.9fr 1.1fr',
	'--gap': 'var(--space_2xl)',
	'--padding-top': 'var(--space_2xl)',
	'--border-top': '1px solid var(--color_border)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [reading] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_lg) var(--space_xl)',
	'--margin-top': 'var(--space_2xl)',
	'--font-size': '0.85rem',
})()
