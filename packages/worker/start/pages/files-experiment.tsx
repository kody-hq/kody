/** @jsxImportSource @emotion/react */
import { Badge } from '../components/badge.tsx'
import { ExperimentOptIn } from '../components/experiment-opt-in.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { TextLink } from '../components/text-link.tsx'
import { routes } from '#universal/routes.ts'
import { spacing } from '#universal/styles/tokens.ts'

export function FilesExperiment() {
	return (
		<Stack
			gap="md"
			css={{ maxWidth: '34rem', margin: 'auto', padding: spacing.xl }}
		>
			<Inline>
				<h1 css={{ margin: 0 }}>Files</h1>
				<Badge tone="warning">Experimental</Badge>
			</Inline>
			<p css={{ margin: 0 }}>
				Keep documents, pages and folders in your workspace, and work on them
				with people and agents.
			</p>
			<ExperimentOptIn experiment="files">Turn on Files</ExperimentOptIn>
			<p css={{ margin: 0 }}>
				Read the{' '}
				<TextLink href={routes.docDetail.href({ slug: 'files' })}>
					Files guide
				</TextLink>{' '}
				or manage your{' '}
				<TextLink href={routes.accountExperiments.href()}>Experiments</TextLink>
				.
			</p>
		</Stack>
	)
}
