import { useState } from 'react'
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { publicAsset } from '../public-assets.ts'
import { SiteLink } from '../components/site-link.tsx'
import { routes } from '#universal/routes.ts'

const steps = [
	{
		name: 'Build in Claude Code',
		description:
			'Save the release tracker as a Kody package. Kody handles GitHub authentication so your token stays out of the chat.',
		icon: 'claude',
		surface: 'Claude Code',
		time: 'Monday, 4:12 PM',
		prompt:
			'Use Kody to build a tool called what-shipped that lists new GitHub releases across our repos.',
		result:
			'Saved what-shipped in the team workspace. It remembers the last release it saw for each repo.',
		status: 'Package created',
		link: 'How packages work',
		href: routes.featurePackages.href(),
	},
	{
		name: 'Hand it to a teammate',
		description:
			'Give a teammate access to the package. They can run it from their own connected agent without rebuilding it or asking for your keys.',
		icon: 'codex',
		surface: 'Codex',
		time: 'Monday, 4:25 PM',
		prompt: 'Use what-shipped in Kody. What did we release today?',
		result:
			'Two releases. The web app added passkeys in v2.8.0 and the CLI fixed a login bug in v1.4.1.',
		status: '2 releases found',
		link: 'How credentials work',
		href: routes.featureCredentials.href(),
	},
	{
		name: 'Close both chats',
		description:
			'Ask Codex to schedule the package. Kody checks GitHub every morning and posts to Slack only when something ships.',
		icon: 'slack',
		surface: 'Slack · #engineering',
		time: 'Tuesday, 9:00 AM',
		prompt:
			'Schedule what-shipped in Kody for 9 AM on weekdays. Post new releases to #engineering in Slack. Skip quiet days.',
		result:
			'New release · API v3.2.0\nWebhooks now retry failed deliveries. No changes to the web app or CLI.',
		status: 'Digest delivered',
		link: 'How triggers work',
		href: routes.featureTriggers.href(),
	},
]

export function LandingHandoff() {
	const [active, setActive] = useState(0)
	const step = steps[active]!
	return (
		<div className="landing-demo">
			<div
				className="landing-steps"
				role="group"
				aria-label="Release tracker steps"
			>
				{steps.map((item, index) => (
					<Button
						key={item.name}
						variant="ghost"
						type="button"
						aria-pressed={index === active}
						aria-controls="release-example"
						onClick={() => setActive(index)}
					>
						<span className="landing-step-number" aria-hidden="true">
							0{index + 1}
						</span>
						<span>{item.name}</span>
						<span aria-hidden="true">→</span>
					</Button>
				))}
				<div className="landing-step-note" aria-live="polite">
					<p>{step.description}</p>
					<SiteLink href={step.href} className="landing-inline-link">
						{step.link} ↗
					</SiteLink>
				</div>
			</div>
			<div id="release-example" className="landing-console">
				<div className="landing-console-title">
					<span>
						<img
							src={publicAsset(`/images/icons/${step.icon}.svg`)}
							width="22"
							height="22"
							alt=""
						/>
						{step.surface}
					</span>
					<span>{step.time}</span>
				</div>
				<div
					className="landing-console-body"
					aria-live="polite"
					aria-atomic="true"
				>
					<div className="landing-request">
						<span aria-hidden="true">›</span>
						{step.prompt}
					</div>
					<p>{step.result}</p>
				</div>
				<div className="landing-console-footer">
					<span>✓ {step.status}</span>
					<CopyTextButton
						key={active}
						variant="chip"
						value={step.prompt}
						idleLabel="Copy prompt"
						ariaLabel={`Copy prompt for step ${active + 1}`}
					/>
				</div>
			</div>
		</div>
	)
}
