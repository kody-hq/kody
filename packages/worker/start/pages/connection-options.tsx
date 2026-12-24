/** @jsxImportSource @emotion/react */
import { landingArtAttrs } from '../public-assets.ts'
import { mq, spacing } from '#universal/styles/tokens.ts'
import {
	cardTitleCss,
	descriptionCss,
} from '#universal/styles/style-primitives.ts'

const image = landingArtAttrs('kody-keys')

export function ConnectionOptions() {
	return (
		<div
			css={{
				display: 'grid',
				gridTemplateColumns: 'minmax(8rem, 11rem) minmax(0, 1fr)',
				gap: spacing.lg,
				alignItems: 'center',
				[mq.mobile]: { gridTemplateColumns: '1fr', justifyItems: 'center' },
			}}
		>
			<img
				{...image}
				alt=""
				css={{ width: '100%', maxWidth: '11rem', height: 'auto' }}
			/>
			<div css={{ display: 'grid', gap: spacing.md }}>
				<div>
					<h3 css={cardTitleCss}>Built-in connections</h3>
					<p css={descriptionCss}>
						Sign in with the service and choose whether to grant the requested
						access. You can limit which packages use the connection or
						disconnect it here.
					</p>
				</div>
				<div>
					<h3 css={cardTitleCss}>Provider tools</h3>
					<p css={descriptionCss}>
						Some services offer specific actions through a server they run.
						Review the tools and permissions under MCP servers in your
						workspace.
					</p>
				</div>
				<div>
					<h3 css={cardTitleCss}>Custom setup</h3>
					<p css={descriptionCss}>
						If you need different permissions or another service, follow a setup
						guide. Enter any keys in Kody’s secure forms. Keep them out of chat.
					</p>
				</div>
			</div>
		</div>
	)
}
