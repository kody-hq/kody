import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { parseCommunityListingCategory } from '#universal/community-categories.ts'

import { useState, type CSSProperties } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { CommunityIndexLoaderData } from '#universal/loader-data.ts'
import { landingArtAttrs } from '../public-assets.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	layoutMaxWidths,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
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
		<section {...css(communityPageCss)}>
			<header className={communityHeadClass}>
				<div>
					<div {...css(communityTitleRowCss)}>
						<h1
							data-rise
							{...css(headTitleCss, { '--rise': '0' } as CSSProperties)}
						>
							Take what others
							<br />
							built. <em>Make it yours.</em>
						</h1>
						{explainer ? <EntityExplainer copy={explainer} /> : null}
					</div>
					<p data-rise {...css(headSubCss, { '--rise': '1' } as CSSProperties)}>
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
						{...css(searchPillCss, { '--rise': '2' } as CSSProperties)}
					>
						<label htmlFor="pkg-q" {...css(visuallyHiddenCss)}>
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
							{...css(searchInputCss)}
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
						<Button type="submit" variant="primary" {...css(searchButtonCss)}>
							Search
						</Button>
					</form>
					{actorKey != null ? (
						<div
							data-rise
							{...css(installOrgRowCss, { '--rise': '3' } as CSSProperties)}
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
					{...css(communityArtCss, { '--rise': '2' } as CSSProperties)}
				/>
			</header>

			<CommunityListingsContent {...data} />

			<div {...css(communityCloseCss)}>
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
	'--gap': spacing.sm,
	'--margin-top': spacing.md,
} satisfies TokenamiProperties

/* The route owns its gutters — the app shell leaves redesigned marketing
   paths unpadded. */
const communityPageCss = {
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--width': '100%',
	'--box-sizing': 'border-box',
	'--padding': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies TokenamiProperties

/* Split head: browse pages earn Kody at their side, not overhead. The
   shirt-pattern whisper drifts toward the mascot. */
const [communityHeadClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) clamp(150px, 22vw, 230px)',
	'--gap':
		'clamp(var(--space_lg), 4vw, calc(var(--space_2xl) + var(--space_sm)))',
	'--align-items': 'center',
	'--position': 'relative',
	// See `pageHeadCss`: the fabric is a backdrop, so it paints under the head.
	'--isolation': 'isolate',
	'--before_content': '""',
	'--before_position': 'absolute',
	'--before_z-index': -1,
	'--before_inset': '-55% -14% -35%',
	'--before_background':
		'radial-gradient(ellipse 40% 65% at 82% 45%, oklch(from var(--color_text) l c h / 0.055), transparent 72%)',
	'--before_mask-image': 'var(--kody-pattern)',
	'--before_mask-position': 'center',
	'--before_mask-size': '340px',
	'--before_mask-repeat': 'repeat',
	'--before_pointer-events': 'none',
	'--max-720_grid-template-columns': '1fr',
	'--max-720_text-align': 'center',
})()

const communityTitleRowCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.xs,
	'--min-width': '0',
	'--max-720_justify-content': 'center',
} satisfies TokenamiProperties

const headTitleCss = {
	'--margin': 0,
	'--font-size': 'clamp(2.4rem, 5vw, 3.4rem)',
	'--font-weight': 760,
	'--letter-spacing': '-0.028em',
	'--line-height': 1.04,
	'--{&_em}_font-style': 'normal',
	'--{&_em}_color': colors.primaryText,
} satisfies TokenamiProperties

const headSubCss = {
	'--margin': `${spacing.md} 0 0`,
	'--color': colors.textMuted,
	'--font-size': '1.08rem',
	'--max-width': '46ch',
	'--text-wrap': 'balance',
	'--max-720_margin-inline': 'auto',
} satisfies TokenamiProperties

/* Search: connected-pill grammar, one field + one verb. */
const searchPillCss = {
	'--margin-top': spacing.xl,
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--align-items': 'stretch',
	'--width': 'min(100%, 34rem)',
	'--background-color': colors.surface,
	'--border': `1.5px solid ${colors.border}`,
	'--border-radius': '999px',
	'--padding': spacing.xs,
	'--transition': `border-color 160ms ${transitions.easeOut}, box-shadow 160ms ${transitions.easeOut}`,
	'--focus-within_border-color': colors.primary,
	'--focus-within_box-shadow': `0 0 0 3px oklch(from ${colors.primary} l c h / 0.25)`,
	'--max-720_margin-inline': 'auto',
} satisfies TokenamiProperties

const searchInputCss = {
	'--font': `400 1rem/1.2 ${typography.fontFamilyBody}`,
	'--color': colors.text,
	'--background-color': 'transparent',
	'--border': 'none',
	'--border-radius': '999px',
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--min-width': '0',
	'--placeholder_color': colors.textMuted,
	'--placeholder_opacity': 1,
	'--focus_outline': 'none',
	'--{&::-webkit-search-cancel-button}_appearance': 'none',
} satisfies TokenamiProperties

/*
 * Touch pointers grow the button to the coarse height, so its squircle corners
 * reach into the pill's curved end. A full pill radius keeps it concentric.
 */
const searchButtonCss = {
	'--touch_border-radius': '999px',
	'--touch_touch-squircle_border-radius': '999px',
	'--touch_touch-squircle_corner-shape': 'round',
} satisfies TokenamiProperties

const communityArtCss = {
	'--width': '100%',
	'--height': 'auto',
	'--max-720_width': 'min(52%, 210px)',
	'--max-720_margin-inline': 'auto',
	'--max-720_order': -1,
} satisfies TokenamiProperties

/* Publish close: the community runs on forks coming back. */
const communityCloseCss = {
	'--margin-top': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.lg}))`,
	'--padding-top': `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'--border-top': `1px solid ${colors.border}`,
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.md,
	'--flex-wrap': 'wrap',
	'--{&>p}_flex': 1,
	'--{&>p}_min-width': '0',
	'--{&>p}_margin': 0,
	'--{&>p}_color': colors.textMuted,
	'--{&>p}_font-size': '0.98rem',
} satisfies TokenamiProperties
