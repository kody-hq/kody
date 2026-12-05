/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import type { QueryKey, UseQueryOptions } from '@tanstack/react-query'
import type { CSSObject } from '@emotion/react'
import {
	buildAdminEmailHtmlPreviewDocument,
	emailHtmlPreviewSandbox,
} from '#client/email-html-preview.ts'
import { colors, radius } from '#universal/styles/tokens.ts'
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
	return (
		<Tabs activeTab={tab} onActiveTabChange={setTab}>
			<TabList aria-label="Email body">
				<Tab name="html">HTML</Tab>
				<Tab name="text">Text</Tab>
				<Tab name="source">HTML Source</Tab>
			</TabList>
			<TabPanel name="html">
				{html ? (
					<iframe
						title="Email HTML preview"
						sandbox={emailHtmlPreviewSandbox}
						referrerPolicy="no-referrer"
						srcDoc={buildAdminEmailHtmlPreviewDocument(html)}
						css={emailHtmlPreviewIframeCss}
					/>
				) : (
					<p css={emailBodyEmptyCss}>No HTML body exists for this message.</p>
				)}
			</TabPanel>
			<TabPanel name="text">
				{tab === 'text' ? (
					<PageSection
						query={textQuery}
						label="Message text"
						minBlockSize="2rem"
						placeholder={null}
					>
						{(text) =>
							text ? (
								<pre css={emailBodyPreCss}>{text}</pre>
							) : (
								<p css={emailBodyEmptyCss}>
									No text body exists for this message.
								</p>
							)
						}
					</PageSection>
				) : null}
			</TabPanel>
			<TabPanel name="source">
				{tab === 'source' ? (
					html ? (
						<pre css={emailBodyPreCss}>{html}</pre>
					) : (
						<p css={emailBodyEmptyCss}>No HTML body exists for this message.</p>
					)
				) : null}
			</TabPanel>
		</Tabs>
	)
}
