/** @jsxImportSource @emotion/react */
import { tokenami, tokenamiProps } from '../components/tokenami.ts'
import { Button } from '../components/button.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { parseCommunityListingCategory } from '#universal/community-categories.ts'
import type { CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { CommunityIndexLoaderData } from '#universal/loader-data.ts'
import { landingArtAttrs } from '../public-assets.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import {
	layoutMaxWidths,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'
import { EntityExplainer, resolveEntityExplainer } from './entity-explainer.tsx'
import { CommunityListingsContent } from '../components/community-listings-content.tsx'
import { CommunityInstallOrgSelect } from '../components/community-install-org-select.tsx'
import { useCommunityInstallOrg } from '../use-community-install-org.ts'
export function CommunityRoute({ data }: { data: CommunityIndexLoaderData }) {
	const { actorKey, pageLocation } = useMatchedPageScope()
	const params = new URLSearchParams(pageLocation.searchStr)
	const searchQuery = params.get('q')?.trim() ?? ''
	const sort = params.get('sort') === 'newest' ? 'newest' : 'best'
	const category = parseCommunityListingCategory(params.get('category'))
	const [draft, setDraft] = useState(searchQuery)
	const [previousQuery, setPreviousQuery] = useState(searchQuery)
	const [installOrgOpen, setInstallOrgOpen] = useState(false)
	if (previousQuery !== searchQuery) {
		setPreviousQuery(searchQuery)
		setDraft(searchQuery)
	}
	const explainer = resolveEntityExplainer('community')
	const navigate = useNavigate()
	// Read the org from the URL, not `data`, which can lag a picker switch.
	const {
		org: installOrg,
		picker: installOrgPicker,
		pickerPending,
		pickerError,
	} = useCommunityInstallOrg(actorKey != null, installOrgOpen)
	return (
		<section {...tokenami(communityPageCss)}>
			<header {...tokenami(communityHeadCss)}>
				<div>
					<div {...tokenami(communityTitleRowCss)}>
						<h1
							data-rise
							{...tokenamiProps(headTitleCss, {
								style: { '--rise': '0' } as CSSProperties,
							})}
						>
							Take what others
							<br />
							built. <em>Make it yours.</em>
						</h1>
						{explainer ? <EntityExplainer copy={explainer} /> : null}
					</div>
					<p
						data-rise
						{...tokenamiProps(headSubCss, {
							style: { '--rise': '1' } as CSSProperties,
						})}
					>
						Browse packages shared by Kody users. Fork with your agent and adapt
						them to your goals.
					</p>
					<form
						data-rise
						data-focus-container
						role="search"
						method="get"
						action={routes.community.href()}
						onSubmit={(event) => {
							event.preventDefault()
							const values = new FormData(event.currentTarget)
							const query = new URLSearchParams()
							for (const [key, value] of values)
								if (typeof value === 'string') query.append(key, value)
							void navigate({ to: `/community?${query}`, resetScroll: false })
						}}
						{...tokenamiProps(searchPillCss, {
							style: { '--rise': '2' } as CSSProperties,
						})}
					>
						<label htmlFor="pkg-q" css={visuallyHiddenCss}>
							Search public packages
						</label>
						{/* oxlint-disable-next-line kody-custom/no-raw-form-control -- borderless input inside the search pill */}
						<input
							id="pkg-q"
							type="search"
							name="q"
							value={draft}
							onChange={(event) => setDraft(event.currentTarget.value)}
							placeholder="Search by name, description, or tags"
							{...tokenami(searchInputCss)}
						/>
						{sort === 'newest' ? (
							<input type="hidden" name="sort" value="newest" />
						) : null}
						{category ? (
							<input type="hidden" name="category" value={category} />
						) : null}
						{installOrg ? (
							<input type="hidden" name="org" value={installOrg} />
						) : null}
						<Button type="submit" variant="primary" css={searchButtonCss}>
							Search
						</Button>
					</form>
					{actorKey != null ? (
						<div
							data-rise
							{...tokenamiProps(installOrgRowCss, {
								style: { '--rise': '3' } as CSSProperties,
							})}
						>
							<Button
								type="button"
								variant="secondary"
								aria-expanded={installOrgOpen}
								onClick={() => setInstallOrgOpen(!installOrgOpen)}
							>
								{installOrgOpen
									? 'Close workspace picker'
									: 'Choose fork workspace'}
							</Button>
							{installOrgOpen ? (
								pickerError ? (
									<span role="alert">Could not load workspaces.</span>
								) : pickerPending ? (
									<span role="status">Loading workspaces…</span>
								) : installOrgPicker ? (
									<CommunityInstallOrgSelect picker={installOrgPicker} />
								) : (
									<span role="status">No other fork workspaces available.</span>
								)
							) : null}
						</div>
					) : null}
				</div>
				<img
					data-rise
					{...landingArtAttrs('kody-community-packages')}
					width={480}
					height={480}
					alt="Kody handing a wrapped package across a counter of neatly sorted parcels"
					{...tokenamiProps(communityArtCss, {
						style: { '--rise': '2' } as CSSProperties,
					})}
				/>
			</header>

			<CommunityListingsContent {...data} />

			<div {...tokenami(communityCloseCss)}>
				<p>
					Built something useful? Ask your agent to publish it back. Every fork
					keeps its own history, and ratings come only from people who actually
					ran it.
				</p>
				<Button href={routes.onboarding.href()} variant="secondary">
					Connect your agent
				</Button>
			</div>
		</section>
	)
}

const installOrgRowCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--spacing_sm)',
	'--margin-top': 'var(--spacing_md)',
} as const

/* The route owns its gutters — the app shell leaves redesigned marketing
   paths unpadded. */
const communityPageCss = {
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--width': '100%',
	'--box-sizing': 'border-box',
	'--padding': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} as const

/* Split head: browse pages earn Kody at their side, not overhead. The
   shirt-pattern whisper drifts toward the mascot. */
const communityHeadCss = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) clamp(150px, 22vw, 230px)',
	'--gap': `clamp(${spacing.lg}, 4vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	'--align-items': 'center',
	'--position': 'relative',
	// See `pageHeadCss`: the fabric is a backdrop, so it paints under the head.
	'--isolation': 'isolate',
	'--before_content': '""',
	'--before_position': 'absolute',
	'--before_z-index': '-1',
	'--before_inset': '-55% -14% -35%',
	'--before_background': `radial-gradient(ellipse 40% 65% at 82% 45%, oklch(from ${colors.text} l c h / 0.055), transparent 72%)`,
	'--before_mask-image': 'var(--kody-pattern)',
	'--before_mask-position': 'center',
	'--before_mask-size': '340px',
	'--before_mask-repeat': 'repeat',
	'--before_-webkit-mask-image': 'var(--kody-pattern)',
	'--before_-webkit-mask-position': 'center',
	'--before_-webkit-mask-size': '340px',
	'--before_-webkit-mask-repeat': 'repeat',
	'--before_pointer-events': 'none',
	'--community_grid-template-columns': '1fr',
	'--community_text-align': 'center',
} as const

const communityTitleRowCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--spacing_xs)',
	'--min-width': '0',
	'--community_justify-content': 'center',
} as const

const headTitleCss = {
	'--margin': '0',
	'--font-size': 'clamp(2.4rem, 5vw, 3.4rem)',
	'--font-weight': '760',
	'--letter-spacing': '-0.028em',
	'--line-height': '1.04',
	'--emphasis_font-style': 'normal',
	'--emphasis_color': 'var(--color_primaryText)',
} as const

const headSubCss = {
	'--margin': `${spacing.md} 0 0`,
	'--color': 'var(--color_textMuted)',
	'--font-size': '1.08rem',
	'--max-width': '46ch',
	'--text-wrap': 'balance',
	'--community_margin-inline': 'auto',
} as const

/* Search: connected-pill grammar, one field + one verb. */
const searchPillCss = {
	'--margin-top': 'var(--spacing_xl)',
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--align-items': 'stretch',
	'--width': 'min(100%, 34rem)',
	'--background-color': 'var(--color_surface)',
	'--border': `1.5px solid ${colors.border}`,
	'--border-radius': '999px',
	'--padding': 'var(--spacing_xs)',
	'--transition': `border-color 160ms ${transitions.easeOut}, box-shadow 160ms ${transitions.easeOut}`,
	'--focus-within_border-color': 'var(--color_primary)',
	'--focus-within_box-shadow': `0 0 0 3px oklch(from ${colors.primary} l c h / 0.25)`,
	'--community_margin-inline': 'auto',
} as const

const searchInputCss = {
	'--font': `400 1rem/1.2 ${typography.fontFamilyBody}`,
	'--color': 'var(--color_text)',
	'--background-color': 'transparent',
	'--border': 'none',
	'--border-radius': '999px',
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--min-width': '0',
	'--placeholder_color': 'var(--color_textMuted)',
	'--placeholder_opacity': '1',
	'--focus_outline': 'none',
	'--search-cancel_-webkit-appearance': 'none',
} as const

/*
 * Touch pointers grow the button to the coarse height, so its squircle corners
 * reach into the pill's curved end. A full pill radius keeps it concentric.
 */
const searchButtonCss = {
	'@media (any-pointer: coarse)': {
		borderRadius: '999px',
		'@supports (corner-shape: squircle)': {
			borderRadius: '999px',
			cornerShape: 'round',
		},
	},
} satisfies CSSObject

const communityArtCss = {
	'--width': '100%',
	'--height': 'auto',
	'--community_width': 'min(52%, 210px)',
	'--community_margin-inline': 'auto',
	'--community_order': '-1',
} as const

/* Publish close: the community runs on forks coming back. */
const communityCloseCss = {
	'--margin-top': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.lg}))`,
	'--padding-top': `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'--border-top': `1px solid ${colors.border}`,
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--spacing_md)',
	'--flex-wrap': 'wrap',
	'--child-paragraph_flex': '1',
	'--child-paragraph_min-width': '0',
	'--child-paragraph_margin': '0',
	'--child-paragraph_color': 'var(--color_textMuted)',
	'--child-paragraph_font-size': '0.98rem',
} as const
