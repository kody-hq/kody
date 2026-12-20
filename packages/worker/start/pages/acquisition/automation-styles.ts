import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_a}_text-underline-offset': '0.25em',
	'--max-width': '1240px',
	'--margin-inline': 'auto',
	'--padding':
		'calc(var(--space_2xl) + var(--space_md)) var(--space_2xl) calc(var(--space_2xl) + var(--space_xl))',
	'--color': 'var(--color_text)',
	'--font-family': 'var(--font_body)',
	'--line-height': 1.65,
	'--{&_:is(a,button):focus-visible}_outline': '3px solid var(--color_primary)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '5px',
	'--max-760_padding': 'var(--space_xl) var(--space_lg) var(--space_2xl)',
})()

export const [hero] = css.compose({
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
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '4.4rem',
	'--line-height': 1.04,
	'--max-width': '12ch',
	'--max-760_font-size': '2.9rem',
	'--max-760_max-width': '14ch',
})()

export const [introLead] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '1.7rem',
	'--line-height': 1.3,
	'--margin-bottom': 'var(--space_md)',
	'--max-760_font-size': '1.4rem',
})()

export const [anatomy] = css.compose({
	'--background': '#edf0e8',
	'--dark_background': 'var(--color_surface)',
	'--color': '#263d33',
	'--dark_color': 'var(--color_text)',
	'--border': '1px solid #cbd5c6',
	'--dark_border-color': 'var(--color_border)',
})()

export const [exampleBar] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_sm) var(--space_xl)',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-bottom': '1px solid #cbd5c6',
	'--dark_border-bottom-color': 'var(--color_border)',
	'--font-size': '0.8rem',
})()

export const [workflowLabel] = css.compose({
	'--color': '#526657',
	'--dark_color': 'var(--color_text-muted)',
})()

export const [choices] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_lg) var(--space_lg) 0',
	'--max-760_padding': 'var(--space_md) var(--space_md) 0',
})()

export const [request] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.1fr 1fr',
	'--gap': 'var(--space_2xl)',
	'--padding-bottom': 'var(--space_xl)',
	'--align-items': 'start',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [requestHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '2.1rem',
	'--line-height': 1.15,
	'--max-width': '20ch',
	'--max-760_font-size': '1.8rem',
})()

export const [inputs] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '6rem 1fr',
	'--gap': 'var(--space_sm) var(--space_md)',
	'--margin': 0,
	'--font-size': '0.85rem',
})()

export const [inputValue] = css.compose({ '--margin': 0 })()

export const [pipeline] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(3, minmax(0, 1fr))',
	'--gap': 'var(--space_md)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 0,
})()

export const [step] = css.compose({
	'--border-top': '3px solid #315947',
	'--dark_border-top-color': 'var(--color_border)',
	'--padding': 'var(--space_md) 0 var(--space_lg)',
	'--{&[data-kind=Judgment]}_border-top-color': '#a15e2e',
	'--dark_{&[data-kind=Judgment]}_border-top-color': 'var(--color_border)',
})()

export const [stepTop] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--align-items': 'center',
	'--margin-bottom': 'var(--space_md)',
	'--max-760_margin-bottom': 'var(--space_sm)',
})()

export const [sequence] = css.compose({
	'--font-family': 'var(--font_mono)',
	'--color': '#526657',
	'--dark_color': 'var(--color_text-muted)',
	'--font-size': '0.8rem',
})()

export const [kind] = css.compose({
	'--font-size': '0.75rem',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--background': '#d8e3d4',
	'--dark_background': 'var(--color_background)',
	'--{[data-kind=Judgment]_&}_background': '#f1dec4',
	'--dark_{[data-kind=Judgment]_&}_background': 'var(--color_background)',
	'--{[data-kind=Judgment]_&}_color': '#74401d',
	'--dark_{[data-kind=Judgment]_&}_color': 'var(--color_text-muted)',
})()

export const [subheading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '1.35rem',
	'--line-height': 1.3,
})()

export const [stepDetail] = css.compose({
	'--margin': 0,
	'--font-size': '0.85rem',
	'--margin-top': 'var(--space_sm)',
	'--color': '#526657',
	'--dark_color': 'var(--color_text-muted)',
})()

export const [result] = css.compose({
	'--margin-inline': 'calc(-1 * var(--space_lg))',
	'--background': '#263d33',
	'--dark_background': 'var(--color_surface)',
	'--color': '#f6f8ed',
	'--dark_color': 'var(--color_text)',
	'--padding': 'var(--space_lg)',
	'--display': 'grid',
	'--grid-template-columns': '4rem 1fr 1fr',
	'--gap': 'var(--space_md)',
	'--align-items': 'start',
	'--max-760_margin-inline': 'calc(-1 * var(--space_md))',
	'--max-760_padding': 'var(--space_lg) var(--space_md)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_sm)',
})()

export const [boundary] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-block': 'calc(var(--space_2xl) + var(--space_xl))',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
	'--max-760_padding-block': 'var(--space_2xl)',
})()

export const [sectionHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '2.7rem',
	'--line-height': 1.15,
	'--max-760_font-size': '2.15rem',
})()

export const [boundaryCopy] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--margin-bottom': 'var(--space_md)',
})()

export const [directoryHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '2.7rem',
	'--line-height': 1.15,
	'--margin-bottom': 'var(--space_2xl)',
	'--max-760_font-size': '2.15rem',
})()

export const [directoryGroup] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 2fr',
	'--gap': 'var(--space_2xl)',
	'--padding-block': 'var(--space_lg)',
	'--border-top': '1px solid var(--color_border)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_sm)',
})()

export const [groupHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': '1.35rem',
	'--line-height': 1.3,
	'--max-width': '15ch',
	'--max-760_max-width': 'none',
})()

export const [guideList] = css.compose({
	'--padding': 0,
	'--margin': 0,
	'--list-style': 'none',
})()

export const [guideItem] = css.compose({
	'--siblings_border-top': '1px solid var(--color_border)',
})()

export const [guideLink] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_md)',
	'--justify-content': 'space-between',
	'--padding': 'var(--space_md) 0',
	'--text-decoration': 'none',
	'--hover_color': 'var(--color_primary-text)',
	'--max-760_font-size': '0.9rem',
})()

export const [start] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding-top': 'var(--space_2xl)',
	'--border-top': '1px solid var(--color_border)',
	'--scroll-margin-top': '6rem',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [reading] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_md) var(--space_xl)',
	'--margin-top': 'var(--space_2xl)',
	'--font-size': '0.85rem',
})()
