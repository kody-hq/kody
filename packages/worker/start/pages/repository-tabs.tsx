/** @jsxImportSource @emotion/react */
import type { ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { routes } from '#universal/routes.ts'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'

export function RepositoryTabs({
	orgSlug,
	active,
	search,
	children,
}: {
	orgSlug: string
	active: 'repositories' | 'open-merge-requests' | 'builds'
	search?: Record<string, unknown>
	children: ReactNode
}) {
	const navigate = useNavigate()
	return (
		<Tabs
			variant="underline"
			activeTab={active}
			onActiveTabChange={(tab) => {
				if (tab === active) return
				if (tab === 'builds') {
					void navigate({ href: routes.orgBuilds.href({ orgSlug }) })
					return
				}
				void navigate({
					to: routes.orgRepositories.href({ orgSlug }),
					search: { ...search, tab: tab === 'repositories' ? undefined : tab },
					resetScroll: active === 'builds',
				})
			}}
		>
			<TabList aria-label="Repository views">
				<Tab name="repositories">Repositories</Tab>
				<Tab name="open-merge-requests">Open Merge Requests</Tab>
				<Tab name="builds">Builds</Tab>
			</TabList>
			{['repositories', 'open-merge-requests', 'builds'].map((tab) => (
				<TabPanel key={tab} name={tab}>
					{tab === active ? children : null}
				</TabPanel>
			))}
		</Tabs>
	)
}
