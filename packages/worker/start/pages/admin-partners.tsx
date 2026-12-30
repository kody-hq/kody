/** @jsxImportSource @emotion/react */
import type { PartnerApplication } from '#universal/partner-applications.ts'
import {
	cardCss,
	stackedPageCss,
	pageTitleCss,
	sectionTitleCss,
	descriptionCss,
} from '#universal/styles/style-primitives.ts'
import { TextLink } from '../components/text-link.tsx'

export function AdminPartnersPage({
	payload,
}: {
	payload: { applications: Array<PartnerApplication>; next: number | null }
}) {
	return (
		<section css={stackedPageCss}>
			<h1 css={pageTitleCss}>Kody Partners</h1>
			{payload.applications.length === 0 ? <p>No applications yet.</p> : null}
			{payload.applications.map((row) => (
				<article key={row.id} css={[cardCss, { overflowWrap: 'anywhere' }]}>
					<h2 css={sectionTitleCss}>{row.name}</h2>
					<p>
						{row.applicantType}
						{row.company
							? (row.clients === null ? ' · ' : ' · Company website: ') +
								row.company
							: null}
					</p>
					<TextLink href={'mailto:' + row.email}>{row.email}</TextLink>
					<p css={{ whiteSpace: 'pre-wrap' }}>
						{row.clients === null ? 'Original note' : 'What have you built?'}
						<br />
						{row.built}
					</p>
					{row.clients !== null ? (
						<p css={{ whiteSpace: 'pre-wrap' }}>
							Who do you work with?
							<br />
							{row.clients}
						</p>
					) : null}
					<p css={descriptionCss}>
						Submitted <time dateTime={row.submittedAt}>{row.submittedAt}</time>{' '}
						·{' '}
						{row.clients === null ? (
							'Legacy application'
						) : row.acceptedAt ? (
							<span>
								Accepted <time dateTime={row.acceptedAt}>{row.acceptedAt}</time>
							</span>
						) : (
							'Pending'
						)}
					</p>
				</article>
			))}
			{payload.next ? (
				<TextLink href={'/admin/partners?before=' + payload.next}>
					Older applications
				</TextLink>
			) : null}
		</section>
	)
}
