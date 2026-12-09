/** @jsxImportSource @emotion/react */
import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
	createSortedRowModel,
	rowSortingFeature,
	sortFn_text,
	tableFeatures,
	useTable,
	type ColumnDef,
	type SortingState,
} from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Button } from '../../components/button.tsx'
import { Checkbox } from '../../components/choice-controls.tsx'
import { Input, Textarea } from '../../components/input.tsx'
import { Table } from '../../components/table.tsx'
import { useResourceLifetime } from '../../lib/primitives.ts'
import { tanstackLibraries, type TanStackLibrary } from './libraries.ts'

/**
 * One small demo per library for the `/with/tanstack` playground. Query,
 * Table and Virtual run the real libraries on this page. The others are
 * illustrations of what the library does in an app (the site does not
 * depend on them). Every demo has a fixed footprint: states swap inside
 * reserved space, so nothing moves the page.
 */

function DemoWindow(props: {
	url: string
	live?: string
	children: ReactNode
}) {
	return (
		<div className="ts-demo">
			<div className="ts-demo-chrome">
				<span className="ts-dots" aria-hidden="true"></span>
				<span className="ts-demo-url">{props.url}</span>
				{props.live ? (
					<span
						className="ts-demo-live"
						title={`Runs @tanstack/${props.live} on this page`}
					>
						Live
					</span>
				) : null}
			</div>
			<div className="ts-demo-body">{props.children}</div>
		</div>
	)
}

/* ---------- Router (illustration) ---------- */

type RouterView = 'home' | 'items' | 'account'
const routerItems = [
	{ text: 'Ship the TanStack app', age: 1 },
	{ text: 'Add a route', age: 2 },
	{ text: 'Pick theme tokens', age: 3 },
] as const

export function RouterDemo() {
	const [view, setView] = useState<RouterView>('items')
	const [sort, setSort] = useState<'new' | 'old'>('new')
	const [shot, setShot] = useState(0)
	const path = view === 'home' ? '/' : `/${view}`
	const url = `my-app--you.kody.run${path}${view === 'items' ? `?sort=${sort}` : ''}`
	const go = (next: RouterView) => {
		setView(next)
		setShot((value) => value + 1)
	}
	const sorted = [...routerItems].sort((a, b) =>
		sort === 'new' ? a.age - b.age : b.age - a.age,
	)
	return (
		<DemoWindow url={url}>
			<span className="ts-nav-progress" key={shot} aria-hidden="true"></span>
			<nav className="ts-mini-nav" aria-label="Demo app">
				{(['home', 'items', 'account'] as const).map((id) => (
					<Button
						key={id}
						type="button"
						size="xs"
						variant={view === id ? 'primary' : 'ghost'}
						aria-pressed={view === id}
						onClick={() => {
							go(id)
						}}
					>
						{id === 'home' ? 'Home' : id === 'items' ? 'List' : 'Account'}
					</Button>
				))}
			</nav>
			<div className="ts-stack" key={`${view}-${shot}`}>
				<div className="ts-view" data-show={view === 'home' ? '' : undefined}>
					<strong>Start here</strong>
					<p>Each route is a typed object, so links and params are checked.</p>
				</div>
				<div className="ts-view" data-show={view === 'items' ? '' : undefined}>
					<div className="ts-view-head">
						<strong>Your list</strong>
						<span className="ts-seg" role="group" aria-label="Sort">
							{(['new', 'old'] as const).map((value) => (
								<Button
									key={value}
									type="button"
									size="xs"
									variant={sort === value ? 'secondary' : 'ghost'}
									aria-pressed={sort === value}
									onClick={() => {
										setSort(value)
										setShot((v) => v + 1)
									}}
									disabled={view !== 'items'}
								>
									{value === 'new' ? 'Newest' : 'Oldest'}
								</Button>
							))}
						</span>
					</div>
					<ol className="ts-rows">
						{sorted.map((item) => (
							<li key={item.text}>{item.text}</li>
						))}
					</ol>
				</div>
				<div
					className="ts-view"
					data-show={view === 'account' ? '' : undefined}
				>
					<strong>Account</strong>
					<p>Signed in with Kody as you.</p>
				</div>
			</div>
			<p className="ts-demo-note">
				{view === 'items' ? `search: { sort: '${sort}' }` : `route: '${path}'`}
			</p>
		</DemoWindow>
	)
}

/* ---------- Query (real) ---------- */

const releaseNames = ['v1.0 shipped', 'Dark mode', 'Search', 'Offline list']

export function QueryDemo() {
	const queryClient = useQueryClient()
	const fetches = useRef(0)
	const [readers, setReaders] = useState(1)
	const query = useQuery({
		queryKey: ['with-tanstack-demo', 'releases'],
		queryFn: async () => {
			fetches.current += 1
			const run = fetches.current
			await new Promise((resolve) => setTimeout(resolve, 900))
			return { run, items: releaseNames.slice(0, 2 + (run % 3)) }
		},
		staleTime: 60_000,
	})
	const status = query.isFetching
		? 'fetching'
		: query.isSuccess
			? 'fresh'
			: 'pending'
	return (
		<DemoWindow url="my-app--you.kody.run/releases" live="react-query">
			<div className="ts-view-head">
				<strong>Releases</strong>
				<span className="ts-pill" data-tone={status}>
					{status === 'fetching'
						? 'Fetching…'
						: status === 'fresh'
							? 'Cached'
							: 'Loading…'}
				</span>
			</div>
			<span
				className="ts-fetch-bar"
				data-on={query.isFetching ? '' : undefined}
				aria-hidden="true"
			></span>
			<div className="ts-readers">
				{[0, 1, 2].map((index) => (
					<div
						className="ts-reader"
						key={index}
						data-show={index < readers ? '' : undefined}
					>
						<small>Component {index + 1}</small>
						<span>
							{query.data
								? `${query.data.items.length} releases · fetch #${query.data.run}`
								: 'Waiting for data'}
						</span>
					</div>
				))}
			</div>
			<div className="ts-demo-actions">
				<Button
					type="button"
					size="xs"
					variant="secondary"
					disabled={readers >= 3}
					onClick={() => {
						setReaders((value) => Math.min(3, value + 1))
					}}
				>
					Add a reader
				</Button>
				<Button
					type="button"
					size="xs"
					variant="secondary"
					onClick={() => {
						void queryClient.invalidateQueries({
							queryKey: ['with-tanstack-demo', 'releases'],
						})
					}}
				>
					Invalidate
				</Button>
			</div>
			<p className="ts-demo-note" aria-live="polite">
				{`${readers} ${readers === 1 ? 'reader' : 'readers'}, ${query.data?.run ?? 0} ${query.data?.run === 1 ? 'fetch' : 'fetches'}. Readers share one cache entry.`}
			</p>
		</DemoWindow>
	)
}

/* ---------- Form (illustration) ---------- */

function validateName(value: string) {
	if (!value) return 'Name your app'
	if (!/^[a-z][a-z0-9-]*$/.test(value))
		return 'Lowercase letters, numbers and dashes'
	if (value.length < 3) return 'At least 3 characters'
	return undefined
}

export function FormDemo() {
	const [name, setName] = useState('my app')
	const [touched, setTouched] = useState(true)
	const [checking, setChecking] = useState(false)
	const [taken, setTaken] = useState(false)
	const [created, setCreated] = useState<string | null>(null)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	useResourceLifetime(
		() => () => {
			if (timer.current) clearTimeout(timer.current)
		},
		[],
	)
	const error = validateName(name) ?? (taken ? 'Taken in your org' : undefined)
	function change(value: string) {
		setName(value)
		setTouched(true)
		setCreated(null)
		setTaken(false)
		if (timer.current) clearTimeout(timer.current)
		if (validateName(value)) {
			setChecking(false)
			return
		}
		setChecking(true)
		timer.current = setTimeout(() => {
			setChecking(false)
			setTaken(value === 'my-app')
		}, 500)
	}
	const state = checking
		? 'Checking the name…'
		: error
			? error
			: `@you/${name} is free`
	return (
		<DemoWindow url="my-app--you.kody.run/new">
			<form
				className="ts-form"
				onSubmit={(event) => {
					event.preventDefault()
					if (!error && !checking) setCreated(name)
				}}
			>
				<label htmlFor="ts-form-name">App name</label>
				<Input
					id="ts-form-name"
					className="ts-input"
					value={name}
					autoComplete="off"
					spellCheck={false}
					aria-invalid={Boolean(touched && error)}
					aria-describedby="ts-form-state"
					onChange={(event) => {
						change(event.currentTarget.value)
					}}
				/>
				<p
					id="ts-form-state"
					className="ts-form-state"
					data-tone={checking ? 'busy' : error ? 'error' : 'ok'}
					aria-live="polite"
				>
					{state}
				</p>
				<div className="ts-demo-actions">
					<Button type="submit" size="xs" disabled={Boolean(error) || checking}>
						Create app
					</Button>
					<span
						className="ts-chip"
						data-on={!error && !checking ? '' : undefined}
					>
						canSubmit: {String(!error && !checking)}
					</span>
				</div>
				<p className="ts-demo-note" aria-live="polite">
					{created ? `Created @you/${created}` : 'Try “my-app”, then fix it.'}
				</p>
			</form>
		</DemoWindow>
	)
}

/* ---------- Table (real) ---------- */

const tableFeatureSet = tableFeatures({
	rowSortingFeature,
	sortedRowModel: createSortedRowModel(),
	sortFns: { text: sortFn_text },
})

type LibraryRow = Pick<TanStackLibrary, 'name' | 'job'> & { kind: string }
const libraryRows: Array<LibraryRow> = tanstackLibraries.map((library) => ({
	name: library.name,
	job: library.job,
	kind: library.inStarter ? 'Starter' : 'Add-on',
}))

const libraryColumns: Array<ColumnDef<typeof tableFeatureSet, LibraryRow>> = [
	{
		id: 'name',
		accessorFn: (row) => row.name,
		header: 'Library',
		sortFn: 'text',
	},
	{
		id: 'kind',
		accessorFn: (row) => row.kind,
		header: 'Comes as',
		sortFn: 'text',
	},
	{ id: 'job', accessorFn: (row) => row.job, header: 'Job', sortFn: 'text' },
]

export function TableDemo() {
	const [sorting, setSorting] = useState<SortingState>([
		{ id: 'name', desc: false },
	])
	const table = useTable({
		features: tableFeatureSet,
		columns: libraryColumns,
		data: libraryRows,
		state: { sorting },
		onSortingChange: setSorting,
		enableSortingRemoval: false,
	})
	return (
		<DemoWindow url="my-app--you.kody.run/libraries" live="react-table">
			<div className="ts-table-wrap">
				<Table className="ts-table" aria-label="TanStack libraries">
					<thead>
						{table.getHeaderGroups().map((group) => (
							<tr key={group.id}>
								{group.headers.map((header) => {
									const dir = header.column.getIsSorted()
									return (
										<th
											key={header.id}
											aria-sort={
												dir === 'asc'
													? 'ascending'
													: dir === 'desc'
														? 'descending'
														: 'none'
											}
										>
											{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- sortable column header */}
											<button
												type="button"
												className="ts-sort"
												onClick={header.column.getToggleSortingHandler()}
											>
												{String(header.column.columnDef.header)}
												<span className="ts-sort-icon" aria-hidden="true">
													{dir === 'asc' ? '↑' : dir === 'desc' ? '↓' : '↕'}
												</span>
											</button>
										</th>
									)
								})}
							</tr>
						))}
					</thead>
					<tbody key={JSON.stringify(sorting)}>
						{table.getRowModel().rows.map((row, index) => (
							<tr
								key={row.id}
								style={{ '--i': String(index) } as CSSProperties}
							>
								<td>{row.original.name}</td>
								<td>{row.original.kind}</td>
								<td>{row.original.job}</td>
							</tr>
						))}
					</tbody>
				</Table>
			</div>
			<p className="ts-demo-note">Click a column to sort.</p>
		</DemoWindow>
	)
}

/* ---------- Virtual (real) ---------- */

const virtualCount = 10_000
const virtualRowHeight = 34
const virtualHeight = 204

export function VirtualDemo() {
	const scroller = useRef<HTMLDivElement>(null)
	const rows = useVirtualizer({
		count: virtualCount,
		getScrollElement: () => scroller.current,
		estimateSize: () => virtualRowHeight,
		overscan: 4,
		initialRect: { width: 360, height: virtualHeight },
	})
	const items = rows.getVirtualItems()
	const first = items[0]?.index ?? 0
	return (
		<DemoWindow url="my-app--you.kody.run/log" live="react-virtual">
			<div
				ref={scroller}
				className="ts-virtual"
				// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable by keyboard
				tabIndex={0}
				role="region"
				aria-label="10,000 log rows"
				style={{ height: virtualHeight }}
			>
				<div
					className="ts-virtual-inner"
					style={{ height: rows.getTotalSize() }}
				>
					{items.map((item) => (
						<div
							key={item.key}
							className="ts-virtual-row"
							style={{
								height: virtualRowHeight,
								transform: `translateY(${item.start}px)`,
							}}
						>
							<span>Row {(item.index + 1).toLocaleString('en-US')}</span>
							<small>{item.index % 3 === 0 ? 'job ran' : 'item saved'}</small>
						</div>
					))}
				</div>
			</div>
			<div className="ts-demo-actions">
				<Button
					type="button"
					size="xs"
					variant="secondary"
					onClick={() => {
						rows.scrollToIndex(8_999, { align: 'start' })
					}}
				>
					Jump to row 9,000
				</Button>
				<Button
					type="button"
					size="xs"
					variant="ghost"
					onClick={() => {
						rows.scrollToIndex(0, { align: 'start' })
					}}
				>
					Back to top
				</Button>
			</div>
			<p className="ts-demo-note">
				{`${items.length} of ${virtualCount.toLocaleString('en-US')} rows in the DOM, from row ${(first + 1).toLocaleString('en-US')}.`}
			</p>
		</DemoWindow>
	)
}

/* ---------- Store (illustration) ---------- */

export function StoreDemo() {
	const [count, setCount] = useState(0)
	const [shot, setShot] = useState(0)
	const add = (amount: number) => {
		setCount((value) => Math.max(0, value + amount))
		setShot((value) => value + 1)
	}
	return (
		<DemoWindow url="my-app--you.kody.run/shop">
			<div className="ts-store">
				<div className="ts-store-part">
					<small>Header</small>
					<span className="ts-store-cart">
						Cart
						<span
							className="ts-badge"
							key={shot}
							data-pop={shot ? '' : undefined}
						>
							{count}
						</span>
					</span>
				</div>
				<div className="ts-store-part">
					<small>Product card</small>
					<strong>Sticker pack</strong>
					<div className="ts-demo-actions">
						<Button type="button" size="xs" onClick={() => add(1)}>
							Add to cart
						</Button>
						<Button
							type="button"
							size="xs"
							variant="ghost"
							disabled={count === 0}
							onClick={() => add(-1)}
						>
							Remove
						</Button>
					</div>
				</div>
				<div className="ts-store-part">
					<small>Checkout</small>
					<span className="ts-store-total" key={`t-${shot}`}>
						{count} {count === 1 ? 'item' : 'items'} · ${count * 4}
					</span>
				</div>
			</div>
			<p className="ts-demo-note" aria-live="polite">
				Three components read one store. No props, no provider.
			</p>
		</DemoWindow>
	)
}

/* ---------- Pacer (illustration) ---------- */

/** Cut at grapheme boundaries so an emoji or accent is never split. */
function shortenForStatus(text: string, max: number) {
	const graphemes = Array.from(
		new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
		(part) => part.segment,
	)
	return graphemes.length > max ? `${graphemes.slice(0, max).join('')}…` : text
}

const pacerWait = 400
const pacerSlots = 18
type PacerEvent = { id: number; kind: 'key' | 'run' }

export function PacerDemo() {
	const [text, setText] = useState('')
	const [query, setQuery] = useState('')
	const [keys, setKeys] = useState(0)
	const [runs, setRuns] = useState(0)
	const [events, setEvents] = useState<Array<PacerEvent>>([])
	const nextId = useRef(0)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	useResourceLifetime(
		() => () => {
			if (timer.current) clearTimeout(timer.current)
		},
		[],
	)
	const push = (kind: PacerEvent['kind']) => {
		nextId.current += 1
		const event = { id: nextId.current, kind }
		setEvents((list) => [...list, event].slice(-pacerSlots))
	}
	return (
		<DemoWindow url="my-app--you.kody.run/search">
			<label className="ts-label" htmlFor="ts-pacer-input">
				Search packages
			</label>
			<Input
				id="ts-pacer-input"
				className="ts-input"
				maxLength={40}
				value={text}
				placeholder="Type quickly…"
				autoComplete="off"
				onChange={(event) => {
					const value = event.currentTarget.value
					setText(value)
					setKeys((n) => n + 1)
					push('key')
					if (timer.current) clearTimeout(timer.current)
					timer.current = setTimeout(() => {
						setQuery(value)
						setRuns((n) => n + 1)
						push('run')
					}, pacerWait)
				}}
			/>
			<ol className="ts-timeline" aria-hidden="true">
				{Array.from({ length: pacerSlots }, (_, index) => {
					const event = events[index]
					return (
						<li
							key={event ? event.id : `empty-${index}`}
							data-kind={event?.kind}
						></li>
					)
				})}
			</ol>
			<div className="ts-counters">
				<span>
					<strong>{keys}</strong> keystrokes
				</span>
				<span>
					<strong>{runs}</strong> searches run
				</span>
			</div>
			<p className="ts-demo-note" aria-live="polite">
				{query
					? `Searched for “${shortenForStatus(query, 24)}”`
					: `Waits ${pacerWait} ms after the last key.`}
			</p>
		</DemoWindow>
	)
}

/* ---------- DB (illustration) ---------- */

const initialTasks = [
	{ id: 1, text: 'Fork the starter', done: true },
	{ id: 2, text: 'Add TanStack Table', done: false },
	{ id: 3, text: 'Schedule a job', done: false },
	{ id: 4, text: 'Publish', done: false },
]

export function DbDemo() {
	const [tasks, setTasks] = useState(initialTasks)
	const [shot, setShot] = useState<{ id: number; n: number } | null>(null)
	const open = tasks.filter((task) => !task.done)
	const done = tasks.filter((task) => task.done)
	const toggle = (id: number) => {
		setTasks((list) =>
			list.map((task) =>
				task.id === id ? { ...task, done: !task.done } : task,
			),
		)
		setShot((value) => ({ id, n: (value?.n ?? 0) + 1 }))
	}
	const column = (label: string, list: typeof tasks) => (
		<div className="ts-db-col">
			<small>
				{label} · {list.length}
			</small>
			<ul>
				{list.map((task) => (
					<li key={task.id}>
						<label
							className="ts-db-task"
							data-new={shot?.id === task.id ? '' : undefined}
							key={shot?.id === task.id ? shot.n : 0}
						>
							<Checkbox
								checked={task.done}
								onChange={() => {
									toggle(task.id)
								}}
							/>
							{task.text}
						</label>
					</li>
				))}
			</ul>
		</div>
	)
	return (
		<DemoWindow url="my-app--you.kody.run/tasks">
			<div className="ts-db">
				{column('Open', open)}
				{column('Done', done)}
			</div>
			<p className="ts-demo-note">
				Two live queries on one collection. Check a task and both update.
			</p>
		</DemoWindow>
	)
}

/* ---------- Hotkeys (illustration) ---------- */

export function HotkeysDemo() {
	const [last, setLast] = useState<{ label: string; n: number } | null>(null)
	const fire = (label: string) => {
		setLast((value) => ({ label, n: (value?.n ?? 0) + 1 }))
	}
	return (
		<DemoWindow url="my-app--you.kody.run/notes">
			<label className="ts-label" htmlFor="ts-hotkeys-editor">
				Notes (focus here, then press the keys)
			</label>
			<Textarea
				id="ts-hotkeys-editor"
				className="ts-input ts-editor"
				defaultValue={'Launch checklist\n- Add Hotkeys'}
				onKeyDown={(event) => {
					const mod = event.metaKey || event.ctrlKey
					if (!mod) return
					if (event.key.toLowerCase() === 's') {
						event.preventDefault()
						fire('Saved')
					} else if (event.key === 'Enter') {
						event.preventDefault()
						fire('Published')
					}
				}}
			/>
			<div className="ts-demo-actions">
				<Button
					type="button"
					size="xs"
					variant="secondary"
					onClick={() => fire('Saved')}
				>
					<kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>S</kbd> Save
				</Button>
				<Button
					type="button"
					size="xs"
					variant="secondary"
					onClick={() => fire('Published')}
				>
					<kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>Enter</kbd> Publish
				</Button>
			</div>
			<p className="ts-demo-note" aria-live="polite">
				<span
					className="ts-toast-inline"
					key={last?.n ?? 0}
					data-pop={last ? '' : undefined}
				>
					{last
						? `${last.label} (${last.n})`
						: 'Shortcuts only fire inside the editor.'}
				</span>
			</p>
		</DemoWindow>
	)
}
