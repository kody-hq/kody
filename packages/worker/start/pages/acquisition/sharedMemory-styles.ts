import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_a}_text-underline-offset': '5px',
	'--color': 'var(--color_text)',
	'--background': 'var(--color_background)',
	'--font-family': 'var(--font_body)',
	'--{&_:is(a,button):focus-visible}_outline': '3px solid #bb582f',
	'--dark_{&_:is(a,button):focus-visible}_outline-color':
		'var(--color_field-border)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '5px',
})()

export const [wrap] = css.compose({
	'--max-width': '1180px',
	'--margin': '0 auto',
	'--padding': '0 var(--space_xl)',
	'--mobile_padding': '0 var(--space_lg)',
})()

export const [hero] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.25fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--align-items': 'center',
	'--padding': 'calc(var(--space_2xl) + var(--space_lg)) 0 var(--space_2xl)',
	'--between-640-850_gap': 'var(--space_xl)',
	'--mobile_grid-template-columns': '1fr',
	'--mobile_padding': 'var(--space_xl) 0',
	'--mobile_gap': 'var(--space_lg)',
})()

export const [title] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--font-size': '54px',
	'--line-height': 1.08,
	'--max-width': '650px',
	'--between-640-850_font-size': '44px',
	'--mobile_font-size': '38px',
	'--mobile_line-height': 1.12,
})()

export const [lead] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '25px',
	'--margin-bottom': 'var(--space_md)',
	'--mobile_font-size': '22px',
	'--mobile_margin-bottom': 'var(--space_sm)',
})()

export const [intro] = css.compose({
	'--margin': 0,
	'--font-size': '17px',
	'--line-height': 1.65,
	'--color': 'var(--color_text-muted)',
	'--mobile_font-size': '16px',
})()

export const [button] = css.compose({
	'--color': '#fff',
	'--dark_color': 'var(--color_on-primary)',
	'--display': 'inline-flex',
	'--gap': 'var(--space_xl)',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-radius': '6px',
	'--margin-top': 'var(--space_lg)',
	'--background': '#234238',
	'--dark_background': 'var(--color_primary)',
	'--text-decoration': 'none',
	'--font-weight': 'var(--weight_semibold)',
})()

export const [demo] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '0.9fr 1.3fr',
	'--border': '1px solid #c7d1c7',
	'--dark_border-color': 'var(--color_border)',
	'--border-radius': '12px',
	'--overflow': 'hidden',
	'--background': '#f7f8f3',
	'--dark_background': 'var(--color_surface)',
	'--color': '#20362d',
	'--dark_color': 'var(--color_text)',
	'--mobile_grid-template-columns': '1fr',
})()

export const [record] = css.compose({
	'--padding': 'var(--space_xl)',
	'--background': '#e9eedf',
	'--dark_background': 'var(--color_background)',
	'--border': '0 solid #c7d1c7',
	'--border-right-width': '1px',
	'--dark_border-color': 'var(--color_border)',
	'--max-850_padding': 'var(--space_lg)',
	'--mobile_border-right-width': '0px',
	'--mobile_border-bottom-width': '1px',
})()

export const [paper] = css.compose({
	'--margin': 'var(--space_lg) 0',
	'--padding': 'var(--space_lg)',
	'--background': '#fffef5',
	'--dark_background': 'var(--color_surface)',
	'--border': '1px solid #d4d9c4',
	'--dark_border-color': 'var(--color_border)',
	'--border-radius': '2px 14px 2px 2px',
	'--box-shadow': '5px 5px 0 #d6ddca',
	'--dark_box-shadow': '5px 5px 0 var(--color_border)',
	'--max-850_padding': 'var(--space_md)',
	'--mobile_margin': 'var(--space_md) 0',
})()

export const [paperLabel] = css.compose({
	'--display': 'block',
	'--color': '#667052',
	'--dark_color': 'var(--color_text-muted)',
	'--font-size': '12px',
	'--padding-bottom': 'var(--space_md)',
	'--border-bottom': '1px solid #dce0cf',
	'--dark_border-bottom-color': 'var(--color_border)',
})()

export const [paperText] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '25px',
	'--line-height': 1.45,
	'--padding': 'var(--space_lg) 0',
	'--max-850_font-size': '22px',
	'--mobile_padding': 'var(--space_md) 0',
})()

export const [account] = css.compose({
	'--margin': 0,
	'--font-size': '13px',
	'--line-height': 1.6,
	'--max-width': '300px',
	'--color': '#596b53',
	'--dark_color': 'var(--color_text-muted)',
})()

export const [agentPicker] = css.compose({
	'--display': 'flex',
	'--padding': 'var(--space_md)',
	'--gap': 'var(--space_sm)',
	'--border-bottom': '1px solid #d8dfd2',
	'--dark_border-bottom-color': 'var(--color_border)',
	'--mobile_padding': 'var(--space_sm)',
	'--mobile_gap': 'var(--space_xs)',
})()

export const [request] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_md)',
	'--background': '#e9ede3',
	'--dark_background': 'var(--color_background)',
	'--border-radius': '8px',
	'--font-size': '15px',
	'--line-height': 1.6,
})()

export const [retrieval] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_lg) 0',
	'--color': '#58704b',
	'--dark_color': 'var(--color_text-muted)',
})()

export const [boundaries] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_2xl))',
	'--padding': 'calc(var(--space_2xl) + var(--space_xl) + var(--space_sm)) 0',
	'--between-640-850_gap': 'var(--space_2xl)',
	'--mobile_grid-template-columns': '1fr',
	'--mobile_gap': 'var(--space_xl)',
	'--mobile_padding': 'calc(var(--space_2xl) + var(--space_sm)) 0',
})()

export const [sectionHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_semibold)',
	'--font-size': '38px',
	'--line-height': 1.15,
	'--mobile_font-size': '32px',
})()

export const [bodyCopy] = css.compose({
	'--margin': 'var(--space_lg) 0',
	'--font-size': '17px',
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
})()

export const [guideLink] = css.compose({ '--font-size': '14px' })()

export const [prompt] = css.compose({
	'--align-self': 'center',
	'--border-left': '3px solid #829766',
	'--dark_border-left-color': 'var(--color_border)',
	'--padding': 'var(--space_sm) 0 var(--space_sm) var(--space_xl)',
	'--mobile_padding-left': 'var(--space_lg)',
})()

export const [contextLabel] = css.compose({
	'--font-weight': 'var(--weight_semibold)',
	'--border-top': '1px solid var(--color_border)',
	'--padding-top': 'var(--space_md)',
})()

export const [contextDescription] = css.compose({
	'--margin': 'var(--space_sm) 0 var(--space_lg)',
	'--font-size': '15px',
	'--line-height': 1.65,
	'--color': 'var(--color_text-muted)',
})()

export const [control] = css.compose({
	'--background': '#234238',
	'--dark_background': 'var(--color_surface)',
	'--color': '#f3f5e9',
	'--dark_color': 'var(--color_text)',
	'--padding': 'calc(var(--space_2xl) + var(--space_md)) 0',
	'--mobile_padding': 'var(--space_2xl) 0',
})()

export const [controlGrid] = css.compose({
	'--max-width': '1180px',
	'--margin': '0 auto',
	'--padding': '0 var(--space_xl)',
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_2xl))',
	'--between-640-850_gap': 'var(--space_2xl)',
	'--mobile_padding': '0 var(--space_lg)',
	'--mobile_grid-template-columns': '1fr',
	'--mobile_gap': 'var(--space_xl)',
})()

export const [controlCopy] = css.compose({
	'--margin': 0,
	'--color': '#d0decb',
	'--dark_color': 'var(--color_text)',
	'--line-height': 1.7,
	'--margin-bottom': 'var(--space_md)',
	'--font-size': '16px',
})()

export const [trySection] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_2xl))',
	'--padding':
		'calc(var(--space_2xl) + var(--space_xl) + var(--space_sm)) 0 calc(var(--space_2xl) + var(--space_md))',
	'--scroll-margin-top': '100px',
	'--between-640-850_gap': 'var(--space_2xl)',
	'--mobile_grid-template-columns': '1fr',
	'--mobile_gap': 'var(--space_xl)',
	'--mobile_padding': 'calc(var(--space_2xl) + var(--space_sm)) 0',
})()

export const [tryStep] = css.compose({ '--padding': 'var(--space_xs) 0' })()

export const [related] = css.compose({
	'--border-top': '1px solid var(--color_border)',
	'--padding': 'var(--space_lg) 0 var(--space_2xl)',
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr 1fr',
	'--gap': 'var(--space_xl)',
	'--mobile_grid-template-columns': '1fr',
	'--mobile_gap': 0,
})()

export const [relatedLink] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_md) 0',
	'--font-size': '15px',
	'--line-height': 1.5,
})()
