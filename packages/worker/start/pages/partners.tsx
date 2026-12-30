/** @jsxImportSource @emotion/react */
import { Global, type CSSObject } from '@emotion/react'
import { useMutation } from '@tanstack/react-query'
import { useCallback } from 'react'
import {
	honeypotFieldName,
	readPublicFormProtection,
	renderTurnstileWidgets,
	resetTurnstileWidgets,
	turnstileResponseFieldName,
	turnstileWidgetClassName,
} from '#client/public-form-protection.ts'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { submitPartnerApplication } from '#start/server/partners'
import { kodyLogoOutlinedSvgMarkup } from '../brand/kody-logo.ts'
import { SiteLink } from '../components/site-link.tsx'
import { Button } from '../components/button.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import { Inline } from '../components/layout.tsx'
import { Field } from '../components/field.tsx'
import { Input, Select, Textarea } from '../components/input.tsx'
import { Alert } from '../components/alert.tsx'
import { publicAsset } from '../public-assets.ts'

import {
	AirMailStamp,
	PaperPlane,
	QuoteToBooking,
	RollingHills,
} from './partner-illustrations.tsx'

const pageCss: CSSObject = {
	'--sky': '#b6e1fd',
	'--paper': '#fffdf7',
	'--ink': '#182f46',
	'--accent': '#fb632e',
	'--hill-far': '#a9d6da',
	'--hill-mid': '#69b1ae',
	'--hill-near': '#276e72',
	background: 'linear-gradient(var(--paper) 78%,var(--sky))',
	overflowX: 'clip',
	color: 'var(--ink)',
	font: '500 17px/1.55 var(--font-body)',
	'& h1, & h2, & h3, & p': { margin: 0, color: 'inherit' },
	'& h1, & h2, & h3': {
		fontFamily: 'var(--font-display)',
		lineHeight: 1.04,
		letterSpacing: '-.03em',
		fontWeight: 800,
	},
	'& h2': { fontSize: 'clamp(32px,3.4vw,46px)' },
	'& h3': { fontSize: 25, marginBottom: 'var(--spacing-sm)' },
	'& a:focus-visible': { outline: '3px solid currentColor', outlineOffset: 5 },
	'@media (prefers-color-scheme: dark)': {
		'--hill-far': '#346080',
		'--hill-mid': '#234766',
		'--hill-near': '#102539',
		'--sky': '#194977',
		'--paper': '#0e1c2c',
		'--ink': '#f5f8ff',
		'--accent': '#ff8953',
		'& img': { opacity: 0.24 },
	},
}
const heroCss: CSSObject = {
	position: 'relative',
	isolation: 'isolate',
	overflow: 'hidden',
	background: 'linear-gradient(var(--sky),var(--paper) 96%)',
	'& img': {
		position: 'absolute',
		zIndex: -1,
		width: 'min(39vw,560px)',
		height: 'auto',
		top: '14%',
		maskImage: 'linear-gradient(black 55%,transparent 94%)',
	},
	'& img:first-of-type': { left: '-6%', top: '26%' },
	'& img:last-of-type': { right: '-6%', transform: 'scaleX(-1)' },
	'& header': {
		display: 'flex',
		justifyContent: 'space-between',
		alignItems: 'center',
		padding: 'clamp(var(--spacing-md),3vw,var(--spacing-2xl)) 5vw',
	},
	'& header svg': { display: 'block', width: 116, height: 'auto' },
	'& header a': { color: 'inherit', fontWeight: 700, textDecoration: 'none' },
	'& header a:hover': { textDecoration: 'underline' },
	'& h1': {
		fontSize: 'clamp(40px,10.4vw,148px)',
		letterSpacing: '-.035em',
		lineHeight: 1,
	},
	'& h1 span': {
		display: 'block',
		fontSize: '.54em',
		letterSpacing: '-.035em',
	},
	'@media(max-width:650px)': {
		'& img': { width: '56vw', top: '8%' },
		'& img:first-of-type': { left: '-22%', top: '16%' },
		'& img:last-of-type': { right: '-20%' },
		'& header svg': { width: 94 },
		'& h1': { fontSize: '12.8vw' },
	},
}
const detailsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '1fr 1fr',
	gap: 'max(var(--spacing-xl),7vw)',
	alignItems: 'start',
	width: 'min(90%,1100px)',
	marginInline: 'auto',
	paddingBottom: 'var(--spacing-xl)',
	'@media(max-width:850px)': { gridTemplateColumns: '1fr', maxWidth: 560 },
}
const panelCss: CSSObject = {
	position: 'relative',
	background: 'var(--color-surface)',
	border: '1px solid var(--color-border)',
	borderRadius: 24,
	padding: 'clamp(var(--spacing-lg),3vw,var(--spacing-2xl))',
	minWidth: 0,
	scrollMarginTop: '5vh',
	boxShadow: '0 18px 52px #182f460d',
	'& form': {
		display: 'grid',
		gap: 'var(--spacing-md)',
		marginTop: 'var(--spacing-lg)',
	},
	'& input, & textarea, & select': { fontSize: 16 },
	'@media(max-width:365px)': { paddingInline: '2vw' },
}

function Flight() {
	return (
		<svg
			aria-hidden="true"
			width="210"
			height="86"
			viewBox="0 0 210 86"
			fill="none"
		>
			<path
				d="M2 67C61 96 109 36 81 34C50 32 79 114 158 39"
				stroke="currentColor"
				strokeWidth="2"
				strokeDasharray="4 7"
				strokeLinecap="round"
			/>
			<PaperPlane />
		</svg>
	)
}

export function PartnersPage({
	isSignedIn,
	email,
	siteKey,
}: {
	isSignedIn: boolean
	email: string
	siteKey: string | null
}) {
	return (
		<div data-partners="" css={pageCss}>
			<Global
				styles={{
					'[data-app-frame]:has([data-partners]) > .site-header, [data-app-frame]:has([data-partners]) > [data-site-footer], [data-app-frame]:has([data-partners]) [data-app-tabs]':
						{ display: 'none' },
				}}
			/>
			<div css={heroCss}>
				{(['left', 'right'] as const).map((side) => (
					<img
						key={side}
						src={publicAsset(`/images/pricing/free-cloud-${side}.webp`)}
						width={1080}
						height={1440}
						alt=""
					/>
				))}
				<header>
					<SiteLink href="/" aria-label="Kody home">
						<span
							dangerouslySetInnerHTML={{
								__html: kodyLogoOutlinedSvgMarkup('currentColor'),
							}}
						/>
					</SiteLink>
					<SiteLink href={isSignedIn ? '/account' : '/login'}>
						{isSignedIn ? 'Account' : 'Log in'}
					</SiteLink>
				</header>
				<div
					css={{
						textAlign: 'center',
						display: 'grid',
						justifyItems: 'center',
						gap: 'clamp(var(--spacing-md),2vw,var(--spacing-xl))',
						padding: '1vw 4vw max(var(--spacing-2xl),8vw)',
					}}
				>
					<Flight />
					<h1>
						<span>Become a</span> Kody Partner
					</h1>
					<p
						css={{
							fontFamily: 'var(--font-display)',
							fontSize: 'clamp(26px,3.1vw,46px)',
							fontWeight: 800,
							letterSpacing: '-.025em',
							lineHeight: 1.1,
							textWrap: 'balance',
						}}
					>
						Lead AI Transformation for your clients.
					</p>
					<p
						css={{
							maxWidth: '32em',
							textWrap: 'balance',
							fontSize: 'clamp(18px,1.7vw,24px)',
							lineHeight: 1.4,
						}}
					>
						Agents can write software. Businesses need someone who understands
						their work, knows what to build and can help their team put it to
						use.
					</p>
					<SiteLink
						href="#apply"
						css={{
							display: 'inline-flex',
							gap: 'var(--spacing-md)',
							alignItems: 'center',
							padding: 'var(--spacing-md) var(--spacing-xl)',
							background: 'var(--ink)',
							color: 'var(--paper)',
							borderRadius: 99,
							textDecoration: 'none',
							fontWeight: 700,
							'&:hover': { textDecoration: 'underline' },
							'&:focus-visible': { outlineColor: 'var(--ink)' },
						}}
					>
						Apply now <span aria-hidden="true">↓</span>
					</SiteLink>
				</div>
			</div>
			<div css={detailsCss}>
				<section
					css={{
						display: 'grid',
						gap: 'var(--spacing-xl)',
						paddingBlock: 'var(--spacing-md)',
					}}
				>
					<h2>Build an AI Transformation agency.</h2>
					<p>
						Digital transformation agencies helped businesses move online in the
						2000s and 2010s. Now you can help those businesses replace the tools
						they pay for and the manual work that holds them together.
					</p>
					<p>
						Starting solo? Show a local business something you’ve built for
						yourself. Already run an agency? Ask a client what still happens by
						hand after someone fills out a form on the site you built.
					</p>
					<QuoteToBooking />
					<div>
						<h3>Start with one workflow</h3>
						<p>
							Say a landscaper copies quote requests into a spreadsheet and
							texts the crew. Move their site from WordPress, Wix or Squarespace
							to Kody. Have your agent build one system that collects requests,
							suggests open times and drafts replies for the owner to approve.
						</p>
					</div>
					<p>
						Kody gives your agent the tools to build, review and ship changes.
						Try the new process with the crew. If they can answer more requests
						in a day, you’ve got a result to show your next client.
					</p>
					<div>
						<h3>
							<span aria-hidden="true" css={{ color: 'var(--accent)' }}>
								✳{' '}
							</span>
							Run it for them
						</h3>
						<p>
							Create and manage a Kody organization for your client. Handle
							requests, improve the software and send updates. They never need
							to log in.
						</p>
					</div>
					<div>
						<h3>
							<span aria-hidden="true" css={{ color: 'var(--accent)' }}>
								✳{' '}
							</span>
							Teach their team
						</h3>
						<p>
							Connect the agent they prefer, build their first packages and show
							them how to make changes. Stay on retainer for bigger projects and
							ongoing support.
						</p>
					</div>
				</section>
				<Application email={email} siteKey={siteKey} />
			</div>
			<RollingHills />
		</div>
	)
}

function Application({
	siteKey,
	email,
}: {
	email: string
	siteKey: string | null
}) {
	const hydrated = useHydrated()
	const mutation = useMutation({
		mutationFn: (data: FormData) => submitPartnerApplication({ data }),
		onSettled: (result) => {
			if (siteKey && result?.error !== null) resetTurnstileWidgets()
		},
	})
	const widget = useCallback(
		(node: HTMLDivElement | null) => {
			if (node && siteKey) void renderTurnstileWidgets(siteKey)
		},
		[siteKey],
	)
	const error = mutation.isError
		? 'We could not save your application. Please try again.'
		: mutation.data?.error
	return (
		<section id="apply" css={[panelCss, { display: 'grid' }]}>
			{mutation.data?.error === null ? (
				<div
					role="status"
					tabIndex={-1}
					ref={(node) => {
						node?.focus({ preventScroll: true })
					}}
					css={{
						gridArea: '1 / 1',
						alignSelf: 'center',
						display: 'grid',
						gap: 'var(--spacing-md)',
					}}
				>
					<Flight />
					<h2>We received your application</h2>
					<p>
						We sent you an email. If you still need a Kody account, check your
						inbox for an invitation to sign up. Already have an account? Make
						sure your email is verified.
					</p>
					<Button href="/docs">Explore the docs</Button>
				</div>
			) : null}
			<div
				css={{
					gridArea: '1 / 1',
					minWidth: 0,
					visibility: mutation.data?.error === null ? 'hidden' : 'visible',
				}}
				inert={mutation.data?.error === null}
			>
				<Inline align="end" justify="between" gap="sm" wrap={false}>
					<h2>Apply now</h2>
					<AirMailStamp />
				</Inline>
				<p css={{ marginTop: 'var(--spacing-sm)' }}>
					When you join, we’ll add you to the Kody Partners organization and
					turn on Chat for your account.
				</p>
				<noscript>Please turn on JavaScript to apply.</noscript>
				<form
					method="post"
					aria-busy={mutation.isPending}
					onSubmit={(event) => {
						event.preventDefault()
						if (mutation.isPending) return
						const form = event.currentTarget
						const data = new FormData(form)
						data.set(
							turnstileResponseFieldName,
							readPublicFormProtection(data, form)[turnstileResponseFieldName],
						)
						mutation.mutate(data)
					}}
				>
					<Input
						type="text"
						name={honeypotFieldName}
						tabIndex={-1}
						aria-hidden="true"
						{...passwordManagerIgnoreProps}
						css={{ position: 'absolute', left: -10000, width: 1, height: 1 }}
					/>
					<Field label="Name">
						<Input name="name" autoComplete="name" required maxLength={120} />
					</Field>
					<Field label="Email">
						<Input
							name="email"
							defaultValue={email}
							autoComplete="email"
							type="email"
							required
							maxLength={254}
						/>
					</Field>
					<Field label="How do you work?">
						<Select name="applicantType" required defaultValue="">
							<option disabled value="">
								Choose one
							</option>
							<option>Individual</option>
							<option>Small team</option>
							<option>Agency</option>
						</Select>
					</Field>
					<Field label="Company website (optional)">
						<Input
							name="company"
							autoComplete="url"
							inputMode="url"
							maxLength={180}
						/>
					</Field>
					<Field label="What have you built?">
						<Textarea name="built" rows={3} required maxLength={800} />
					</Field>
					<Field label="Who do you work with?">
						<Textarea name="clients" rows={3} required maxLength={800} />
					</Field>
					{siteKey ? (
						<div
							className={turnstileWidgetClassName}
							ref={widget}
							css={{ height: 65 }}
						/>
					) : null}
					{error ? (
						<Alert tone="error" role="alert">
							{error}
						</Alert>
					) : null}
					<Button
						type="submit"
						disabled={!hydrated}
						pending={mutation.isPending}
						pendingLabel="Applying..."
					>
						Become a Kody Partner
					</Button>
				</form>
			</div>
		</section>
	)
}
