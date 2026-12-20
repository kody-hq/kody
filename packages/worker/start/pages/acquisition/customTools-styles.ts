import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_a}_text-underline-offset': '5px',
	'--background': '#f5f3ed',
	'--dark_background': 'var(--color_surface)',
	'--color': '#222e2b',
	'--dark_color': 'var(--color_text)',
	'--font-family': 'var(--font_body)',
	'--line-height': '1.6',
	'--{&_:is(a,button):focus-visible}_outline': '3px solid #b54b27',
	'--dark_{&_:is(a,button):focus-visible}_outline-color':
		'var(--color_field-border)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '5px',
})()

export const [hero] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.25fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--align-items': 'center',
	'--padding-bottom':
		'calc(var(--space_2xl) + var(--space_xl) + var(--space_sm))',
	'--max-800_grid-template-columns': '1fr',
	'--max-800_gap': 'var(--space_xl)',
	'--max-800_padding-bottom': 'var(--space_2xl)',
})()

export const [title] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '56px',
	'--line-height': '1.07',
	'--max-width': '670px',
	'--font-weight': 'var(--weight_semibold)',
	'--max-800_font-size': '40px',
})()

export const [actions] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_lg)',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--margin-top': 'var(--space_xl)',
})()

export const [button] = css.compose({
	'--color': '#fff',
	'--dark_color': 'var(--color_on-primary)',
	'--display': 'inline-flex',
	'--background': '#244638',
	'--dark_background': 'var(--color_primary)',
	'--text-decoration': 'none',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-radius': '5px',
	'--font-weight': 'var(--weight_semibold)',
})()

export const [request] = css.compose({
	'--margin': 0,
	'--border-left': '3px solid #bf633f',
	'--dark_border-left-color': 'var(--color_border)',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--font-size': '21px',
	'--max-width': '490px',
})()

export const [connector] = css.compose({
	'--text-align': 'center',
	'--font-size': '29px',
	'--padding': 'var(--space_sm)',
})()

export const [packageCard] = css.compose({
	'--background': '#e0e7cc',
	'--dark_background': 'var(--color_background)',
	'--border': '1px solid #abbc96',
	'--dark_border-color': 'var(--color_border)',
	'--padding': 'var(--space_lg)',
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--border-radius': '5px',
})()

export const [code] = css.compose({
	'--font-family': 'var(--font_mono)',
	'--font-size': '13px',
})()

export const [caller] = css.compose({
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border': '1px solid #c8ccc0',
	'--dark_border-color': 'var(--color_border)',
	'--border-radius': '4px',
	'--font-size': '13px',
})()

export const [caption] = css.compose({
	'--margin': 0,
	'--font-size': '13px',
	'--color': '#58655b',
	'--dark_color': 'var(--color_text-muted)',
	'--margin-top': 'var(--space_md)',
	'--max-width': '490px',
})()

export const [workbenchHeading] = css.compose({
	'--display': 'flex',
	'--align-items': 'end',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_2xl)',
	'--margin-bottom': 'var(--space_xl)',
	'--max-800_display': 'block',
})()

export const [sectionHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '38px',
	'--line-height': '1.15',
	'--font-weight': 'var(--weight_semibold)',
	'--max-800_font-size': '30px',
})()

export const [workbenchIntro] = css.compose({
	'--margin': 0,
	'--max-width': '370px',
	'--font-size': '14px',
	'--color': '#596258',
	'--dark_color': 'var(--color_text-muted)',
	'--max-800_margin-top': 'var(--space_lg)',
})()

export const [editor] = css.compose({
	'--background': '#202d2a',
	'--dark_background': 'var(--color_surface)',
	'--color': '#f1f4e9',
	'--dark_color': 'var(--color_text)',
	'--border-radius': '8px',
	'--overflow': 'hidden',
})()

export const [editorBar] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-bottom': '1px solid #46534c',
	'--dark_border-bottom-color': 'var(--color_border)',
	'--font-size': '13px',
})()

export const [input] = css.compose({
	'--padding': 'var(--space_xl)',
	'--border': '0 solid #46534c',
	'--border-right-width': '1px',
	'--dark_border-color': 'var(--color_border)',
	'--max-800_border-right-width': '0px',
	'--max-800_border-bottom-width': '1px',
	'--max-800_padding': 'var(--space_lg)',
})()

export const [subheading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '18px',
})()

export const [editorButton] = css.compose({
	'--font-size': '13px',
	'--color': '#eff3e9',
	'--dark_color': 'var(--color_text)',
	'--background': 'transparent',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border': '1px solid #718074',
	'--dark_border-color': 'var(--color_border)',
	'--border-radius': '4px',
	'--text-align': 'left',
	'--pressed_background': '#d3e990',
	'--dark_pressed_background': 'var(--color_primary)',
	'--pressed_color': '#1d3025',
	'--dark_pressed_color': 'var(--color_on-primary)',
	'--pressed_border-color': '#d3e990',
	'--dark_pressed_border-color': 'var(--color_border)',
})()

export const [callerMessage] = css.compose({
	'--margin': 0,
	'--margin-top': 'var(--space_md)',
	'--font-size': '13px',
	'--color': '#c3cfc3',
	'--dark_color': 'var(--color_text)',
})()

export const [outputCode] = css.compose({
	'--margin': 'var(--space_lg) 0',
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
	'--line-height': '1.9',
	'--color': '#d3e990',
	'--dark_color': 'var(--color_text)',
	'--min-height': '180px',
})()

export const [contract] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_xl))',
	'--padding': 'calc(var(--space_2xl) + var(--space_xl) + var(--space_sm)) 0',
	'--border-bottom': '1px solid #cbd0c3',
	'--dark_border-bottom-color': 'var(--color_border)',
	'--max-800_grid-template-columns': '1fr',
	'--max-800_gap': 'var(--space_xl)',
	'--max-800_padding': 'var(--space_2xl) 0',
})()

export const [contractRow] = css.compose({
	'--padding': 'var(--space_md) 0',
	'--border-top': '1px solid #cbd0c3',
	'--dark_border-top-color': 'var(--color_border)',
})()

export const [contractTerm] = css.compose({
	'--font-weight': 'var(--weight_bold)',
	'--font-size': '16px',
})()

export const [contractDefinition] = css.compose({
	'--margin': 'var(--space_sm) 0 0',
	'--color': '#4b594f',
	'--dark_color': 'var(--color_text-muted)',
	'--font-size': '15px',
})()

export const [lifecycleSteps] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'repeat(3, 1fr)',
	'--gap': 'var(--space_xl)',
	'--padding': 0,
	'--list-style': 'none',
	'--margin': 'var(--space_xl) 0',
	'--max-800_grid-template-columns': '1fr',
	'--max-800_gap': 'var(--space_lg)',
})()

export const [lifecycleStep] = css.compose({
	'--border-top': '3px solid #8b9c73',
	'--dark_border-top-color': 'var(--color_border)',
	'--padding-top': 'var(--space_lg)',
})()

export const [stepCopy] = css.compose({
	'--margin': 0,
	'--margin-top': 'var(--space_md)',
	'--font-size': '15px',
})()

export const [runtimeNote] = css.compose({
	'--margin': 0,
	'--max-width': '760px',
	'--font-size': '14px',
	'--color': '#596258',
	'--dark_color': 'var(--color_text-muted)',
})()

export const [start] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '0.8fr 1.2fr',
	'--gap': 'var(--space_2xl)',
	'--background': '#e0e7cc',
	'--dark_background': 'var(--color_background)',
	'--padding': 'var(--space_2xl)',
	'--border-radius': '6px',
	'--scroll-margin-top': '40px',
	'--max-800_grid-template-columns': '1fr',
	'--max-800_gap': 'var(--space_xl)',
	'--max-800_padding': 'var(--space_lg)',
})()

export const [prompt] = css.compose({
	'--border': '0 solid #a5b28f',
	'--border-left-width': '1px',
	'--dark_border-color': 'var(--color_border)',
	'--padding-left': 'var(--space_xl)',
	'--max-800_border-left-width': '0px',
	'--max-800_border-top-width': '1px',
	'--max-800_padding-left': 0,
	'--max-800_padding-top': 'var(--space_lg)',
})()

export const [next] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_lg) var(--space_xl)',
	'--flex-wrap': 'wrap',
	'--padding-top': 'var(--space_xl)',
	'--font-size': '14px',
})()
