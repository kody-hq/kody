/**
 * The TanStack libraries `/with/tanstack` shows. Only libraries proven to work
 * in a Kody package app are listed:
 *
 * - Router, Query and Form ship in `@kody/app-starter` (its `package.json`,
 *   `app/router.tsx`, `app/routes/items.tsx`).
 * - The rest are ordinary npm dependencies. Publish bundles them with plain
 *   esbuild and no framework plugins (decision 0057; `kody.app.client` is
 *   ESM `es2022` with npm dependencies inlined, `docs/guides/package-apps.md`).
 *   Each was bundled that way at the version below, server-rendered in
 *   workerd, and exercised in a browser alongside React 19.
 *
 * Not listed: TanStack Start (needs a Vite build step, decision 0098), Ranger
 * (no React 19 peer support at 0.0.5) and AI (needs a provider adapter and
 * key; not proven end to end).
 */
export type TanStackLibraryId =
	| 'router'
	| 'query'
	| 'form'
	| 'table'
	| 'virtual'
	| 'store'
	| 'pacer'
	| 'db'
	| 'hotkeys'

export type TanStackLibrary = {
	id: TanStackLibraryId
	name: string
	packageName: string
	version: string
	inStarter: boolean
	/** One short line: what the library does in an app. */
	job: string
	/** A short, real usage snippet. Lines stay under 46 characters. */
	snippet: string
}

export const tanstackLibraries: ReadonlyArray<TanStackLibrary> = [
	{
		id: 'router',
		name: 'Router',
		packageName: '@tanstack/react-router',
		version: '1.170.38',
		inStarter: true,
		job: 'Type-safe routes and search params',
		snippet: `const itemsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/items',
  validateSearch: (s) => ({
    sort: s.sort === 'old' ? 'old' : 'new',
  }),
})`,
	},
	{
		id: 'query',
		name: 'Query',
		packageName: '@tanstack/react-query',
		version: '5.90.21',
		inStarter: true,
		job: 'Cached server state and mutations',
		snippet: `const { data, isFetching } = useQuery({
  queryKey: ['items'],
  queryFn: () => api.listItems(),
})

queryClient.invalidateQueries({
  queryKey: ['items'],
})`,
	},
	{
		id: 'form',
		name: 'Form',
		packageName: '@tanstack/react-form',
		version: '1.33.4',
		inStarter: true,
		job: 'Typed fields and validation',
		snippet: `<form.Field
  name="name"
  validators={{
    onChange: ({ value }) =>
      /^[a-z][a-z0-9-]{2,}$/.test(value)
        ? undefined
        : 'Use 3+ lowercase letters',
  }}
/>`,
	},
	{
		id: 'table',
		name: 'Table',
		packageName: '@tanstack/react-table',
		version: '9.3.1',
		inStarter: false,
		job: 'Headless sorting, filtering, paging',
		snippet: `const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { text: sortFn_text },
})
const table = useTable({
  features, columns, data,
})`,
	},
	{
		id: 'virtual',
		name: 'Virtual',
		packageName: '@tanstack/react-virtual',
		version: '3.14.33',
		inStarter: false,
		job: 'Render 10,000 rows, keep 20 in the DOM',
		snippet: `const rows = useVirtualizer({
  count: 10_000,
  getScrollElement: () => scroller,
  estimateSize: () => 36,
})

rows.scrollToIndex(9_000)`,
	},
	{
		id: 'store',
		name: 'Store',
		packageName: '@tanstack/react-store',
		version: '0.11.4',
		inStarter: false,
		job: 'Shared state without a provider',
		snippet: `const cart = createStore({ count: 0 })

// Any component, anywhere:
const count = useSelector(
  cart, (state) => state.count,
)
cart.setState((s) => ({ count: s.count + 1 }))`,
	},
	{
		id: 'pacer',
		name: 'Pacer',
		packageName: '@tanstack/react-pacer',
		version: '0.24.1',
		inStarter: false,
		job: 'Debounce, throttle and rate limits',
		snippet: `const [search, setSearch] = useState('')
const [query] = useDebouncedValue(
  search, { wait: 400 },
)

// query updates 400 ms after typing stops`,
	},
	{
		id: 'db',
		name: 'DB',
		packageName: '@tanstack/react-db',
		version: '1.0.0-rc.1.7',
		inStarter: false,
		job: 'Live queries with instant updates',
		snippet: `const { data: open } = useLiveQuery({
  query: (q) => q
    .from({ task: tasks })
    .where(({ task }) => eq(task.done, false)),
})

tasks.update(id, (t) => { t.done = true })`,
	},
	{
		id: 'hotkeys',
		name: 'Hotkeys',
		packageName: '@tanstack/react-hotkeys',
		version: '0.35.0',
		inStarter: false,
		job: 'Keyboard shortcuts with scopes',
		snippet: `useHotkey('Mod+S', () => save(), {
  target: editor,
})
useHotkey('Mod+Enter', () => publish(), {
  target: editor,
})`,
	},
]

export const starterLibraryIds = tanstackLibraries
	.filter((library) => library.inStarter)
	.map((library) => library.id)
