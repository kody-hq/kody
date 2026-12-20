import { css, type TokenamiProperties } from '@tokenami/css'
import { stackCss } from '../components/layout.tsx'
import {
	closeDetails,
	closeDetailsOnLinkClick,
	useCloseOnNavigation,
} from '../components/close-on-navigation.ts'
import { SiteLink } from '../components/site-link.tsx'

import type { ReactNode, CSSProperties } from 'react'
import type { DocSummaryLoaderData } from '#universal/loader-data.ts'
import {
	docHref,
	docsCurrentPageLabel,
	findDocsNavNeighbors,
	resolveDocsNavSection,
	visibleDocsNav,
	type DocsNavSection,
} from '#universal/docs-nav.ts'
import { renderIcon } from '../components/icon.tsx'
import { routes } from '#universal/routes.ts'
import {
	colors,
	layoutMaxWidths,
	pageGutter,
	spacing,
	transitions,
} from '#universal/styles/tokens.ts'

/**
 * Two-column docs shell: a sticky sidebar with the whole reading order
 * (`#universal/docs-nav.ts`) and the article column. Below the tablet
 * breakpoint the sidebar collapses into a native `<details>` menu above the
 * article so the page needs no JS to browse.
 *
 * `current` is the doc slug being read, or `'connect'` on the provider
 * index. Sidebar labels are the short nav labels; page titles stay in the
 * article.
 */
export function renderDocsShell(input: {
	current: string
	children: ReactNode
	isAdmin?: boolean
}) {
	return <DocsShell {...input} />
}
function DocsShell(input: {
	current: string
	children: ReactNode
	isAdmin?: boolean
}) {
	const closeOnNavigation = useCloseOnNavigation(closeDetails)
	const { current, children } = input
	const isAdmin = input.isAdmin === true
	const currentSection = resolveDocsNavSection(current)
	return (
		<div data-docs-shell {...css(docsLayoutCss)}>
			<aside data-docs-nav {...css(docsSidebarCss)}>
				<nav aria-label="Docs" className={docsSidebarNavClass}>
					{renderDocsNavSections(current, currentSection, isAdmin)}
				</nav>
			</aside>
			<details
				{...css(docsMobileMenuCss)}
				ref={closeOnNavigation}
				onClickCapture={closeDetailsOnLinkClick}
			>
				<summary>
					{renderIcon('menu', { size: '1.05em' })}
					<span>Docs</span>
					<span {...css(docsMobileMenuCurrentCss)}>
						{docsCurrentPageLabel(current)}
					</span>
				</summary>
				<nav aria-label="Docs" className={docsSidebarNavClass}>
					{renderDocsNavSections(current, currentSection, isAdmin)}
				</nav>
			</details>
			<div {...css(docsMainCss)}>{children}</div>
		</div>
	)
}

function renderDocsNavSections(
	current: string,
	currentSection: DocsNavSection | null,
	isAdmin: boolean,
) {
	return visibleDocsNav(isAdmin).map((section) => (
		<section
			key={section.id}
			className={docsNavSectionClass}
			data-docs-admin-nav={section.adminOnly ? 'true' : undefined}
		>
			<h2>
				{section.id === 'providers' ? (
					<SiteLink
						preload="render"
						href={routes.docsConnect.href()}
						aria-current={current === 'connect' ? 'page' : undefined}
					>
						{section.label}
					</SiteLink>
				) : (
					section.label
				)}
			</h2>
			<ul>
				{section.items.map((item) => (
					<li key={item.slug}>
						<SiteLink
							preload="render"
							href={docHref(item.slug)}
							aria-current={item.slug === current ? 'page' : undefined}
							data-section-current={
								currentSection?.id === section.id ? 'true' : undefined
							}
						>
							{item.label}
						</SiteLink>
					</li>
				))}
			</ul>
		</section>
	))
}

/** Previous / next links in reading order for the foot of an article. */
export function renderDocsPager(slug: string, isAdmin = false) {
	const { prev, next } = findDocsNavNeighbors(slug, { includeAdmin: isAdmin })
	if (!prev && !next) return null
	return (
		<nav aria-label="Docs order" {...css(docsPagerCss)}>
			{prev ? (
				<SiteLink
					preload="render"
					href={docHref(prev.slug)}
					{...css(docsPagerLinkCss)}
				>
					<span>Previous</span>
					<strong>{prev.label}</strong>
				</SiteLink>
			) : null}
			{next ? (
				<SiteLink
					preload="render"
					href={docHref(next.slug)}
					{...css(docsPagerNextLinkCss)}
				>
					<span>Next</span>
					<strong>{next.label}</strong>
				</SiteLink>
			) : null}
		</nav>
	)
}

export function formatLastVerified(lastVerified: string): string {
	const [year, month] = lastVerified.split('-')
	const monthIndex = Number(month) - 1
	const monthNames = [
		'January',
		'February',
		'March',
		'April',
		'May',
		'June',
		'July',
		'August',
		'September',
		'October',
		'November',
		'December',
	]
	const name = monthNames[monthIndex]
	if (!name || !year) return lastVerified
	return `${name} ${year}`
}

export function renderDocListItem(doc: DocSummaryLoaderData, index: number) {
	return (
		<li
			key={doc.slug}
			data-rise
			style={{ '--rise': String(index + 2) } as CSSProperties}
		>
			<SiteLink
				preload="render"
				href={docHref(doc.slug)}
				{...css(docListLinkCss)}
			>
				<strong>{doc.title}</strong>
				{doc.lastVerified ? (
					<span {...css(docListMetaCss)}>
						Verified {formatLastVerified(doc.lastVerified)}
					</span>
				) : null}
				<span {...css(docListSummaryCss)}>{doc.summary}</span>
			</SiteLink>
		</li>
	)
}

const sidebarWidth = '15.5rem'
/** Hang so nav-link pills sit left of the section heading text. */
const docsNavLinkHang = 'var(---docs-nav-link-hang)'
/**
 * Global `:focus-visible` is 2.5px outline + 3px offset. `overflow-y: auto`
 * on the sidebar computes overflow-x to auto, which would clip that ring and
 * the hanging pills. Keep this much extra padding on the scroller.
 */
const docsNavFocusGutter = '8px'
const docsNavScrollerInset = `calc(${docsNavLinkHang} + ${docsNavFocusGutter})`

const docsLayoutCss = {
	'---docs-nav-link-hang': '0.6rem',
	'--display': 'grid',
	'--grid-template-columns': `${sidebarWidth} minmax(0, 1fr)`,
	'--column-gap': `clamp(${spacing.xl}, 4vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	'--align-items': 'start',
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--padding-inline': pageGutter,

	// Clicked sidebar links would otherwise become the scroll anchor; replacing
	// the article then fights scroll restoration and the rail/content bump.
	'--overflow-anchor': 'none',
	'--tablet_display': 'block',
} satisfies TokenamiProperties

const docsSidebarCss = {
	'--position': 'sticky',

	// The sticky site header is ~4rem tall; keep the sidebar just under it.
	'--top': '4.5rem',
	'--max-height': 'calc(100vh - 5.5rem)',
	'--overflow-y': 'auto',
	'--overflow-anchor': 'none',
	'--padding-block': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) ${spacing.xl}`,
	'--padding-left': docsNavScrollerInset,
	'--padding-right': spacing.sm,
	'--border-right': `1px solid ${colors.border}`,
	'--scrollbar-width': 'thin',

	// Lift out of `<main>` / `page` if a view transition still starts.
	// Intra-docs clicks skip VT; leaving docs fades this name (styles.css).
	'--tablet_display': 'none',
} satisfies TokenamiProperties

const [docsSidebarNavClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_lg)',
	'--font-size': '0.92rem',
})()

const [docsNavSectionClass] = css.compose({
	'--{&_h2}_margin': '0 0 var(--space_sm)',
	'--{&_h2}_font-size': '0.74rem',
	'--{&_h2}_font-weight': 700,
	'--{&_h2}_letter-spacing': '0.08em',
	'--{&_h2}_text-transform': 'uppercase',
	'--{&_h2}_color': 'var(--color_text-muted)',
	'--{&_h2_a}_color': 'currentColor',
	'--{&_h2_a}_text-decoration': 'none',
	'--{&_h2_a[aria-current="page"]}_color': 'var(--color_primary-text)',
	'--{&:has(a[data-section-current])_h2}_color': 'var(--color_text)',
	'--{&_ul}_list-style': 'none',
	'--{&_ul}_margin': 0,
	'--{&_ul}_padding': 0,
	'--{&_ul}_display': 'grid',
	'--{&_ul}_gap': '0.1rem',
	'--{&_li_a}_display': 'block',
	'--{&_li_a}_padding': 'var(--space_xs) var(---docs-nav-link-hang)',
	'--{&_li_a}_margin-left': 'calc(-1 * var(---docs-nav-link-hang))',
	'--{&_li_a}_border-radius': '0.45rem',
	'--{&_li_a}_color': 'var(--color_text-muted)',
	'--{&_li_a}_text-decoration': 'none',
	'--{&_li_a}_line-height': 1.35,

	// Same weight for every item so the active highlight cannot reflow
	// the rail when aria-current moves.
	'--{&_li_a}_font-weight': 650,
	'--{&_li_a}_overflow-anchor': 'none',
	'--{&_li_a}_transition':
		'color var(--transition_fast), background var(--transition_fast)',
	'--{&_li_a[aria-current="page"]}_color': 'var(--color_primary-text)',
	'--{&_li_a[aria-current="page"]}_background': 'var(--color_primary-softest)',
	'--fine-pointer_{&_li_a:hover}_color': 'var(--color_text)',
	'--fine-pointer_{&_li_a:hover}_background': 'var(--color_primary-softest)',
})()

const docsMobileMenuCss = {
	'--display': 'none',
	'--position': 'relative',
	'--margin': `clamp(${spacing.lg}, 4vw, ${spacing.xl}) 0 0`,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '0.75rem',
	'--background': colors.surface,
	'--{&>summary}_display': 'flex',
	'--{&>summary}_align-items': 'center',
	'--{&>summary}_gap': spacing.sm,
	'--{&>summary}_min-height': '44px',
	'--{&>summary}_padding': `${spacing.sm} ${spacing.md}`,
	'--{&>summary}_cursor': 'pointer',
	'--{&>summary}_font-weight': 650,
	'--{&>summary}_color': colors.text,
	'--{&>summary}_list-style': 'none',
	'--{&>summary::-webkit-details-marker}_display': 'none',
	'--{&>summary::marker}_content': '""',
	'--{&>summary_[data-icon]}_flex': 'none',
	'--{&>summary_[data-icon]}_color': colors.textMuted,
	'--overflow': 'visible',
	'--{&>nav}_position': 'absolute',
	'--{&>nav}_top': '100%',
	'--{&>nav}_inset-inline': '0',
	'--{&>nav}_z-index': 1,
	'--{&>nav}_max-height': '65dvh',
	'--{&>nav}_overflow-y': 'auto',
	'--{&>nav}_border': `1px solid ${colors.border}`,
	'--{&>nav}_border-radius': '0.75rem',
	'--{&>nav}_background': colors.surface,
	'--{&>nav}_padding-block': `${spacing.sm} ${spacing.sm}`,
	'--{&>nav}_padding-right': spacing.sm,
	'--{&>nav}_padding-left': docsNavScrollerInset,
	'--{&>nav_h2_a}_display': 'inline-flex',
	'--{&>nav_h2_a}_align-items': 'center',
	'--{&>nav_h2_a}_min-height': '44px',
	'--{&>nav_li_a}_display': 'flex',
	'--{&>nav_li_a}_align-items': 'center',
	'--{&>nav_li_a}_min-height': '44px',
	'--{&>nav_li_a}_padding-block': spacing.sm,
	'--tablet_display': 'block',
} satisfies TokenamiProperties

const docsMobileMenuCurrentCss = {
	'--color': colors.textMuted,
	'--font-weight': 500,
	'--font-size': '0.9rem',
} satisfies TokenamiProperties

const docsMainCss = {
	'--min-width': '0',
	'--overflow-anchor': 'none',
} satisfies TokenamiProperties

const docsPagerCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'space-between',
	'--gap': spacing.md,
	'--margin-top': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	'--mobile_flex-direction': 'column',
} satisfies TokenamiProperties

const docsPagerLinkCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': `${spacing.md} ${spacing.md}`,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '0.75rem',
	'--text-decoration': 'none',
	'--color': colors.text,
	'--transition': `border-color ${transitions.fast}`,
	'--{&_span}_font-size': '0.78rem',
	'--{&_span}_letter-spacing': '0.06em',
	'--{&_span}_text-transform': 'uppercase',
	'--{&_span}_color': colors.textMuted,
	'--{&_strong}_font-weight': 650,
	'--{&_strong}_color': colors.primaryText,
	'--fine-pointer_hover_border-color': colors.primary,
} satisfies TokenamiProperties

const docsPagerNextLinkCss = css(docsPagerLinkCss, {
	'--margin-inline-start': 'auto',
	'--text-align': 'right',
	'--mobile_margin-inline-start': 0,
	'--mobile_text-align': 'left',
}).style

export const docListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--{&_li+li}_border-top': `1px solid ${colors.border}`,
} satisfies TokenamiProperties

const docListLinkCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': `${spacing.md} 0`,
	'--text-decoration': 'none',
	'--color': 'currentColor',
	'--{&_strong}_font-size': '1.08rem',
	'--{&_strong}_font-weight': 700,
	'--{&_strong}_letter-spacing': '-0.012em',
	'--{&_strong}_transition': `color ${transitions.fast}`,
	'--fine-pointer_{&:hover_strong}_color': colors.primaryText,
} satisfies TokenamiProperties

const docListMetaCss = {
	'--margin-left': spacing.sm,
	'--color': colors.textMuted,
	'--font-size': '0.82rem',
} satisfies TokenamiProperties

const docListSummaryCss = {
	'--display': 'block',
	'--color': colors.textMuted,
	'--font-size': '0.95rem',
	'--line-height': 1.5,
	'--max-width': '62ch',
} satisfies TokenamiProperties

export const docsGroupCss = stackCss('sm')

export const docsGroupHeadingCss = {
	'--margin': 0,
	'--font-size': '1.05rem',
	'--font-weight': 720,
	'--letter-spacing': '0.04em',
	'--text-transform': 'uppercase',
	'--color': colors.textMuted,
} satisfies TokenamiProperties
