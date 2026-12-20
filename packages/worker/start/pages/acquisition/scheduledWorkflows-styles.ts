import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_a}_text-underline-offset': '0.2em',
	'--max-width': '1180px',
	'--margin': '0 auto',
	'--padding':
		'calc(var(--space_2xl) + var(--space_md)) var(--space_lg) var(--space_2xl)',
	'--color': 'var(--color_text)',
	'--{&_:is(a,button):focus-visible}_outline':
		'3px solid var(--color_primary-text)',
	'--{&_:is(a,button):focus-visible}_outline-offset': '4px',
	'--max-540_padding-top': 'var(--space_xl)',
})()

export const [opening] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.1fr 1fr',
	'--align-items': 'center',
	'--gap': 'var(--space_2xl)',
	'--padding-bottom': 'calc(var(--space_2xl) + var(--space_md))',
	'--max-850_gap': 'var(--space_xl)',
	'--max-850_grid-template-columns': '1fr',
})()

export const [title] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '3.6rem',
	'--line-height': 1.06,
	'--text-wrap': 'balance',
	'--between-540-850_font-size': '2.8rem',
	'--max-540_font-size': '2.35rem',
})()

export const [lead] = css.compose({
	'--margin': 'var(--space_lg) 0 var(--space_xl)',
	'--line-height': 1.7,
	'--font-size': '1.2rem',
	'--max-width': '32rem',
	'--color': 'var(--color_text-muted)',
	'--max-540_font-size': '1.05rem',
})()

export const [calendar] = css.compose({
	'--border': '1px solid var(--color_border)',
	'--background': 'var(--color_surface)',
	'--transform': 'rotate(-2deg)',
	'--box-shadow': '8px 12px 0 rgba(120,120,90,0.1)',
	'--max-850_max-width': '34rem',
	'--max-850_transform': 'none',
})()

export const [calendarTop] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
	'--justify-content': 'space-between',
	'--padding': 'var(--space_md)',
	'--font-family': 'var(--font_mono)',
	'--font-size': '0.75rem',
	'--border-bottom': '1px solid var(--color_border)',
	'--max-540_font-size': '0.65rem',
})()

const [, dueDay] = css.compose({
	'--background': 'var(--color_primary-softest)',
	'--color': 'var(--color_primary-text)',
	'--outline': '1px solid var(--color_primary-text)',
})()

export const calendarDay = css.compose({
	'--display': 'flex',
	'--flex-direction': 'column',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_sm) 0.1rem',
	'--min-height': '7rem',
	'--border-radius': '2rem',
	'--font-size': '0.8rem',
	variants: {
		due: {
			true: dueDay,
		},
	},
})

export const [date] = css.compose({
	'--font-size': '1.5rem',
	'--font-family': 'var(--font_display)',
})()

export const [calendarBottom] = css.compose({
	'--border-top': '1px solid var(--color_border)',
	'--padding': 'var(--space_md)',
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--font-size': '0.85rem',
})()

export const [dot] = css.compose({
	'--display': 'inline-block',
	'--width': '0.5rem',
	'--height': '0.5rem',
	'--border-radius': '50%',
	'--background': 'var(--color_primary-text)',
})()

export const [benchHeading] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--align-items': 'end',
	'--gap': 'var(--space_xl)',
	'--margin-bottom': 'var(--space_lg)',
	'--max-540_display': 'block',
})()

export const [sectionHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '2.35rem',
	'--line-height': 1.15,
	'--text-wrap': 'balance',
	'--between-540-850_font-size': '2rem',
	'--max-540_font-size': '1.8rem',
})()

export const [benchCaption] = css.compose({
	'--margin': 0,
	'--line-height': 1.7,
	'--font-size': '0.85rem',
	'--color': 'var(--color_text-muted)',
	'--max-540_margin-top': 'var(--space_md)',
})()

export const [scheduleBar] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_lg)',
	'--justify-content': 'space-between',
	'--align-items': 'center',
	'--padding': 'var(--space_lg)',
	'--border-bottom': '1px solid var(--color_border)',
	'--max-850_flex-wrap': 'wrap',
	'--max-540_padding': 'var(--space_md)',
})()

export const [scheduleInfo] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()

export const [scheduleLabel] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.8rem',
})()

export const [runButton] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr auto',
	'--width': '100%',
	'--text-align': 'left',
	'--padding': 'var(--space_lg)',
	'--gap': 'var(--space_sm)',
	'--border': '0px',
	'--border-bottom': '1px solid var(--color_border)',
	'--background': 'transparent',
	'--pressed_background': 'var(--color_primary-softest)',
	'--pressed_color': 'var(--color_primary-text)',
	'--max-540_padding': 'var(--space_md)',
})()

export const [runTime] = css.compose({
	'--grid-column': '1 / -1',
	'--font-size': '0.75rem',
	'--color': 'var(--color_text-muted)',
})()

export const [runDetail] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_xl)',
	'--padding': 'var(--space_xl)',
	'--min-height': '19rem',
	'--max-850_grid-template-columns': '1fr',
	'--max-850_gap': 'var(--space_md)',
	'--max-540_padding': 'var(--space_lg)',
	'--max-540_min-height': '25rem',
})()

export const [outputTitle] = css.compose({
	'--margin': 'var(--space_sm) 0 var(--space_md)',
	'--font-family': 'var(--font_display)',
	'--font-size': '1.35rem',
	'--line-height': 1.3,
	'--overflow-wrap': 'anywhere',
})()

export const [runStep] = css.compose({
	'--line-height': 1.7,
	'--padding': '0 0 var(--space_md) var(--space_sm)',
	'--{&::marker}_color': 'var(--color_primary-text)',
})()

export const [splitSection] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_md))',
	'--padding': 'calc(var(--space_2xl) + var(--space_md)) 0',
	'--border-top': '1px solid var(--color_border)',
	'--max-850_gap': 'var(--space_xl)',
	'--max-850_grid-template-columns': '1fr',
	'--max-540_padding-block': 'var(--space_2xl)',
})()

export const [sectionCopy] = css.compose({
	'--margin': 0,
	'--line-height': 1.7,
	'--margin-top': 'var(--space_md)',
	'--color': 'var(--color_text-muted)',
})()

export const [choice] = css.compose({ '--margin-bottom': 'var(--space_xl)' })()

export const [choiceHeading] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': '1.35rem',
	'--line-height': 1.3,
})()

export const [choiceCopy] = css.compose({
	'--margin': 0,
	'--line-height': 1.7,
	'--margin-top': 'var(--space_sm)',
	'--color': 'var(--color_text-muted)',
})()

export const [link] = css.compose({ '--color': 'var(--color_primary-text)' })()

export const [setupStep] = css.compose({
	'--line-height': 1.7,
	'--padding-left': 'var(--space_sm)',
	'--margin-bottom': 'var(--space_lg)',
})()

export const [manifestHeading] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_md)',
	'--border-bottom': '1px solid var(--color_border)',
	'--font-size': '0.8rem',
})()

export const [manifestCode] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_lg)',
	'--overflow-x': 'auto',
	'--font-family': 'var(--font_mono)',
	'--font-size': '0.8rem',
	'--line-height': 1.8,
	'--max-540_padding': 'var(--space_md)',
	'--max-540_font-size': '0.7rem',
})()

export const [manifestNote] = css.compose({
	'--margin': 0,
	'--line-height': 1.7,
	'--color': 'var(--color_text-muted)',
	'--padding': '0 var(--space_lg) var(--space_lg)',
	'--font-size': '0.8rem',
})()

export const [trigger] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.5fr',
	'--gap': 'var(--space_2xl)',
	'--padding': 'var(--space_2xl)',
	'--background': 'var(--color_primary-softest)',
	'--margin-bottom': 'calc(var(--space_2xl) + var(--space_md))',
	'--max-850_grid-template-columns': '1fr',
	'--between-540-850_padding': 'var(--space_xl)',
	'--max-540_padding': 'var(--space_lg)',
})()

export const [triggerName] = css.compose({
	'--font-weight': 650,
	'--margin-bottom': 'var(--space_sm)',
})()

export const [triggerDescription] = css.compose({
	'--line-height': 1.7,
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()

export const [startCopy] = css.compose({
	'--margin': 0,
	'--line-height': 1.7,
	'--margin-top': 'var(--space_md)',
	'--color': 'var(--color_text-muted)',
	'--margin-bottom': 'var(--space_lg)',
})()

export const [prompt] = css.compose({
	'--margin': '0 0 var(--space_lg)',
	'--line-height': 1.8,
	'--font-size': '1.1rem',
	'--border-left': '3px solid var(--color_primary-text)',
	'--padding-left': 'var(--space_lg)',
})()

export const [closingLinks] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_md) var(--space_xl)',
	'--padding-top': 'var(--space_xl)',
	'--border-top': '1px solid var(--color_border)',
	'--font-size': '0.9rem',
})()
