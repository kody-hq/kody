/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import type { QueryKey, UseQueryOptions } from '@tanstack/react-query'
import type { CSSObject } from '@emotion/react'
import {
	buildAdminEmailHtmlPreviewDocument,
	emailHtmlPreviewSandbox,
} from '#client/email-html-preview.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { PageSection } from './page-section.tsx'
import { Tab, TabList, TabPanel, Tabs } from './tabs.tsx'

const emailBodyPreCss: CSSObject = {
	margin: 0,
	whiteSpace: 'pre-wrap',
	overflowX: 'auto',
}

const emailBodyEmptyCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
}

const emailHtmlPreviewIframeCss: CSSObject = {
	display: 'block',
	width: '100%',
	minHeight: '24rem',
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	background: colors.surface,
}

export function EmailMessageBody<TKey extends QueryKey>({
	html,
	textQuery,
}: {
	html: string | null
	textQuery: UseQueryOptions<string | null, Error, string | null, TKey>
}) {
	const [tab, setTab] = useState('html')
	const textBody = (
		<PageSection
			query={textQuery}
			label="Message text"
			minBlockSize="2rem"
			placeholder={null}
		>
			{(text) =>
				text ? (
					<pre
						css={{ ...emailBodyPreCss, fontFamily: 'inherit', lineHeight: 1.6 }}
					>
						{text}
					</pre>
				) : (
					<p css={emailBodyEmptyCss}>
						{html ? 'No plain text version.' : 'This message has no body.'}
					</p>
				)
			}
		</PageSection>
	)
	if (!html) {
		return (
			<section
				aria-label="Message body"
				css={{
					minWidth: 0,
					background: colors.surface,
					border: `1px solid ${colors.border}`,
					borderRadius: radius.md,
					padding: spacing.lg,
				}}
			>
				{textBody}
			</section>
		)
	}
	return (
		<Tabs activeTab={tab} onActiveTabChange={setTab}>
			<TabList aria-label="Email body">
				<Tab name="html">HTML</Tab>
				<Tab name="text">Text</Tab>
				<Tab name="source">HTML source</Tab>
			</TabList>
			<TabPanel name="html">
				<iframe
					title="Email HTML preview"
					sandbox={emailHtmlPreviewSandbox}
					referrerPolicy="no-referrer"
					srcDoc={buildAdminEmailHtmlPreviewDocument(html)}
					css={emailHtmlPreviewIframeCss}
				/>
			</TabPanel>
			<TabPanel name="text">{tab === 'text' ? textBody : null}</TabPanel>
			<TabPanel name="source">
				{tab === 'source' ? <pre css={emailBodyPreCss}>{html}</pre> : null}
			</TabPanel>
		</Tabs>
	)
}
