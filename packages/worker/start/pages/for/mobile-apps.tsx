/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { publicAsset } from '../../public-assets.ts'
import { Button } from '../../components/button.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.46 0.15 262)', 'oklch(0.81 0.1 255)'],
	paper: ['oklch(0.985 0.006 250)', 'oklch(0.19 0.028 264)'],
	panel: ['oklch(0.945 0.018 250)', 'oklch(0.24 0.034 264)'],
}

/** A single build, progressing through two independent store rollouts. */
const steps = {
	submitted: {
		label: 'Submitted',
		apple: { status: 'In review', version: '4.2.0' },
		play: { status: 'In review', version: '4.2.0' },
		held: false,
		title: 'Same build, two queues.',
		body: 'Notes, screenshots and the reviewer’s demo login went to both stores. You’ll get a text if either one asks a question.',
	},
	rolling: {
		label: 'Day one',
		apple: { status: 'Live at 1%', version: '4.2.0' },
		play: {
			status: 'Live at 5%',
			version: '4.2.0',
		},
		held: false,
		title: 'Apple opens a notch a day. Google waits for you.',
		body: 'Your rule moves the Google number: go from 5% to 20% once a full day passes without a new crash group.',
	},
	crash: {
		label: 'Crash spike',
		apple: {
			status: 'Paused at 5%',
			version: '4.2.0',
		},
		play: {
			status: 'Halted at 20%',
			version: '4.2.0',
		},
		held: true,
		title: 'Held at both doors, 11:52 p.m.',
		body: 'The home screen widget started crashing on 4.2.0. Your rule stopped both rollouts. Check your texts for the stack trace and the likely commit.',
	},
	fixed: {
		label: 'Fix shipped',
		apple: { status: 'In review', version: '4.2.1' },
		play: {
			status: 'Live at 20%',
			version: '4.2.1',
		},
		held: false,
		title: 'One door is open. The other is still reading.',
		body: 'Android people have the fix. iPhone people don’t yet, so nobody on the App Store gets told that they do.',
	},
} as const
type Step = keyof typeof steps

function Doors(props: { step: Step }) {
	const { apple, play, held } = steps[props.step]
	return (
		<figure css={doorsCss}>
			<img
				src={publicAsset('/images/for/mobile-apps.webp')}
				width={1080}
				height={720}
				alt="The App Store and Google Play, side by side on a rainy night."
			/>
			<figcaption key={props.step} data-held={held} aria-live="polite">
				{[apple, play].map((release, index) => (
					<div key={index === 0 ? 'apple' : 'play'}>
						<span>
							{index === 0 ? 'iOS' : 'Android'} {release.version}
						</span>
						<strong>{release.status}</strong>
					</div>
				))}
			</figcaption>
		</figure>
	)
}

function HeroDoors() {
	const [step, setStep] = useState<Step>('crash')
	const current = steps[step]
	return (
		<div css={heroVisualCss}>
			<Doors step={step} />
			<div role="group" aria-label="Follow release 4.2" css={stepsCss}>
				{(Object.keys(steps) as Array<Step>).map((key) => (
					<Button
						key={key}
						size="sm"
						variant={key === step ? 'primary' : 'secondary'}
						aria-pressed={key === step}
						onClick={() => setStep(key)}
					>
						{steps[key].label}
					</Button>
				))}
			</div>
			<p aria-live="polite" css={stepTextCss}>
				<strong>{current.title}</strong> {current.body}
			</p>
		</div>
	)
}

/** Store pictures for a made-up tide app, at the stores' real proportions. */
const shots = [
	{
		lang: 'en',
		name: 'English',
		caption: 'Know the tide before you launch',
		w: 1320,
		h: 2868,
		where: 'Large iPhone',
		note: 'The one you designed.',
	},
	{
		lang: 'de',
		name: 'German',
		caption: 'Gezeiten­tabelle für deinen Heimat­hafen',
		w: 1206,
		h: 2622,
		where: 'iPhone',
		note: 'Runs long, so the type drops a size.',
	},
	{
		lang: 'ja',
		name: 'Japanese',
		caption: '今日の潮を、ひと目で',
		w: 1080,
		h: 1920,
		where: 'Android phone',
		note: 'Breaks at the comma, never mid-word.',
	},
	{
		lang: 'ar',
		name: 'Arabic',
		caption: 'المدّ والجزر في مينائك',
		w: 2064,
		h: 2752,
		where: '13-inch iPad',
		note: 'The whole layout mirrors, chart included.',
	},
	{
		lang: 'fr',
		name: 'French',
		caption: 'Les marées de votre port',
		w: 1600,
		h: 2560,
		where: 'Android tablet',
		note: 'Heights in metres, 24-hour clock.',
	},
] as const

const clocks: Record<string, readonly [string, string]> = {
	en: ['4:12 pm', '9.8 ft'],
	de: ['16:12', '3,0 m'],
	ja: ['16:12', '3.0 m'],
	ar: ['4:12 م', '3.0 م'],
	fr: ['16:12', '3,0 m'],
}

function TideCurve() {
	return (
		<svg viewBox="0 0 200 110" preserveAspectRatio="none" aria-hidden="true">
			<path
				d="M0 70C30 70 38 20 70 20S112 88 142 88S176 44 200 40V110H0Z"
				className="water"
			/>
			<path
				d="M0 70C30 70 38 20 70 20S112 88 142 88S176 44 200 40"
				className="curve"
			/>
		</svg>
	)
}

const playReply =
	'Sorry, Marta. The widget crashed on evenings with no low tide left before midnight, and that was our mistake. 4.2.1 is live on Google Play now and fixes it. Your saved harbors are still there. If it happens again, write to me at the support address and I’ll look at it myself. Jo'

function Stars(props: { count: number }) {
	return (
		<svg
			viewBox="0 0 120 24"
			role="img"
			aria-label={`${props.count} of 5 stars`}
			css={starsCss}
		>
			{Array.from({ length: 5 }, (_, i) => (
				<path
					key={i}
					transform={`translate(${i * 24} 0)`}
					d="M12 2.5 14.9 8.8 21.7 9.6 16.7 14.3 18 21.1 12 17.7 6 21.1 7.3 14.3 2.3 9.6 9.1 8.8Z"
					className={i < props.count ? 'on' : 'off'}
				/>
			))}
		</svg>
	)
}

function Review(props: {
	store: string
	who: string
	stars: number
	text: string
	version: string
	children: ReactNode
}) {
	return (
		<article css={reviewCss}>
			<p css={reviewMetaCss}>
				<b>{props.store}</b> {props.version}
			</p>
			<Stars count={props.stars} />
			<blockquote>{props.text}</blockquote>
			<p css={reviewMetaCss}>{props.who}</p>
			{props.children}
		</article>
	)
}

/** December 22 to February 8, one cell per day. */
const days = Array.from({ length: 49 }, (_, i) => i)
const months = [
	{ name: 'Your January', span: 'Jan 1 to Jan 31', from: 10, to: 40 },
	{ name: 'Apple’s January', span: 'Dec 29 to Feb 1', from: 7, to: 41 },
] as const

const walk = [
	['Your subscription dashboard, January', '$12,480'],
	['Sales on Dec 29, 30, 31 and Feb 1', '+ $1,310'],
	['Refunds that settled in Apple’s month', '− $264'],
	['Apple’s exchange rates against the daily ones', '− $96'],
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				layout="stage"
				slug="mobile-apps"
				action="Build a release monitor"
				lead="One app, two stores, your rollout rules. Tell your AI agent when a crash should pause a release. Kody can run the checks. Next release, ask it to watch the widget separately."
				visual={<HeroDoors />}
			/>

			<ForSection
				tone="panel"
				title="Move one button, redo 150 screenshots"
				lead="Six pictures, five sizes, five languages. Yours are taken from the actual build, so when the design changes the whole set is reshot and waiting for you to look it over."
			>
				<div css={sheetCss}>
					{shots.map((shot) => (
						<figure
							key={shot.lang}
							className={shot.lang}
							style={
								{ '--ratio': (shot.w / shot.h).toFixed(3) } as CSSProperties
							}
						>
							<div
								lang={shot.lang}
								dir={shot.lang === 'ar' ? 'rtl' : undefined}
								css={shotCss}
								style={{ aspectRatio: `${shot.w} / ${shot.h}` }}
							>
								<p>{shot.caption}</p>
								<div className="device">
									<b>{clocks[shot.lang]?.[0]}</b>
									<span>{clocks[shot.lang]?.[1]}</span>
									<TideCurve />
								</div>
							</div>
							<figcaption>
								<b>
									{shot.name}, {shot.where}
								</b>
								<span className="size">
									{shot.w} × {shot.h}
								</span>
								<span>{shot.note}</span>
							</figcaption>
						</figure>
					))}
				</div>
				<div css={rejectedCss}>
					<div css={rejectedShotCss} aria-hidden="true">
						<div className="old">
							<span>Tideline</span>
							<b>Tide list</b>
							<i>Open map</i>
						</div>
						<svg viewBox="0 0 60 24">
							<path d="M2 12H54M44 3 55 12 44 21" />
						</svg>
						<div className="new">
							<span>Tideline</span>
							<b>Today</b>
							<i>My harbors</i>
						</div>
					</div>
					<div css={rejectedCopyCss}>
						<h3>Rejected, and the code was fine</h3>
						<p>
							Guideline 2.3.3. Picture four still shows the home screen you
							replaced in 4.2, and App Review noticed. That’s a metadata
							rejection, so there’s no new build to cut. Picture four is retaken
							in every size and language, the reply to the reviewer is written,
							and it goes back in the queue when you say yes.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Don’t tell an iPhone user it’s fixed on Android"
				lead="A reply reaches the person who wrote the review, and they can change their stars. So it had better be true on the phone in their hand."
			>
				<div css={bugCss}>
					<p css={bugLineCss}>
						<strong>One bug, two angry people.</strong> The widget looks up the
						next low tide. On nights when there isn’t one before midnight, 4.2.0
						falls over. Both reviews got matched to that crash.
					</p>
					<svg
						viewBox="0 0 1000 60"
						preserveAspectRatio="none"
						aria-hidden="true"
					>
						<path d="M1 0V60M1 30H537V60" />
					</svg>
					<div css={reviewsCss}>
						<Review
							store="Google Play"
							version="on 4.2.0, Pixel 7"
							who="Marta, crabbing out of Newport"
							stars={1}
							text="“Widget crashes every single night. Useless at 5 a.m. which is when I need it.”"
						>
							<div css={replyCss}>
								<h3>Sent, because 4.2.1 is live here</h3>
								<p>{playReply}</p>
								<p className="count">
									{playReply.length} of the 350 characters Google allows
								</p>
							</div>
						</Review>
						<Review
							store="App Store"
							version="on 4.2.0, United States"
							who="tidepool_dad"
							stars={2}
							text="“Loved this app until the update. Now the widget’s just a gray square after dinner.”"
						>
							<div css={[replyCss, waitingCss]}>
								<h3>Written, and waiting for Apple</h3>
								<p>
									4.2.1 is still in review, so “it’s fixed” would send him to an
									update that isn’t there. The reply goes out when the build is
									on sale, and you’ll see it first because he used to give you
									five stars.
								</p>
							</div>
						</Review>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Apple’s January can start on December 29"
				lead="That was 2025. Apple pays by its own fiscal calendar and converts currency its own way, which is why your deposit never matches the chart you’ve been refreshing. Yours comes with the difference explained."
			>
				<div css={moneyCss}>
					<div css={calendarCss}>
						{months.map((month, row) => (
							<div key={month.name}>
								<p>
									<b>{month.name}</b> <span>{month.span}</span>
								</p>
								<div aria-hidden="true" css={daysCss}>
									{days.map((day) => {
										const inside = day >= month.from && day <= month.to
										const extra = row === 1 && inside && (day < 10 || day > 40)
										return (
											<i
												key={day}
												className={extra ? 'extra' : inside ? 'in' : undefined}
											/>
										)
									})}
								</div>
							</div>
						))}
						<p css={calendarNoteCss}>
							Four days are in Apple’s month and not in yours. One of them is
							New Year’s Eve.
						</p>
					</div>
					<dl css={walkCss}>
						{walk.map(([label, amount]) => (
							<div key={label}>
								<dt>{label}</dt>
								<dd>{amount}</dd>
							</div>
						))}
						<div className="total">
							<dt>What Apple put in the bank</dt>
							<dd>$13,430</dd>
						</div>
					</dl>
				</div>
			</ForSection>

			<ForSection
				title="Four subscriptions to look after one app"
				lead="Each of these is a good answer to one corner of shipping mobile. You’re the one carrying things between the corners: the crash that explains the review, the new home screen that made picture four wrong."
			>
				<ForLedger
					rows={[
						{
							name: 'Runway',
							price: 'Team: priced per app',
							job: 'Release checklists, release pilots, rollouts',
							instead:
								'Your release checklist, run by software that knows Fridays are off limits and who has to approve 20%.',
						},
						{
							name: 'Appbot',
							price: 'Large: from $166/mo billed annually, 7+ users',
							job: 'Review alerts, sentiment, replying from Slack or the app',
							instead:
								'Reviews matched to the crash behind them, answered in your voice when the fix reaches that store.',
						},
						{
							name: 'Appfigures',
							price: 'Monitor: $44.99/mo billed monthly, 5 connected apps',
							job: 'Downloads, revenue, subscriptions and keyword ranks',
							instead:
								'A Monday note with trials, renewals and refunds from both stores, counted the way you count them.',
						},
						{
							name: 'AppScreens',
							price: 'Pro: $8.25/mo, billed annually at $99, 10 apps',
							job: 'Store screenshots, localized and uploaded',
							instead:
								'Screenshots taken from the build you’re about to submit, in every size and language you support.',
						},
					]}
					keep={[
						'App Store Connect',
						'Google Play Console',
						'RevenueCat',
						'Crashlytics',
						'GitHub',
					]}
					keepNote="The stores still review, sell and pay you. Your purchases, crash reports and code stay put too. What you build with Kody reads from them and does the running back and forth that’s been your job."
					sources={[
						{ label: 'Runway', href: 'https://www.runway.team/pricing' },
						{ label: 'Appbot', href: 'https://appbot.co/plans/' },
						{ label: 'Appfigures', href: 'https://appfigures.com/pricing' },
						{ label: 'AppScreens', href: 'https://appscreens.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="mobile-apps"
				title="Start with your next release"
				growth="Ask your agent to carry a fix through both stores, from new screenshots to a reply for each reviewer when their version is live."
				prompt="Track each rollout against our last stable build in Crashlytics. If crashes spike, show me the trace and which store is affected. Ask me before pausing a rollout."
				requirements="Confirm app IDs, build numbers, release tracks, stable comparisons, crash metric, minimum sample size, observation window and threshold. Compare each store separately with its own baseline. Show affected versions, sample counts and a link to a redacted trace."
				testCase="Simulate a spike on one store and low traffic on the other. Recommend a pause only where the agreed threshold and sample size are met. Keep rollout controls read-only and suppress duplicate warnings."
			/>
		</ForPage>
	)
}

const change = keyframes({
	from: { opacity: 0.35, transform: 'translateY(5px)' },
})
const ink = 'oklch(0.25 0.05 264)'
const coral = 'oklch(0.68 0.19 32)'

const line = (stroke: string, strokeWidth: number): CSSObject => ({
	fill: 'none',
	stroke,
	strokeWidth,
	strokeLinecap: 'round',
	strokeLinejoin: 'round',
})
const doorsCss: CSSObject = {
	background: 'oklch(.185 .021 242)',
	borderRadius: '1rem',
	overflow: 'hidden',
	color: 'oklch(.91 .02 235)',
	'& img': { display: 'block', width: '100%', height: 'auto' },
	'& figcaption': {
		position: 'relative',
		margin: '-14% 3% 3%',
		background: 'rgb(7 20 35 / .77)',
		backdropFilter: 'blur(17px)',
		borderRadius: '.8rem',
		boxShadow: 'inset 0 1px 1px #fff4,0 10px 20px #0004',
		display: 'grid',
		gridTemplateColumns: '1fr 1fr',
		paddingBlock: spacing.md,
		textAlign: 'center',
		'& div + div': { borderLeft: '1px solid rgb(255 255 255 / .15)' },
		'& span': { fontSize: '.9rem', fontVariantNumeric: 'tabular-nums' },
		'& strong': {
			display: 'block',
			fontFamily: 'var(--font-display)',
			fontSize: 'clamp(1.1rem,1.8vw,1.4rem)',
			fontWeight: 650,
			color: 'oklch(.84 .115 160)',
			animation: `${change} .35s ease-out backwards`,
		},
		'&[data-held=true] strong': { color: 'oklch(.82 .125 42)' },
	},
}
const heroVisualCss: CSSObject = { display: 'grid', gap: spacing.md }
const stepsCss: CSSObject = {
	'@media (max-width: 470px)': {
		display: 'grid',
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const stepTextCss: CSSObject = {
	minHeight: '6.4em',
	color: colors.textMuted,
	'& strong': { color: colors.text },
}

const sheetCss: CSSObject = {
	display: 'flex',
	alignItems: 'flex-start',
	gap: spacing.lg,
	'& figure': { flex: 'var(--ratio) 1 0', minWidth: 0 },
	'& figcaption': {
		display: 'grid',
		paddingTop: spacing.md,
		fontSize: '.9rem',
		lineHeight: 1.45,
		color: colors.textMuted,
	},
	'& figcaption b': { color: colors.text, fontWeight: 650 },
	'& .size': { fontVariantNumeric: 'tabular-nums' },
	'@media (max-width: 860px)': {
		display: 'grid',
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		gap: `${spacing.xl} ${spacing.md}`,
		'& .ar': { gridColumn: '1 / -1', order: 1 },
	},
}
const shotCss: CSSObject = {
	containerType: 'inline-size',
	display: 'grid',
	gridTemplateRows: 'auto minmax(0, 1fr)',
	overflow: 'hidden',
	background: 'oklch(0.36 0.1 250)',
	color: 'oklch(0.98 0.01 230)',
	'& > p': {
		padding: '9cqw 8cqw 7cqw',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1rem, 11.5cqw, 1.9rem)',
		fontWeight: 700,
		lineHeight: 1.12,
		textAlign: 'center',
	},
	'&:lang(de) > p': { fontSize: 'clamp(.95rem, 10cqw, 1.6rem)' },
	'&:lang(ja) > p': { wordBreak: 'keep-all', lineHeight: 1.3 },
	'& .device': {
		display: 'grid',
		gridTemplateRows: 'auto auto minmax(0, 1fr)',
		marginInline: '9cqw',
		paddingTop: '9cqw',
		borderRadius: '9cqw 9cqw 0 0',
		border: '2.2cqw solid oklch(0.2 0.05 255)',
		borderBottom: 0,
		background: 'oklch(0.97 0.02 95)',
		color: 'oklch(0.28 0.07 255)',
		overflow: 'hidden',
	},
	'& .device b, & .device span': { paddingInline: '7cqw', lineHeight: 1.2 },
	'& .device b': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.1rem, 14cqw, 2.3rem)',
		fontWeight: 720,
		letterSpacing: '-.03em',
	},
	'& .device span': { fontSize: '.95rem' },
	'& svg': { width: '100%', height: '100%', minHeight: 0, display: 'block' },
	'&[dir=rtl] svg': { transform: 'scaleX(-1)' },
	'& .water': { fill: 'oklch(0.66 0.12 225)' },
	'& .curve': {
		...line('oklch(0.42 0.12 250)', 3),
		vectorEffect: 'non-scaling-stroke',
	},
}
const rejectedCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	paddingTop: spacing.xl,
	borderTop: '1px solid var(--for-line)',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const rejectedShotCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) 3rem minmax(0, 1fr)',
	gap: spacing.md,
	alignItems: 'center',
	'& div': {
		position: 'relative',
		display: 'grid',
		justifyItems: 'center',
		gap: spacing.sm,
		padding: `${spacing.xl} ${spacing.sm}`,
		textAlign: 'center',
		background: 'oklch(0.36 0.1 250)',
		color: 'oklch(0.98 0.01 230)',
	},
	'& .old': { background: 'oklch(0.48 0.03 255)' },
	'& .old::after': {
		content: '""',
		position: 'absolute',
		inset: 0,
		background: `linear-gradient(to top right, transparent calc(50% - 2px), ${coral} calc(50% - 2px), ${coral} calc(50% + 2px), transparent calc(50% + 2px))`,
	},
	'& span': { fontSize: '.9rem' },
	'& b': { fontFamily: 'var(--font-display)', fontSize: '1.2rem' },
	'& i': {
		fontStyle: 'normal',
		fontSize: '.88rem',
		fontWeight: 650,
		padding: `${spacing.xs} ${spacing.md}`,
		borderRadius: '.5rem',
		background: 'oklch(0.85 0.125 88)',
		color: ink,
	},
	'& svg': { width: '100%' },
	'& path': line('var(--for-accent)', 4),
}
const rejectedCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.6rem', fontWeight: 670, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
}

const bugCss: CSSObject = {
	display: 'grid',
	'& > svg': { width: '100%', height: '3.5rem', marginBlock: spacing.md },
	'& > svg path': {
		...line('var(--for-accent)', 2),
		vectorEffect: 'non-scaling-stroke',
	},
	'@media (max-width: 760px)': { '& > svg': { display: 'none' } },
}
const bugLineCss: CSSObject = {
	maxWidth: '42rem',
	fontSize: '1.08rem',
	'& strong': {
		display: 'block',
		fontFamily: 'var(--font-display)',
		fontSize: '1.45rem',
		fontWeight: 670,
	},
	'@media (max-width: 760px)': {
		paddingBottom: spacing.xl,
	},
}
const reviewsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `calc(${spacing['2xl']} * 1.2) clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	width: '100%',
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const reviewCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	justifyItems: 'start',
	gap: spacing.md,
	'& blockquote': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.3rem, 2.2vw, 1.65rem)',
		fontWeight: 600,
		lineHeight: 1.3,
		letterSpacing: '-.015em',
	},
}
const reviewMetaCss: CSSObject = {
	fontSize: '.95rem',
	color: colors.textMuted,
	'& b': { color: colors.text },
}
const starsCss: CSSObject = {
	width: '7.5rem',
	'& .on': { fill: 'oklch(0.68 0.16 65)' },
	'& .off': { fill: 'var(--for-line)' },
}
const replyCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	marginTop: spacing.sm,
	padding: spacing.lg,
	borderRadius: '.25rem 1.1rem 1.1rem 1.1rem',
	background: 'var(--for-panel)',
	border: '2px solid transparent',
	'& h3': { fontSize: '1.05rem', fontWeight: 670 },
	'& .count': {
		fontSize: '.88rem',
		color: colors.textMuted,
		fontVariantNumeric: 'tabular-nums',
	},
}
const waitingCss: CSSObject = {
	background: 'transparent',
	border: '2px dashed var(--for-line)',
}

const moneyCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
}
const calendarCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& > div': { display: 'grid', gap: spacing.sm },
	'& > div > p': {
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'space-between',
		gap: `0 ${spacing.md}`,
	},
	'& b': { fontFamily: 'var(--font-display)', fontSize: '1.15rem' },
	'& span': { color: colors.textMuted, fontVariantNumeric: 'tabular-nums' },
}
const daysCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(49, minmax(0, 1fr))',
	gap: `clamp(1px, .25vw, ${spacing.xs})`,
	'& i': {
		height: 'clamp(2.2rem, 5vw, 3.4rem)',
		background: 'var(--for-line)',
	},
	'& .in': { background: 'var(--for-accent)' },
	'& .extra': { background: coral },
}
const calendarNoteCss: CSSObject = { color: colors.textMuted }
const walkCss: CSSObject = {
	justifySelf: 'end',
	width: 'min(100%, 42rem)',
	'& > div': {
		display: 'flex',
		justifyContent: 'space-between',
		alignItems: 'baseline',
		gap: spacing.lg,
		paddingBlock: spacing.sm,
	},
	'& dd': { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
	'& .total': {
		marginTop: spacing.sm,
		paddingTop: spacing.md,
		borderTop: '2px solid currentColor',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.2rem, 2.4vw, 1.6rem)',
		fontWeight: 700,
	},
}
