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
						{row.company ? ' · ' + row.company : null}
					</p>
					<TextLink href={'mailto:' + row.email}>{row.email}</TextLink>
					<p css={{ whiteSpace: 'pre-wrap' }}>{row.note}</p>
					<p css={descriptionCss}>
						Submitted <time dateTime={row.submittedAt}>{row.submittedAt}</time>{' '}
						· Approved <time dateTime={row.approvedAt}>{row.approvedAt}</time>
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
