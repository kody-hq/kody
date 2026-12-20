import { expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Tab, TabList, TabPanel, Tabs } from './tabs.tsx'

test.each(['segmented', 'underline'] as const)(
	'%s tabs preserve caller classes, native styles and selected state during SSR',
	(variant) => {
		const html = renderToStaticMarkup(
			<Tabs variant={variant} defaultActiveTab="one" className="views">
				<TabList aria-label="Views" className="choices">
					<Tab name="one" className="first" style={{ opacity: 0.9 }}>
						Overview
					</Tab>
					<Tab name="two">Details</Tab>
				</TabList>
				<TabPanel name="one" className="body">
					First
				</TabPanel>
				<TabPanel name="two">Second</TabPanel>
			</Tabs>,
		)
		for (const name of ['views', 'choices', 'first', 'body']) {
			expect(html).toMatch(new RegExp(`class="[^"]*\\b${name}\\b[^"]*"`))
		}
		expect(html).toContain('opacity:0.9')
		expect(html).toMatch(/aria-selected="true"[^>]*>Overview/)
		expect(html).toMatch(/aria-selected="false"[^>]*>Details/)
		expect(html).toMatch(/hidden=""[^>]*>Second/)
		expect(html).not.toContain('<style')
	},
)
