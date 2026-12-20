import { css } from '@tokenami/css'

/** Reading styles for guides, blog posts and rendered package READMEs. */
export const [, proseCss] = css.compose({
	'--margin-top': 'var(--space_prose-start)',
	'--min-width': '0',

	// `anywhere` (not `break-word`) shrinks min-content, so a grid list item
	// with a long URL in `<code>` cannot stretch the page past the viewport.
	// `body { overflow-x: clip }` would otherwise hide the overflow with no
	// scrollbar. Interactive walkthroughs do not use this object.
	'--overflow-wrap': 'anywhere',

	'--{&_[data-markdown-table]}_margin': 'var(--space_prose-paragraph) 0 0',
	'--{&_[data-markdown-table]}_max-width': '100%',
	'--{&_[data-markdown-table]}_overflow-x': 'auto',
	'--{&_table}_display': 'table',
	'--{&_table}_width': '100%',
	'--{&_table}_border-collapse': 'collapse',
	'--{&_table}_overflow-wrap': 'normal',
	'--{&_th,&_td}_border': '1px solid var(--color_border)',
	'--{&_th,&_td}_padding': 'var(--space_sm) var(--space_md)',
	'--{&_th,&_td}_text-align': 'left',
	'--{&_th,&_td}_vertical-align': 'top',
	'--{&_th,&_td}_overflow-wrap': 'break-word',
	'--{&_th}_font-weight': 'var(--weight_semibold)',
	'--{&_th}_background-color': 'var(--color_surface)',
	'--{&_th}_white-space': 'nowrap',
	'--article-compact-cell_width': 'max-content',
	'--article-compact-cell_white-space': 'nowrap',
	'--{&_a}_color': 'var(--color_primary-text)',
	'--{&_a}_text-decoration-thickness': '1.5px',
	'--{&_a}_text-underline-offset': '3px',
	'--{&_img}_display': 'block',
	'--{&_img}_max-width': '100%',
	'--{&_img}_height': 'auto',
	'--{&_img}_margin': 'var(--space_prose-paragraph) 0 0',
	'--{&_img}_border-radius': 'var(--radius_md)',
	'--{&_img}_border': '1px solid var(--color_border)',

	// The lite player's poster is an `img` inside a 16:9 black stage. The
	// rule above would inset it with margin and `height: auto`, which paints
	// as a black strip along the top of docs `[!WATCH]` embeds.
	'--article-video-poster_display': 'block',
	'--article-video-poster_width': '100%',
	'--article-video-poster_max-width': 'none',
	'--article-video-poster_height': '100%',
	'--article-video-poster_margin': 0,
	'--article-video-poster_border': 'none',
	'--article-video-poster_border-radius': '0',
	'--article-video-poster_object-fit': 'cover',
	'--{&_p}_margin': 'var(--space_prose-paragraph) 0 0',
	'--{&_p}_max-width': '62ch',
	'--{&_p}_text-wrap': 'pretty',

	'--{&>p:first-child}_margin-top': 0,
	'--{&_p_strong}_color': 'var(--color_text)',
	'--{&_h2}_margin': 'var(--space_prose-heading) 0 0',
	'--{&_h2}_font-size': 'clamp(1.45rem, 2.6vw, 1.75rem)',
	'--{&_h2}_font-weight': 720,
	'--{&_h2}_letter-spacing': '-0.018em',
	'--{&_h2}_line-height': 1.15,
	'--article-heading_position': 'relative',
	'--article-heading_scroll-margin-top': '5.5rem',
	'--article-anchor-focus_opacity': 1,
	'--article-anchor-focus_color': 'var(--color_primary-text)',
	'--fine-pointer_article-anchor-hover_opacity': 1,
	'--fine-pointer_article-anchor-hover_color': 'var(--color_primary-text)',
	'--article-permalink_color': 'currentColor',
	'--article-permalink_text-decoration': 'none',

	// Stretch over the heading so clicking the text hits `#slug`
	// without wrapping heading children (which may themselves be links).
	'--article-permalink-overlay_content': '""',
	'--article-permalink-overlay_position': 'absolute',
	'--article-permalink-overlay_inset': '0',
	'--article-permalink-active_color': 'currentColor',
	'--article-permalink-active_text-decoration': 'none',
	'--article-permalink-active_outline': 'none',
	'--{&_a[data-heading-permalink]:focus-visible_[data-heading-anchor]}_box-shadow':
		'0 0 0 2px var(--color_primary-text)',
	'--{&_[data-heading-text]}_min-width': '0',
	'--{&_[data-heading-text]_a}_position': 'relative',
	'--{&_[data-heading-text]_a}_z-index': 1,

	// Hang the 44px control to the left of the heading so the text stays
	// aligned with the body; `flex-end` keeps the 16px icon close to it.
	'--article-anchor_position': 'absolute',
	'--article-anchor_right': '100%',
	'--article-anchor_top': '50%',
	'--article-anchor_transform': 'translateY(-50%)',
	'--article-anchor_display': 'inline-flex',
	'--article-anchor_align-items': 'center',
	'--article-anchor_justify-content': 'flex-end',
	'--article-anchor_width': '2.75rem',
	'--article-anchor_height': '2.75rem',
	'--article-anchor_margin-right': 0.6,
	'--article-anchor_color': 'var(--color_text-muted)',
	'--article-anchor_opacity': 0,
	'--article-anchor_border-radius': 'var(--radius_sm)',
	'--article-anchor_transition': 'opacity 120ms ease, color 120ms ease',
	'--article-anchor-icon_width': '1rem',
	'--article-anchor-icon_height': '1rem',
	'--{&_h2+p}_margin-top': 'var(--space_md)',
	'--{&_ul,&_ol}_margin': 'var(--space_prose-paragraph) 0 0',
	'--{&_ul,&_ol}_padding-left': 5,
	'--{&_ul,&_ol}_display': 'grid',
	'--{&_ul,&_ol}_gap': 2.4,

	// Grid items default to `min-width: auto` (min-content). Without this,
	// one long token in a list item blows the column out on a phone.
	'--{&_ul,&_ol}_min-width': '0',
	'--{&_li}_min-width': '0',
	'--{&_li}_padding-left': 'var(--space_xs)',
	'--{&_li}_text-wrap': 'pretty',
	'--{&_li}_overflow-wrap': 'anywhere',
	'--{&_li::marker}_color': 'var(--color_primary-text)',
	'--{&_li_strong}_color': 'var(--color_text)',

	// Quoted voices stay quiet: a hairline rule and muted ink, no green.
	'--{&_blockquote}_margin': 'var(--space_prose-block) 0 0',
	'--{&_blockquote}_padding': 0,
	'--{&_blockquote}_padding-left': 4.4,
	'--{&_blockquote}_border-left': '2px solid var(--color_border)',
	'--{&_blockquote}_color': 'var(--color_text-muted)',
	'--{&_blockquote_p:first-child}_margin-top': 0,
	'--{&_code}_font': '500 0.92em/1.2 ui-monospace, "SF Mono", Menlo, monospace',
	'--{&_code}_background-color': 'var(--color_surface)',
	'--{&_code}_border': '1px solid var(--color_border)',
	'--{&_code}_border-radius': '6px',
	'--{&_code}_padding': 'var(--space_inline-code)',

	// Inline code has to wrap, and the wrap has to affect min-content so
	// a grid `<li>` can shrink. `break-word` does not; `anywhere` does.
	// `& pre code` resets this so fenced blocks keep scrolling.
	'--{&_code}_overflow-wrap': 'anywhere',
	'--{&_pre}_margin': 'var(--space_prose-block) 0 0',
	'--{&_pre}_padding': 'var(--space_md) var(--space_prose-paragraph)',
	'--{&_pre}_background-color': 'var(--color_surface)',
	'--{&_pre}_border': '1px solid var(--color_border)',
	'--{&_pre}_border-radius': '10px',
	'--{&_pre}_overflow-x': 'auto',
	'--{&_pre_code}_font':
		'500 0.88em/1.55 ui-monospace, "SF Mono", Menlo, monospace',
	'--{&_pre_code}_background-color': 'transparent',
	'--{&_pre_code}_border': 'none',
	'--{&_pre_code}_border-radius': '0',
	'--{&_pre_code}_padding': 0,
	'--{&_pre_code}_white-space': 'pre',
	'--{&_pre_code}_overflow-wrap': 'normal',
})()
