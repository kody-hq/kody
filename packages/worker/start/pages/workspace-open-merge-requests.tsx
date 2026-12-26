/** @jsxImportSource @emotion/react */
import { routes } from '#universal/routes.ts'
import {
	cardCss,
	descriptionCss,
	stretchedLinkCss,
	stretchedLinkRowCss,
} from '#universal/styles/style-primitives.ts'
import { Stack, stackCss } from '../components/layout.tsx'
import { TextLink } from '../components/text-link.tsx'

export function OpenMergeRequests({
	username,
	requests,
}: {
	username: string
	requests: ReadonlyArray<{
		id: string
		title: string
		kodyId: string
		packageName: string
	}>
}) {
	if (requests.length === 0) {
		return <p css={descriptionCss}>No open merge requests in this workspace.</p>
	}

	return (
		<Stack as="ul" gap="sm" aria-label="Open merge requests by package">
			{requests.map(({ id, title, kodyId, packageName }) => (
				<li
					key={id}
					css={[
						cardCss,
						stackCss('xs'),
						stretchedLinkRowCss,
						{ overflowWrap: 'anywhere' },
					]}
				>
					<TextLink
						css={stretchedLinkCss}
						href={routes.communityPackageMergeRequest.href({
							username,
							kodyId,
							requestId: id,
						})}
						aria-label={`${title} (${packageName})`}
					>
						{title}
					</TextLink>
					<p css={descriptionCss}>{packageName}</p>
				</li>
			))}
		</Stack>
	)
}
