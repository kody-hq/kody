/** @jsxImportSource @emotion/react */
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
	const emptyCatalog =
		data.listings.length === 0 && !searchQuery && category == null
	const navigate = useNavigate()
	// Read the org from the URL, not `data`, which can lag a picker switch.
	const {
		org: installOrg,
		picker: installOrgPicker,
		pickerPending,
		pickerError,
	} = useCommunityInstallOrg(actorKey != null, installOrgOpen)
	return (
		<section css={communityPageCss}>
			<header css={communityHeadCss}>
				<div>
					<div css={communityTitleRowCss}>
						<h1
							data-rise
							style={{ '--rise': '0' } as CSSProperties}
							css={headTitleCss}
						>
							Take what others
							<br />
							built. <em>Make it yours.</em>
						</h1>
						{explainer ? <EntityExplainer copy={explainer} /> : null}
					</div>
					<p
						data-rise
						style={{ '--rise': '1' } as CSSProperties}
						css={headSubCss}
					>
						Browse packages shared by Kody users. Fork with your agent and adapt
						them to your goals.
					</p>
					<form
						data-rise
						data-focus-container
						style={{ '--rise': '2' } as CSSProperties}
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
						css={searchPillCss}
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
							css={searchInputCss}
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
							style={{ '--rise': '3' } as CSSProperties}
							css={installOrgRowCss}
						>
							<Button
								type="button"
								variant="secondary"
								size="sm"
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
					style={{ '--rise': '2' } as CSSProperties}
					{...landingArtAttrs('kody-community-packages')}
					width={480}
					height={480}
					alt="Kody handing a wrapped package across a counter of neatly sorted parcels"
					css={communityArtCss}
				/>
			</header>

			<CommunityListingsContent {...data} installOrg={installOrg} />

			{/* An empty shelf already asks for the first package. */}
			{emptyCatalog ? null : (
				<div css={communityCloseCss}>
					<p>
						Built something useful? Ask your agent to publish it back. Every
						fork keeps its own history, and ratings come only from people who
						actually ran it.
					</p>
					<Button href={routes.onboarding.href()} variant="secondary">
						Connect your agent
					</Button>
				</div>
			)}
		</section>
	)
}

const installOrgRowCss = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	gap: spacing.sm,
	marginTop: spacing.md,
	// The head centers below 720px; keep the picker with it.
	'@media (max-width: 720px)': { justifyContent: 'center' },
} satisfies CSSObject

/* The route owns its gutters — the app shell leaves redesigned marketing
   paths unpadded. */
const communityPageCss = {
	maxWidth: layoutMaxWidths.extended,
	marginInline: 'auto',
	width: '100%',
	boxSizing: 'border-box' as const,
	padding: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies CSSObject

/* Split head: browse pages earn Kody at their side, not overhead. The
   shirt-pattern whisper drifts toward the mascot. */
const communityHeadCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) clamp(150px, 22vw, 230px)',
	gap: `clamp(${spacing.lg}, 4vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	alignItems: 'center',
	position: 'relative' as const,
	// See `pageHeadCss`: the fabric is a backdrop, so it paints under the head.
	isolation: 'isolate' as const,
	'&::before': {
		content: '""',
		position: 'absolute' as const,
		zIndex: -1,
		inset: '-55% -14% -35%',
		background: `radial-gradient(ellipse 40% 65% at 82% 45%, oklch(from ${colors.text} l c h / 0.055), transparent 72%)`,
		maskImage: 'var(--kody-pattern)',
		maskPosition: 'center',
		maskSize: '340px',
		maskRepeat: 'repeat',
		WebkitMaskImage: 'var(--kody-pattern)',
		WebkitMaskPosition: 'center',
		WebkitMaskSize: '340px',
		WebkitMaskRepeat: 'repeat',
		pointerEvents: 'none' as const,
	},
	'@media (max-width: 720px)': {
		gridTemplateColumns: '1fr',
		textAlign: 'center' as const,
	},
} satisfies CSSObject

const communityTitleRowCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.xs,
	minWidth: 0,
	'@media (max-width: 720px)': {
		// The centered headline wraps to full width here, so an explainer
		// beside it floats off at the right edge. Set it under the headline.
		flexDirection: 'column',
		gap: spacing.sm,
	},
} satisfies CSSObject

const headTitleCss = {
	margin: 0,
	fontSize: 'clamp(2.4rem, 5vw, 3.4rem)',
	fontWeight: 760,
	letterSpacing: '-0.028em',
	lineHeight: 1.04,
	'& em': {
		fontStyle: 'normal',
		color: colors.primaryText,
	},
} satisfies CSSObject

const headSubCss = {
	margin: `${spacing.md} 0 0`,
	color: colors.textMuted,
	fontSize: '1.08rem',
	maxWidth: '46ch',
	textWrap: 'balance' as const,
	'@media (max-width: 720px)': {
		marginInline: 'auto',
	},
} satisfies CSSObject

/* Search: connected-pill grammar, one field + one verb. */
const searchPillCss = {
	marginTop: spacing.xl,
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto',
	alignItems: 'stretch',
	width: 'min(100%, 34rem)',
	backgroundColor: colors.surface,
	border: `1.5px solid ${colors.border}`,
	borderRadius: '999px',
	padding: spacing.xs,
	transition: `border-color 160ms ${transitions.easeOut}, box-shadow 160ms ${transitions.easeOut}`,
	'&:focus-within': {
		borderColor: colors.primary,
		boxShadow: `0 0 0 3px oklch(from ${colors.primary} l c h / 0.25)`,
	},
	'@media (max-width: 720px)': {
		marginInline: 'auto',
	},
} satisfies CSSObject

const searchInputCss = {
	font: `400 1rem/1.2 ${typography.fontFamilyBody}`,
	color: colors.text,
	backgroundColor: 'transparent',
	border: 'none',
	borderRadius: '999px',
	padding: `${spacing.sm} ${spacing.md}`,
	minWidth: 0,
	// On a phone the placeholder is longer than the field. End it with an
	// ellipsis instead of cutting it mid-letter at the Search button.
	'&:placeholder-shown': { textOverflow: 'ellipsis' },
	'&::placeholder': { color: colors.textMuted, opacity: 1 },
	'&:focus': { outline: 'none' },
	'&::-webkit-search-cancel-button': { WebkitAppearance: 'none' },
} satisfies CSSObject

/*
 * Touch pointers grow the button to the coarse height, so its corners reach
 * into the pill's curved end. A full pill radius keeps it concentric.
 */
const searchButtonCss = {
	'@media (any-pointer: coarse)': {
		borderRadius: '999px',
	},
} satisfies CSSObject

const communityArtCss = {
	width: '100%',
	height: 'auto',
	'@media (max-width: 720px)': {
		width: 'min(52%, 210px)',
		marginInline: 'auto',
		order: -1,
	},
} satisfies CSSObject

/* Publish close: the community runs on forks coming back. */
const communityCloseCss = {
	marginTop: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.lg}))`,
	paddingTop: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	borderTop: `1px solid ${colors.border}`,
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	flexWrap: 'wrap' as const,
	'& > p': {
		flex: 1,
		minWidth: 0,
		margin: 0,
		color: colors.textMuted,
		fontSize: '0.98rem',
	},
} satisfies CSSObject
