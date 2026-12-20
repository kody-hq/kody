import { css } from '@tokenami/css'
import { useState } from 'react'
import type { QueryKey, UseQueryOptions } from '@tanstack/react-query'

import {
	buildAdminEmailHtmlPreviewDocument,
	emailHtmlPreviewSandbox,
} from '#client/email-html-preview.ts'
import { PageSection } from './page-section.tsx'
import { Tab, TabList, TabPanel, Tabs } from './tabs.tsx'

const [emailBodyPreClass] = css.compose({
	'--margin': 0,
	'--white-space': 'pre-wrap',
	'--overflow-x': 'auto',
})()

const [emailBodyEmptyClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()

const [emailHtmlPreviewIframeClass] = css.compose({
	'--display': 'block',
	'--width': '100%',
	'--min-height': '24rem',
	'--border': '1px solid var(--color_border)',
	'--border-radius': 'var(--radius_md)',
	'--background': 'var(--color_surface)',
})()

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
						className={emailHtmlPreviewIframeClass}
					/>
				) : (
					<p className={emailBodyEmptyClass}>
						No HTML body exists for this message.
					</p>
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
								<pre className={emailBodyPreClass}>{text}</pre>
							) : (
								<p className={emailBodyEmptyClass}>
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
						<pre className={emailBodyPreClass}>{html}</pre>
					) : (
						<p className={emailBodyEmptyClass}>
							No HTML body exists for this message.
						</p>
					)
				) : null}
			</TabPanel>
		</Tabs>
	)
}
