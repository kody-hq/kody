/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { SiteLink } from '../components/site-link.tsx'
import { Button } from '../components/button.tsx'
import { publicAsset } from '../public-assets.ts'
import { BuildWithAgentButton } from '../components/build-with-agent-button.tsx'
import { docHref } from '#universal/docs-nav.ts'
import { solutionGroups } from '#universal/solutions.ts'
import { routes } from '#universal/routes.ts'
import type { WalkthroughHostPick } from '#universal/walkthrough-hosts.ts'
import { LandingAgentMarquee } from '../components/landing-agent-marquee.tsx'
import { LandingHeroAgents } from '../components/landing-hero-agents.tsx'
import { LandingHeroVideo } from '../components/landing-hero-video.tsx'
import { LandingHandoff } from './landing-handoff.tsx'
import { LandingTestimonialsCarousel } from '../components/landing-testimonials-carousel.tsx'
import { LandingLoopPlayer } from '../components/landing-loop-player.tsx'
import { WalkthroughHostIntro } from './walkthrough-host-intro.tsx'
import {
	accountDeletedConfirmationMessage,
	isAccountDeletedHome,
} from '#universal/account-deletion-confirmation.ts'
import {
	landingHeroChooserLabelLead,
	landingHeroChooserLabelEmphasis,
	type LandingHeroVideo as LandingHeroVideoItem,
} from '#universal/landing-hero-copy.ts'

const moreSolutions =
	solutionGroups.reduce((sum, group) => sum + group.items.length, 0) - 3

export function HomeRoute({
	initialHosts,
	landingAgentOrder,
	landingHeroVideos,
}: {
	initialHosts: WalkthroughHostPick
	landingAgentOrder?: Array<string>
	landingHeroVideos: Array<LandingHeroVideoItem>
}) {
	const { pageLocation: location } = useMatchedPageScope()
	const [walkthroughHosts, setWalkthroughHosts] = useState(initialHosts)
	const showAccountDeleted = isAccountDeletedHome(location.searchStr)
	return (
		<div className="landing-home">
			{showAccountDeleted ? (
				<p
					role="status"
					data-testid="account-deleted-notice"
					className="landing-account-deleted"
				>
					{accountDeletedConfirmationMessage}
				</p>
			) : null}
			<section className="landing-hero">
				<div className="landing-hero-intro">
					<p className="landing-eyebrow">Your agents’ cloud</p>
					<h1 className="landing-hero-title">
						Switch agents.
						<br />
						Keep your setup<span>.</span>
					</h1>
					<p className="landing-hero-subhead">
						Kody gives your AI agents a shared workspace. Build a tool in
						Claude&nbsp;Code and your team can run it in Codex without copying a
						single API key.
					</p>
					<div className="landing-hero-actions">
						<Button href={routes.onboarding.href()} size="lg">
							Connect your agent <span aria-hidden="true">→</span>
						</Button>
						<Button href="#how-it-works" variant="secondary" size="lg">
							See how it works <span aria-hidden="true">↓</span>
						</Button>
					</div>
				</div>
				<LandingHeroAgents />
			</section>
			<div className="landing-compatibility">
				<p>Works with</p>
				<div className="landing-agents-row">
					<LandingAgentMarquee order={landingAgentOrder} />
				</div>
			</div>
			<section
				id="how-it-works"
				aria-labelledby="walkthrough-title"
				className="landing-proof"
			>
				<p className="landing-eyebrow">How it works</p>
				<h2 className="landing-section-heading" id="walkthrough-title">
					From one chat to the whole team.
				</h2>
				<LandingHandoff />
				<details className="landing-transcript">
					<summary>Choose your agents and see the full walkthrough</summary>
					<div className="landing-walkthrough-story notranslate" translate="no">
						<div className="landing-walkthrough-intro">
							<WalkthroughHostIntro
								variant="picker"
								hosts={walkthroughHosts}
								onHostsChange={setWalkthroughHosts}
							/>
						</div>
						<LandingLoopPlayer hosts={walkthroughHosts} />
					</div>
				</details>
				<p className="landing-solutions">
					<strong>What could you build with Kody?</strong> Explore solutions for{' '}
					<SiteLink href="/for/landscapers">landscapers</SiteLink>,{' '}
					<SiteLink href="/for/game-developers">game developers</SiteLink>,{' '}
					<SiteLink href="/for/software-agencies">software agencies</SiteLink>{' '}
					and{' '}
					<SiteLink
						href="/solutions"
						aria-label={`${moreSolutions} more solutions by industry and team`}
					>
						{moreSolutions} more
					</SiteLink>
					.
				</p>
			</section>
			<section
				aria-labelledby="testimonials-title"
				className="landing-testimonials"
			>
				<p className="landing-eyebrow">In their words</p>
				<h2 id="testimonials-title" className="landing-section-heading">
					Developers using Kody.
				</h2>
				<LandingTestimonialsCarousel />
			</section>
			{landingHeroVideos.length > 0 ? (
				<section aria-labelledby="videos-title" className="landing-videos">
					<h2 id="videos-title" className="landing-section-heading">
						{landingHeroChooserLabelLead}
						<em>{landingHeroChooserLabelEmphasis}</em>
					</h2>
					<LandingHeroVideo videos={landingHeroVideos} />
				</section>
			) : null}

			<section
				id="invisible-software"
				aria-labelledby="closing-title"
				className="landing-invite"
			>
				<img
					className="landing-key"
					src={publicAsset('/images/hero/kody-key.webp')}
					alt=""
					width={256}
					height={312}
					loading="lazy"
				/>
				{['codex', 'slack'].map((key) => (
					<img
						key={key}
						className={`landing-cable landing-cable-${key}`}
						src={publicAsset(`/images/hero/${key}-key.webp`)}
						alt=""
						width={490}
						height={597}
						loading="lazy"
					/>
				))}
				<h2 id="closing-title" className="landing-section-heading">
					Give your services a home.
				</h2>
				<p className="landing-section-lead">
					Paste the setup prompt into your agent to connect it to Kody over MCP.
					Invite your team when you’re ready to share.
				</p>
				<div className="landing-invite-cta">
					<span className="landing-connect-copy">
						<BuildWithAgentButton
							label="Copy setup prompt"
							variant="pill"
							onboardingPage={false}
							icons={false}
						/>
					</span>
					<Button
						href={routes.accountOrganizationsNew.href()}
						variant="secondary"
						size="lg"
					>
						Bring your team <span aria-hidden="true">→</span>
					</Button>
				</div>
				<SiteLink
					href={docHref('connect-your-agent')}
					className="landing-inline-link"
				>
					Read the setup guide ↗
				</SiteLink>
			</section>
		</div>
	)
}
