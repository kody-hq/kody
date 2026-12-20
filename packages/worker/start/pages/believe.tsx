import { css } from '@tokenami/css'
import { SiteLink } from '../components/site-link.tsx'
import { docHref } from '#universal/docs-nav.ts'
import { routes } from '#universal/routes.ts'
import { pageHeadCss } from '#universal/styles/style-primitives.ts'
import {
	articleMeasure,
	colors,
	pageGutter,
	spacing,
} from '#universal/styles/tokens.ts'

type Belief = {
	id: string
	title: string
	body: string
	inProduct: string
	docSlug: string
	docLabel: string
}

/**
 * Each belief must point at behavior the product already ships, with a doc
 * that describes it. Do not add beliefs the product does not back up.
 */
const beliefs: ReadonlyArray<Belief> = [
	{
		id: 'invisible-software',
		title: 'The best software is invisible.',
		body: 'People want problems solved, not another app to learn. Your team already has agents they like. Kody should make those agents better without asking anyone to open something new.',
		inProduct:
			'There is no Kody chat app. Your agent reaches Kody over MCP, and you keep working where you already work.',
		docSlug: 'what-is-kody',
		docLabel: 'What is Kody?',
	},
	{
		id: 'your-agent',
		title: 'Your agent is your choice.',
		body: 'Agents change fast, and people on the same team prefer different ones. Switching agents should not mean starting over, and one person\u2019s pick should not decide everyone else\u2019s.',
		inProduct:
			'Every agent you connect shares one account: the same memories, credentials, packages, and jobs. Org accounts let a whole team share that home.',
		docSlug: 'connect-your-agent',
		docLabel: 'Connect your agent',
	},
	{
		id: 'keys-stay-out',
		title: 'Keys belong out of the prompt.',
		body: 'An agent can be talked into anything that is in its context. A credential pasted into chat or a .env file is one bad instruction away from leaking.',
		inProduct:
			'No capability returns a credential, and there is deliberately no plaintext secret_get. Code uses keys by name, and Kody fills them in at the network boundary, only for hosts you approved.',
		docSlug: 'secrets',
		docLabel: 'Secrets',
	},
	{
		id: 'done-once',
		title: 'Work done once should stay done.',
		body: 'Asking an agent to redo the same task every morning spends tokens and invites drift. Once something works, it should keep working without a model deciding how to do it again.',
		inProduct:
			'Jobs, workflows, webhooks, and email run saved packages with no model in the loop. Kody runs no chat-model loop and bills no chat tokens.',
		docSlug: 'triggers',
		docLabel: 'Jobs, workflows, and webhooks',
	},
	{
		id: 'you-own-it',
		title: 'You own what your agents build.',
		body: 'The useful things your agents make should not be locked inside one vendor\u2019s chat history or someone else\u2019s runtime.',
		inProduct:
			'Packages are code in your account that you can open, change, schedule, and republish. Installing a public package gives you a fork you own. Kody itself is source-available under a license based on the Functional Source License, free for personal, family, nonprofit, and classroom use.',
		docSlug: 'package-sharing',
		docLabel: 'Sharing a package',
	},
]

/**
 * `/believe`: the beliefs behind Kody, each tied to a product behavior.
 * Linked from the homepage "Invisible software" closing section.
 */
export function BelieveRoute() {
	return (
		<article {...css(pageCss)}>
			<header {...headProps}>
				<h1>What we believe</h1>
				<p>
					Kody is the shared cloud behind your team&rsquo;s agents. These are
					the beliefs that shape it, and where each one shows up in the product
					today.
				</p>
			</header>

			<ol {...css(listCss)}>
				{beliefs.map((belief, index) => (
					<li key={belief.id} className={beliefClass}>
						<h2 id={belief.id} className={beliefTitleClass}>
							<span className={numberClass} aria-hidden="true">
								{String(index + 1).padStart(2, '0')}
							</span>
							{belief.title}
						</h2>
						<p className={bodyClass}>{belief.body}</p>
						<p className={inProductClass}>
							<strong>In the product: </strong>
							{belief.inProduct}{' '}
							<SiteLink href={docHref(belief.docSlug)}>
								{belief.docLabel}
							</SiteLink>
						</p>
					</li>
				))}
			</ol>

			<p {...css(footCss)}>
				<SiteLink href={routes.home.href()} {...css(backLinkCss)}>
					← Home
				</SiteLink>
			</p>
		</article>
	)
}

const pageCss = {
	'--display': 'grid',
	'--gap': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	'--max-width': articleMeasure,
	'--margin-inline': 'auto',
	'--padding': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) ${pageGutter} clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
}

const headProps = css(
	{
		'--display': 'grid',
		'--gap': spacing.md,
	},
	pageHeadCss,
	{
		'--{&_h1}_margin': 0,
		'--{&_h1}_font-size': 'clamp(2.1rem, 5vw, 3rem)',
		'--{&_h1}_font-weight': 760,
		'--{&_h1}_letter-spacing': '-0.028em',
		'--{&_h1}_line-height': 1.06,
		'--{&_h1}_text-wrap': 'balance',
		'--{&>p}_margin': '0 auto',
		'--{&>p}_max-width': '36rem',
		'--{&>p}_font-size': '1.05rem',
		'--{&>p}_line-height': 1.55,
		'--{&>p}_color': colors.textMuted,
	},
)

const listCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
}

const [beliefClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--margin': 0,
})()

const [beliefTitleClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'baseline',
	'--gap': 'var(--space_md)',
	'--margin': '0 0 var(--space_sm)',
	'--font-size': '1.5rem',
	'--font-weight': 700,
	'--letter-spacing': '-0.02em',
	'--line-height': 1.2,
	'--scroll-margin-top': '5rem',
})()

const [numberClass] = css.compose({
	'--flex': 'none',
	'--font-size': '0.95rem',
	'--font-weight': 650,
	'--font-variant-numeric': 'tabular-nums',
	'--color': 'var(--color_primary-text)',
})()

const [bodyClass] = css.compose({
	'--margin': 0,
	'--font-size': '1.05rem',
	'--line-height': 1.65,
	'--color': 'var(--color_text)',
})()

const [inProductClass] = css.compose({
	'--margin': 0,
	'--padding-left': 'var(--space_md)',
	'--border-left': '2px solid var(--color_primary-text)',
	'--font-size': '0.98rem',
	'--line-height': 1.6,
	'--color': 'var(--color_text-muted)',
	'--{&_strong}_font-weight': 650,
	'--{&_strong}_color': 'var(--color_text)',
	'--{&_a}_color': 'var(--color_primary-text)',
	'--{&_a}_text-decoration': 'none',
	'--{&_a}_font-weight': 550,
	'--{&_a}_white-space': 'nowrap',
	'--{&_a:hover}_color': 'var(--color_text)',
})()

const footCss = { '--margin': 0 }

const backLinkCss = {
	'--font-size': '0.95rem',
	'--font-weight': 550,
	'--color': colors.primaryText,
	'--text-decoration': 'none',
	'--hover_color': colors.text,
}
