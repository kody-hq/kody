import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_a}_text-underline-offset': '4px',
	'--background': '#f4f3ed',
	'--dark_background': 'var(--color_surface)',
	'--color': '#22342f',
	'--dark_color': 'var(--color_text)',
	'--padding':
		'calc(var(--space_2xl) + var(--space_md)) var(--space_lg) calc(var(--space_2xl) + var(--space_xl))',
	'--{&_:is(a,button):focus-visible}_outline': '3px solid #bd512f',
	'--dark_{&_:is(a,button):focus-visible}_outline-color':
		'var(--color_field-border)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '5px',
	'--max-700_padding': 'var(--space_2xl) var(--space_lg)',
})()

export const [title] = css.compose({
	'--font-family': 'var(--font_body)',
	'--font-weight': 'var(--weight_medium)',
	'--text-wrap': 'balance',
	'--font-size': '4rem',
	'--line-height': 1.07,
	'--max-width': '760px',
	'--margin': '0 0 var(--space_lg)',
	'--max-700_font-size': '2.65rem',
})()

export const [cta] = css.compose({
	'--color': '#fff',
	'--dark_color': 'var(--color_on-primary)',
	'--display': 'inline-flex',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--background': '#243f34',
	'--dark_background': 'var(--color_primary)',
	'--border-radius': '30px',
	'--text-decoration': 'none',
})()

export const [topology] = css.compose({
	'--margin': 'var(--space_2xl) 0 calc(var(--space_2xl) + var(--space_md))',
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.15fr 1fr',
	'--align-items': 'center',
	'--gap': 'var(--space_2xl)',
	'--max-700_grid-template-columns': '1fr',
	'--max-700_gap': 'var(--space_lg)',
	'--max-700_margin': 'var(--space_2xl) 0',
})()

export const [agentPorts] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--position': 'relative',
	'--after_content': '""',
	'--after_position': 'absolute',
	'--after_right': '-3rem',
	'--after_width': '3rem',
	'--after_top': '50%',
	'--after_height': '1px',
	'--after_background': '#6f897b',
	'--dark_after_background': 'var(--color_surface)',
	'--max-700_grid-template-columns': 'repeat(3, 1fr)',
	'--max-700_gap': 'var(--space_xs)',
	'--max-700_after_width': '1px',
	'--max-700_after_height': '1.5rem',
	'--max-700_after_left': '50%',
	'--max-700_after_top': 'auto',
	'--max-700_after_right': 'auto',
	'--max-700_after_bottom': '-1.5rem',
})()

export const [port] = css.compose({
	'--border': '1px solid #b7c2b9',
	'--dark_border-color': 'var(--color_border)',
	'--padding': 'var(--space_md)',
	'--background': '#fbfbf6',
	'--dark_background': 'var(--color_surface)',
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--max-700_padding': 'var(--space_sm) var(--space_xs)',
	'--max-700_font-size': '.75rem',
	'--max-700_justify-content': 'center',
	'--max-700_text-align': 'center',
})()

export const [core] = css.compose({
	'--background': '#243f34',
	'--dark_background': 'var(--color_surface)',
	'--color': '#f6f8ed',
	'--dark_color': 'var(--color_text)',
	'--padding': 'var(--space_xl)',
	'--text-align': 'center',
	'--border-radius': '50% / 18%',
	'--border': '1px solid #243f34',
	'--dark_border-color': 'var(--color_border)',
	'--max-700_padding': 'var(--space_md)',
	'--max-700_border-radius': '16px',
	'--max-700_max-width': '270px',
	'--max-700_width': '100%',
	'--max-700_margin': 'auto',
})()

export const [coreOperation] = css.compose({
	'--display': 'block',
	'--margin': 'var(--space_md) 0',
	'--font-size': '.85rem',
	'--color': '#d9ee8b',
	'--dark_color': 'var(--color_text)',
	'--max-700_margin': 'var(--space_sm) 0',
})()

export const [servicePorts] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--position': 'relative',
	'--before_content': '""',
	'--before_position': 'absolute',
	'--before_left': '-3rem',
	'--before_width': '3rem',
	'--before_top': '50%',
	'--before_height': '1px',
	'--before_background': '#6f897b',
	'--dark_before_background': 'var(--color_surface)',
	'--max-700_grid-template-columns': 'repeat(3, 1fr)',
	'--max-700_gap': 'var(--space_xs)',
	'--max-700_before_width': '1px',
	'--max-700_before_height': '1.5rem',
	'--max-700_before_left': '50%',
	'--max-700_before_top': '-1.5rem',
	'--max-700_before_right': 'auto',
})()

export const [trace] = css.compose({
	'--background': '#182d26',
	'--dark_background': 'var(--color_surface)',
	'--color': '#f2f5ed',
	'--dark_color': 'var(--color_text)',
	'--padding': 'var(--space_xl)',
	'--margin-bottom': 'calc(var(--space_2xl) + var(--space_xl))',
	'--max-700_padding': 'var(--space_lg)',
	'--max-700_margin-bottom': 'var(--space_2xl)',
})()

export const [traceHeading] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--align-items': 'baseline',
	'--gap': 'var(--space_md)',
	'--flex-wrap': 'wrap',
})()

export const [sectionHeading] = css.compose({
	'--font-family': 'var(--font_body)',
	'--font-weight': 'var(--weight_medium)',
	'--text-wrap': 'balance',
	'--font-size': '2.3rem',
	'--line-height': 1.15,
	'--margin': '0 0 var(--space_lg)',
	'--max-700_font-size': '1.9rem',
})()

export const [stageButton] = css.compose({
	'--padding': 'var(--space_md)',
	'--border': '1px solid #738b7e',
	'--dark_border-color': 'var(--color_border)',
	'--color': '#e1e9df',
	'--dark_color': 'var(--color_text)',
	'--background': 'transparent',
	'--pressed_background': '#d9ee8b',
	'--dark_pressed_background': 'var(--color_primary)',
	'--pressed_color': '#182d26',
	'--dark_pressed_color': 'var(--color_on-primary)',
	'--pressed_border-color': '#d9ee8b',
	'--dark_pressed_border-color': 'var(--color_border)',
})()

export const [traceBody] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_xl)',
	'--min-height': '215px',
	'--max-700_grid-template-columns': '1fr',
	'--max-700_gap': 'var(--space_lg)',
})()

export const [response] = css.compose({
	'--border': '0 solid #567361',
	'--border-left-width': '1px',
	'--dark_border-color': 'var(--color_border)',
	'--padding-left': 'var(--space_xl)',
	'--max-700_border-left-width': '0px',
	'--max-700_border-top-width': '1px',
	'--max-700_padding-left': 0,
	'--max-700_padding-top': 'var(--space_md)',
})()

export const [responseCode] = css.compose({
	'--margin': 0,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
	'--font-size': '.88rem',
	'--line-height': 1.9,
	'--font-family': 'monospace',
})()

export const [traceNote] = css.compose({
	'--line-height': 1.65,
	'--color': '#c5d1c6',
	'--dark_color': 'var(--color_text)',
	'--max-width': '760px',
	'--margin': 'var(--space_md) 0 0',
})()

export const [decision] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.7fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--margin-bottom': 'calc(var(--space_2xl) + var(--space_xl))',
	'--max-700_grid-template-columns': '1fr',
	'--max-700_gap': 'var(--space_lg)',
	'--max-700_margin-bottom': 'var(--space_2xl)',
})()

export const [option] = css.compose({
	'--border-top': '1px solid #aeb9ad',
	'--dark_border-top-color': 'var(--color_border)',
	'--padding': 'var(--space_lg) 0',
})()

export const [subheading] = css.compose({
	'--font-family': 'var(--font_body)',
	'--font-weight': 'var(--weight_medium)',
	'--text-wrap': 'balance',
	'--font-size': '1.2rem',
	'--margin': '0 0 var(--space_sm)',
})()

export const [optionCopy] = css.compose({
	'--line-height': 1.65,
	'--margin': 0,
})()

export const [ownership] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-top': 'var(--space_xl)',
	'--border-top': '1px solid #aeb9ad',
	'--dark_border-top-color': 'var(--color_border)',
	'--margin-bottom': 'calc(var(--space_2xl) + var(--space_md))',
	'--max-700_grid-template-columns': '1fr',
	'--max-700_gap': 'var(--space_lg)',
	'--max-700_margin-bottom': 'var(--space_2xl)',
})()

export const [paragraph] = css.compose({ '--line-height': 1.65 })()

export const [term] = css.compose({
	'--font-weight': 'var(--weight_semibold)',
	'--margin-top': 'var(--space_md)',
})()

export const [definition] = css.compose({
	'--margin': 'var(--space_xs) 0 var(--space_lg)',
	'--line-height': 1.6,
})()

export const [prompt] = css.compose({
	'--border-left': '5px solid #be633f',
	'--dark_border-left-color': 'var(--color_border)',
	'--padding': '0 0 0 var(--space_xl)',
	'--max-width': '820px',
	'--margin': '0 0 calc(var(--space_2xl) + var(--space_md))',
	'--scroll-margin-top': '6rem',
	'--max-700_padding-left': 'var(--space_lg)',
})()

export const [promptText] = css.compose({
	'--line-height': 1.65,
	'--font-size': '1.15rem',
})()

export const [reading] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--border-top': '1px solid #aeb9ad',
	'--dark_border-top-color': 'var(--color_border)',
	'--padding-top': 'var(--space_xl)',
	'--max-700_grid-template-columns': '1fr',
	'--max-700_gap': 'var(--space_lg)',
})()

export const [readingLink] = css.compose({
	'--display': 'block',
	'--padding': 'var(--space_sm) 0',
	'--line-height': 1.5,
})()
