import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--max-width': '74rem',
	'--margin': '0 auto',
	'--padding':
		'calc(var(--space_2xl) + var(--space_lg)) var(--space_lg) calc(var(--space_2xl) + var(--space_xl))',
	'--color': 'var(--color_text)',
	'--{&_a:focus-visible}_outline': '3px solid var(--color_primary-text)',
	'--{&_a:focus-visible}_outline-offset': '5px',
	'--max-600_padding': 'var(--space_2xl) var(--space_lg)',
})()

export const [opening] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.15fr 1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_xl))',
	'--align-items': 'end',
	'--margin-bottom': 'calc(var(--space_2xl) + var(--space_sm))',
	'--between-600-800_gap': 'var(--space_xl)',
	'--max-600_grid-template-columns': '1fr',
	'--max-600_gap': 'var(--space_lg)',
	'--max-600_margin-bottom': 'var(--space_xl)',
})()

export const [title] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '4rem',
	'--line-height': 1.06,
	'--max-width': '16ch',
	'--between-600-800_font-size': '3rem',
	'--max-600_font-size': '2.8rem',
})()

export const [intro] = css.compose({
	'--line-height': 1.65,
	'--color': 'var(--color_text-muted)',
	'--font-size': '1.15rem',
	'--margin': '0 0 var(--space_lg)',
	'--max-width': '35ch',
	'--max-600_font-size': '1rem',
})()

export const [navLink] = css.compose({
	'--text-decoration': 'underline',
	'--text-underline-offset': '5px',
	'--fine-pointer_hover_color': 'var(--color_primary-text)',
})()

export const [feature] = css.compose({
	'--text-decoration': 'none',
	'--display': 'grid',
	'--grid-template-columns': '1.15fr 1fr',
	'--background': '#e1e9d9',
	'--dark_background': '#202d25',
	'--border-radius': '12px',
	'--overflow': 'hidden',
	'--max-600_grid-template-columns': '1fr',
})()

export const [featureCopy] = css.compose({
	'--padding': 'var(--space_2xl)',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--align-items': 'start',
	'--max-800_padding': 'var(--space_xl)',
})()

export const [featureHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '2.6rem',
	'--line-height': 1.15,
	'--max-800_font-size': '2rem',
})()

export const [featureText] = css.compose({
	'--line-height': 1.65,
	'--color': 'var(--color_text-muted)',
	'--max-width': '34ch',
	'--margin': 'var(--space_lg) 0 var(--space_2xl)',
	'--max-600_margin': 'var(--space_md) 0 var(--space_lg)',
})()

export const [featureLink] = css.compose({
	'--margin-top': 'auto',
	'--display': 'flex',
	'--gap': 'var(--space_lg)',
	'--font-weight': 'var(--weight_semibold)',
	'--fine-pointer_{a:hover_&}_color': 'var(--color_primary-text)',
})()

export const [workflow] = css.compose({
	'--padding': 'var(--space_xl) var(--space_2xl)',
	'--background': '#d3dfc8',
	'--dark_background': '#19241e',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--justify-content': 'center',
	'--max-800_padding': 'var(--space_xl)',
})()

export const [workflowStep] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_md)',
	'--align-items': 'center',
})()

export const [nodeIcon] = css.compose({
	'--font-family': 'var(--font_mono)',
	'--font-size': '1.5rem',
	'--width': '36px',
	'--text-align': 'center',
})()

export const [stepName] = css.compose({ '--display': 'block' })()

export const [stepDetail] = css.compose({
	'--display': 'block',
	'--font-size': '.8rem',
	'--color': 'var(--color_text-muted)',
	'--margin-top': 'var(--space_xs)',
})()

export const [connector] = css.compose({
	'--margin': 'var(--space_sm) 0 var(--space_sm) var(--space_md)',
	'--color': 'var(--color_text-muted)',
})()

export const [savedTool] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_md)',
	'--align-items': 'center',
	'--background': 'var(--color_surface)',
	'--border': '1px solid var(--color_border)',
	'--padding': 'var(--space_md)',
	'--border-radius': '8px',
	'--margin-left': 'calc(-1 * var(--space_md))',
})()

export const [everydayHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '2rem',
	'--margin-bottom': 'var(--space_xl)',
})()

export const [tasks] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'repeat(3, minmax(0, 1fr))',
	'--gap': 'var(--space_2xl)',
	'--between-600-800_gap': 'var(--space_lg)',
	'--max-600_grid-template-columns': '1fr',
	'--max-600_gap': 'var(--space_xl)',
})()

export const [taskLink] = css.compose({
	'--text-decoration': 'none',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--align-items': 'start',
	'--border-top': '1px solid var(--color_border)',
	'--padding-top': 'var(--space_lg)',
})()

const [, mailIcon] = css.compose({
	'--background': '#f3dfcb',
	'--dark_background': '#3e2a1c',
	'--color': '#7e441d',
	'--dark_color': '#efb782',
})()

const [, slackIcon] = css.compose({
	'--background': '#dde2f0',
	'--dark_background': '#262d42',
	'--color': '#424f7b',
	'--dark_color': '#b4c0ee',
})()

const [, scheduleIcon] = css.compose({
	'--background': '#e2e9cb',
	'--dark_background': '#2b341d',
	'--color': '#526625',
	'--dark_color': '#c4d894',
})()

export const taskIcon = css.compose({
	'--width': '48px',
	'--height': '48px',
	'--display': 'grid',
	'--place-items': 'center',
	'--font-size': '1.8rem',
	'--border-radius': '12px',
	'--margin-bottom': 'var(--space_lg)',
	'--max-600_margin-bottom': 'var(--space_md)',
	variants: {
		tone: {
			mail: mailIcon,
			slack: slackIcon,
			schedule: scheduleIcon,
		},
	},
})

export const [linkHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '1.35rem',
	'--line-height': 1.3,
	'--fine-pointer_{a:hover_&}_color': 'var(--color_primary-text)',
})()

export const [taskCopy] = css.compose({
	'--line-height': 1.65,
	'--color': 'var(--color_text-muted)',
	'--margin': 'var(--space_md) 0 var(--space_lg)',
})()

export const [taskLabel] = css.compose({
	'--margin-top': 'auto',
	'--font-size': '.85rem',
	'--text-decoration': 'underline',
	'--text-underline-offset': '5px',
})()

export const [agentTools] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1.3fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_xl))',
	'--padding': 'var(--space_2xl) 0 calc(var(--space_2xl) + var(--space_md))',
	'--border-top': '1px solid var(--color_border)',
	'--max-800_gap': 'var(--space_2xl)',
	'--max-600_grid-template-columns': '1fr',
})()

export const [toolsHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '2.5rem',
	'--line-height': 1.15,
	'--margin-top': 'var(--space_lg)',
	'--max-600_font-size': '2rem',
})()

export const [toolLink] = css.compose({
	'--text-decoration': 'none',
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--align-items': 'center',
	'--gap': 'var(--space_lg)',
	'--padding': 'var(--space_lg) 0',
	'--border-bottom': '1px solid var(--color_border)',
	'--first-child_padding-top': 0,
})()

export const [toolDescription] = css.compose({
	'--line-height': 1.65,
	'--color': 'var(--color_text-muted)',
	'--margin': 'var(--space_sm) 0 0',
	'--max-width': '38ch',
	'--font-size': '.95rem',
})()

export const [toolArrow] = css.compose({
	'--font-size': '1.5rem',
	'--color': 'var(--color_primary-text)',
})()

export const [comparisons] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_xl)',
	'--padding': 'var(--space_xl) 0',
	'--border-top': '1px solid var(--color_border)',
	'--max-600_flex-direction': 'column',
	'--max-600_align-items': 'start',
	'--max-600_gap': 'var(--space_lg)',
})()

export const [comparisonsHeading] = css.compose({
	'--font-family': 'var(--font_display)',
	'--font-weight': 'var(--weight_medium)',
	'--margin': 0,
	'--font-size': '1.2rem',
	'--color': 'var(--color_text-muted)',
})()

export const [comparisonLinks] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_xl)',
	'--max-600_flex-direction': 'column',
	'--max-600_align-items': 'start',
	'--max-600_gap': 'var(--space_lg)',
})()

export const [comparisonLink] = css.compose({
	'--text-decoration': 'none',
	'--fine-pointer_hover_color': 'var(--color_primary-text)',
})()
