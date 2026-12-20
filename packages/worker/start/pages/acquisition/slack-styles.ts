import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_a}_text-underline-offset': '4px',
	'--max-width': '1180px',
	'--margin': '0 auto',
	'--padding':
		'calc(var(--space_2xl) + var(--space_md)) var(--space_xl) calc(var(--space_2xl) + var(--space_xl))',
	'--color': 'var(--color_text)',
	'--{&_:is(a,button):focus-visible}_outline': '3px solid #b87930',
	'--dark_{&_:is(a,button):focus-visible}_outline-color':
		'var(--color_field-border)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '4px',
	'--max-760_padding': 'var(--space_xl) var(--space_lg) var(--space_2xl)',
})()

export const [title] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '4.5rem',
	'--line-height': 1.06,
	'--max-width': '820px',
	'--max-760_font-size': '2.8rem',
})()

export const [heroCopy] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_2xl)',
	'--max-760_flex-direction': 'column',
	'--max-760_align-items': 'start',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [heroText] = css.compose({
	'--margin': 0,
	'--line-height': 1.75,
	'--max-width': '620px',
	'--font-size': '1.12rem',
	'--color': 'var(--color_text-muted)',
})()

export const [digest] = css.compose({
	'--border': '1px solid #ccd5d2',
	'--dark_border-color': 'var(--color_border)',
	'--border-radius': '10px',
	'--overflow': 'hidden',
	'--color': '#243632',
	'--dark_color': 'var(--color_text)',
	'--background': '#fffefa',
	'--dark_background': 'var(--color_surface)',
})()

export const [demoHeading] = css.compose({
	'--padding': 'var(--space_md) var(--space_lg)',
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--background': '#233e36',
	'--dark_background': 'var(--color_surface)',
	'--color': '#f4f5e9',
	'--dark_color': 'var(--color_text)',
	'--font-size': '0.85rem',
	'--max-760_flex-direction': 'column',
	'--max-760_gap': 'var(--space_xs)',
})()

export const [sources] = css.compose({
	'--display': 'grid',
	'--align-content': 'start',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_lg)',
	'--background': '#edf0e9',
	'--dark_background': 'var(--color_surface)',
	'--border': '0 solid #ccd5d2',
	'--border-right-width': '1px',
	'--dark_border-color': 'var(--color_border)',
	'--max-760_border-right-width': '0px',
	'--max-760_border-bottom-width': '1px',
})()

export const [sourceHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '1.25rem',
	'--line-height': 1.15,
})()

export const [sourceNote] = css.compose({
	'--margin': 0,
	'--line-height': 1.75,
	'--font-size': '0.85rem',
	'--color': '#51645d',
	'--dark_color': 'var(--color_text-muted)',
})()

export const [sourceButton] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_md)',
	'--border': '1px solid #c4cfc5',
	'--dark_border-color': 'var(--color_border)',
	'--border-radius': '4px',
	'--text-align': 'left',
	'--color': '#243632',
	'--dark_color': 'var(--color_text)',
	'--background': 'transparent',
	'--pressed_background': '#fffefa',
	'--dark_pressed_background':
		'color-mix(in srgb, var(--color_primary) 12%, var(--color_surface))',
	'--pressed_border-color': '#315c4d',
	'--dark_pressed_border-color': 'var(--color_border)',
	'--max-760_flex-direction': 'column',
	'--max-760_align-items': 'start',
	'--max-760_font-size': '0.7rem',
	'--max-760_padding': 'var(--space_sm)',
	'--max-760_gap': 'var(--space_sm)',
})()

export const [selection] = css.compose({
	'--width': '22px',
	'--height': '22px',
	'--border': '1px solid #a8baad',
	'--dark_border-color': 'var(--color_border)',
	'--display': 'grid',
	'--place-items': 'center',
	'--border-radius': '3px',
})()

export const [version] = css.compose({
	'--display': 'block',
	'--color': '#51645d',
	'--dark_color': 'var(--color_text-muted)',
	'--margin-top': 'var(--space_xs)',
})()

export const [channelHeading] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-bottom': '1px solid #e3e5de',
	'--dark_border-bottom-color': 'var(--color_border)',
})()

export const [message] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_lg)',
	'--min-height': '340px',
	'--max-760_gap': 'var(--space_sm)',
})()

export const [avatar] = css.compose({
	'--flex-shrink': 0,
	'--width': '36px',
	'--height': '36px',
	'--display': 'grid',
	'--place-items': 'center',
	'--border-radius': '7px',
	'--color': '#edf7c0',
	'--dark_color': 'var(--color_text)',
	'--background': '#315c4d',
	'--dark_background': 'var(--color_surface)',
	'--font-size': '1.5rem',
	'--font-weight': 'var(--weight_bold)',
})()

export const [messageContent] = css.compose({
	'--display': 'grid',
	'--align-content': 'start',
	'--gap': 'var(--space_md)',
	'--min-width': '0px',
	'--font-size': '0.9rem',
	'--max-760_font-size': '0.8rem',
})()

export const [appLabel] = css.compose({
	'--font-size': '0.65rem',
	'--background': '#e7eae4',
	'--dark_background': 'var(--color_background)',
	'--padding': '2px var(--space_xs)',
	'--margin-left': 'var(--space_sm)',
	'--border-radius': '3px',
})()

export const [releaseList] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_lg)',
	'--padding': 0,
	'--list-style': 'none',
	'--margin': 0,
})()

export const [releaseItem] = css.compose({
	'--padding-left': 'var(--space_md)',
	'--border-left': '3px solid #bad480',
	'--dark_border-left-color': 'var(--color_border)',
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
})()

export const [releaseSummary] = css.compose({
	'--margin': 0,
	'--line-height': 1.5,
})()

export const [sourceReference] = css.compose({
	'--display': 'block',
	'--color': '#31695c',
	'--dark_color': 'var(--color_text-muted)',
	'--font-size': '0.75rem',
	'--overflow-wrap': 'anywhere',
})()

export const [previewFooter] = css.compose({
	'--padding': 'var(--space_md) var(--space_lg)',
	'--margin-top': 'auto',
	'--border-top': '1px solid #e3e5de',
	'--dark_border-top-color': 'var(--color_border)',
	'--font-size': '0.8rem',
	'--color': '#62716c',
	'--dark_color': 'var(--color_text-muted)',
})()

export const [checkpoint] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_xl) calc(var(--space_2xl) + var(--space_md))',
	'--padding-block': 'calc(var(--space_2xl) + var(--space_xl))',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
	'--max-760_padding-block': 'var(--space_2xl)',
})()

export const [sectionCopy] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--align-content': 'start',
	'--justify-items': 'start',
})()

export const [sectionHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '2.4rem',
	'--line-height': 1.15,
	'--max-760_font-size': '2rem',
})()

export const [paragraph] = css.compose({
	'--margin': 0,
	'--line-height': 1.75,
	'--color': 'var(--color_text-muted)',
})()

export const [logRow] = css.compose({
	'--padding': 'var(--space_lg) 0',
	'--border-bottom': '1px solid var(--color_border)',
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()

export const [logLabel] = css.compose({
	'--font-size': '0.8rem',
	'--color': 'var(--color_text-muted)',
})()

export const [failureNote] = css.compose({
	'--margin': 0,
	'--line-height': 1.75,
	'--grid-column': '1 / -1',
	'--font-size': '0.88rem',
	'--padding-left': 'var(--space_md)',
	'--border-left': '3px solid #b87930',
	'--dark_border-left-color': 'var(--color_border)',
	'--color': 'var(--color_text-muted)',
})()

export const [buildStep] = css.compose({
	'--counter-increment': 'step',
	'--display': 'grid',
	'--grid-template-columns': '2rem 240px 1fr',
	'--align-items': 'baseline',
	'--gap': 'var(--space_lg)',
	'--padding-block': 'var(--space_lg)',
	'--border-bottom': '1px solid var(--color_border)',
	'--before_content': 'counter(step)',
	'--before_font-family': 'var(--font_display)',
	'--before_font-size': '1.5rem',
	'--before_color': 'var(--color_text-muted)',
	'--max-760_grid-template-columns': '1.5rem 1fr',
	'--max-760_gap': 'var(--space_sm) var(--space_md)',
})()

export const [buildStepCopy] = css.compose({
	'--margin': 0,
	'--line-height': 1.75,
	'--color': 'var(--color_text-muted)',
	'--max-760_grid-column': '2',
})()

export const [choice] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-block': 'var(--space_xl) calc(var(--space_2xl) + var(--space_md))',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
	'--max-760_padding-block': 'var(--space_md) var(--space_2xl)',
})()

export const [start] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-top': 'var(--space_2xl)',
	'--border-top': '1px solid var(--color_border)',
	'--scroll-margin-top': '6rem',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
})()

export const [prompt] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_lg)',
	'--justify-items': 'start',
	'--border-left': '3px solid #315c4d',
	'--dark_border-left-color': 'var(--color_border)',
	'--padding-left': 'var(--space_lg)',
})()

export const [reading] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_md) var(--space_xl)',
	'--margin-top': 'var(--space_2xl)',
	'--font-size': '0.85rem',
})()
