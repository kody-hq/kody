import { css } from '@tokenami/css'

// Keep the reading column in sync with the prose-wide container query.
export const workspaceColumn = css.compose({
	'--max-width': '840px',
	'--margin-inline': 'auto',
})
export const [workspaceColumnClass] = workspaceColumn()

export const workspaceProse = css.compose({
	'--font-size': 'var(--size_sm)',
	'--line-height': 1.65,
	'--overflow-wrap': 'anywhere',
})

export const workspacePreview = css.compose({
	includes: [workspaceColumn, workspaceProse],
	'--width': '100%',
	'--box-sizing': 'border-box',
})

// Markdown renders an article. The page editor renders the same typography
// with block classes, and can contain unrelated HTML inside embedded files.
export const workspaceText = css.compose({
	'--prose-text_box-sizing': 'border-box',
	'--prose-text_margin': 0,
	'--prose-text_padding': '2px 0',
	'--prose-text_min-height': 'calc(1lh + 4px)',
	'--prose-block_margin-bottom': 'var(--space_xs)',

	'--prose-heading_font-family': 'var(--font_body)',
	'--{&_[data-kind=heading]_.block-text,&:where(article)_h2}_font-size':
		'1.45rem',
	'--prose-heading_font-weight': 660,
	'--prose-heading_line-height': 1.3,
	'--prose-heading_letter-spacing': '-0.02em',
	'--prose-heading_margin-top': 'var(--space_md)',

	'--prose-quote_border-inline-start': '3px solid var(--color_border)',
	'--prose-quote_padding-inline-start': 'var(--space_md)',
	'--prose-quote_color': 'var(--color_text-muted)',

	'--prose-code_font-family': 'var(--font_mono)',
	'--prose-code_background':
		'color-mix(in srgb, var(--color_text) 5%, transparent)',
	'--prose-code_padding': 'var(--space_sm) var(--space_md)',
	'--prose-code_border-radius': '6px',
	'--{&_a}_color': 'var(--color_primary)',
	'--{&_a}_text-underline-offset': '3px',
})

export const workspaceMarkdown = css.compose({
	includes: [workspacePreview, workspaceText],
	'--{&_h1}_line-height': 1.25,
	'--{&_h1}_letter-spacing': '-0.02em',
	'--{&_h3}_font-size': '1.25rem',
	'--{&_:is(h4,h5,h6)}_font-size': '1.1rem',
	'--{&_:is(ul,ol)}_margin': 0,
	'--{&_:is(ul,ol)}_padding-inline-start': 'var(--space_lg)',
	'--prose-list-paragraph_padding': 0,
	'--prose-list-paragraph_margin': 0,
	'--prose-list-paragraph_min-height': '0',
	'--prose-markdown-quote_padding-block': 0,
	'--prose-quote-last_margin-bottom': 0,
	'--{&_pre}_margin-top': 0,
	'--{&_pre}_white-space': 'pre-wrap',
	'--{&_code}_font-family': 'var(--font_mono)',
	'--{&_code}_font-size': '0.9em',
	'--{&_pre_code}_font-size': '1em',
	'--{&_hr}_border': '0',
	'--{&_hr}_border-top': '1px solid var(--color_border)',
	'--{&_hr}_margin': 'var(--space_md) 0',
	'--{&_table}_border-collapse': 'collapse',
	'--{&_table}_width': '100%',
	'--{&_table}_margin-block': 'var(--space_xs)',
	'--{&_:is(th,td)}_border': '1px solid var(--color_border)',
	'--{&_:is(th,td)}_padding': 'var(--space_sm)',
	'--{&_:is(th,td)}_text-align': 'start',
})
