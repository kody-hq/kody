/** @jsxImportSource @emotion/react */
import { useState, type ReactNode } from 'react'
import { Tab, TabList, TabPanel, Tabs } from '../../components/tabs.tsx'
import {
	DbDemo,
	FormDemo,
	HotkeysDemo,
	PacerDemo,
	QueryDemo,
	RouterDemo,
	StoreDemo,
	TableDemo,
	VirtualDemo,
} from './library-demos.tsx'
import { tanstackLibraries, type TanStackLibraryId } from './libraries.ts'

const demos: Record<TanStackLibraryId, () => ReactNode> = {
	router: () => <RouterDemo />,
	query: () => <QueryDemo />,
	form: () => <FormDemo />,
	table: () => <TableDemo />,
	virtual: () => <VirtualDemo />,
	store: () => <StoreDemo />,
	pacer: () => <PacerDemo />,
	db: () => <DbDemo />,
	hotkeys: () => <HotkeysDemo />,
}

/** Demos that run the real library on this page. */
const liveOnThisPage: ReadonlySet<TanStackLibraryId> = new Set([
	'query',
	'table',
	'virtual',
])

function isLibraryId(value: string): value is TanStackLibraryId {
	return tanstackLibraries.some((library) => library.id === value)
}

/**
 * The shared Tabs over the nine libraries. `tanstack.css` keeps every panel
 * in one grid cell even when `TabPanel` marks it `hidden` (hidden panels are
 * `visibility: hidden` and `inert`), so the playground is always as tall as
 * its tallest panel and switching tabs never moves the page.
 */
export function LibraryPlayground() {
	const [active, setActive] = useState<TanStackLibraryId>('router')
	const [shot, setShot] = useState(0)
	return (
		<Tabs
			size="lg"
			className="ts-playground"
			activeTab={active}
			onActiveTabChange={(next) => {
				if (!isLibraryId(next)) return
				setActive(next)
				setShot((value) => value + 1)
			}}
		>
			<TabList aria-label="TanStack libraries" className="ts-tabs">
				{tanstackLibraries.map((library) => (
					<Tab key={library.id} name={library.id} className="ts-tab">
						{library.name}
						{library.inStarter ? (
							<span className="ts-tab-dot">
								<span className="visually-hidden">, in the starter</span>
							</span>
						) : null}
					</Tab>
				))}
			</TabList>
			<p className="ts-tabs-key">
				<span className="ts-tab-dot" aria-hidden="true"></span> In the app
				starter
			</p>
			<div className="ts-panels">
				{tanstackLibraries.map((library) => {
					const selected = library.id === active
					return (
						<TabPanel
							key={library.id}
							name={library.id}
							className="ts-panel"
							inert={!selected}
						>
							<div
								className="ts-panel-info"
								key={selected ? `info-${shot}` : 'info'}
							>
								<h3>TanStack {library.name}</h3>
								<p className="ts-panel-job">{library.job}.</p>
								<p className="ts-panel-pkg">
									<code>
										{library.packageName}@{library.version}
									</code>
								</p>
								<p className="ts-panel-how">
									{library.inStarter
										? 'Already wired up in the app starter.'
										: 'Add it to dependencies. Kody bundles it on publish.'}
								</p>
								<pre className="ts-snippet">
									<code>{library.snippet}</code>
								</pre>
							</div>
							<div className="ts-panel-demo">
								<span className="example">
									{liveOnThisPage.has(library.id)
										? `Live: runs ${library.packageName} on this page`
										: 'Interactive illustration'}
								</span>
								{demos[library.id]()}
							</div>
						</TabPanel>
					)
				})}
			</div>
		</Tabs>
	)
}
