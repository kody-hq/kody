import {
	createContext,
	useContext,
	useMemo,
	useState,
	type ReactNode,
	type ComponentProps,
	type MouseEvent,
	type ToggleEvent,
} from 'react'
import {
	useRouter,
	useRouterState,
	type ParsedLocation,
} from '@tanstack/react-router'
import { BackLink } from '../components/back-link.tsx'
import { useExternalInstanceSync } from '../lib/primitives.ts'

type Entry = {
	key: string
	href: string
	values: Map<string, unknown>
}
type ListHistory = {
	entry: Entry
	previous?: Entry
}
const ListContext = createContext<ListHistory | null>(null)

/**
 * Router restores scroll by history entry. Keep local list controls for the
 * same entry so the rows are in place before Router restores that scroll.
 * Only keep UI state in memory, never records or form values.
 */
export function ListHistoryProvider({
	location: pageLocation,
	children,
}: {
	location: ParsedLocation
	children: ReactNode
}) {
	const [entries] = useState(() => new Map<number, Entry>())
	// The first match comes from SSR, whose history key and index belong to
	// the server. Read the browser entry for the page that is actually mounted.
	// During a pending load the previous page still owns its controls.
	const location = useRouterState({
		select: (state) =>
			state.location.pathname === pageLocation.pathname &&
			state.location.searchStr === pageLocation.searchStr
				? state.location
				: (state.resolvedLocation ?? pageLocation),
	})
	const index = location.state.__TSR_index
	const key = location.state.__TSR_key ?? location.href
	const href = location.href
	const history = useMemo(() => {
		const saved = entries.get(index)
		return {
			entry:
				saved?.key === key && saved.href === href
					? saved
					: { key, href, values: new Map<string, unknown>() },
			previous: entries.get(index - 1),
		}
	}, [entries, index, key, href])
	useExternalInstanceSync(() => {
		entries.delete(index)
		entries.set(index, history.entry)
		if (entries.size > 50) entries.delete(entries.keys().next().value!)
	}, [entries, index, history])
	return <ListContext.Provider value={history}>{children}</ListContext.Provider>
}

export function useListState<T>(
	name: string | undefined,
	initial: T | (() => T),
) {
	const values = useContext(ListContext)?.entry.values
	const state = useState<T>(() => {
		if (name && values?.has(name)) return values.get(name) as T
		return typeof initial === 'function' ? (initial as () => T)() : initial
	})
	const [value] = state
	useExternalInstanceSync(() => {
		if (name) values?.set(name, value)
	}, [name, values, value])
	return state
}

/** Open help or summaries above the table affect the position of every row. */
export function useListDisclosure(name: string) {
	const [open, setOpen] = useListState(name, false)
	return {
		open,
		onToggle: (event: ToggleEvent<HTMLDetailsElement>) =>
			setOpen(event.currentTarget.open),
	}
}

export function recordHref(href: string, key: string, value: string | null) {
	const url = new URL(href, 'https://kody.local')
	if (value === null) url.searchParams.delete(key)
	else url.searchParams.set(key, value)
	return url.pathname + url.search
}

/** Carry only list controls out of a prefilled create or approval form. */
export function listSearchParams(href: string, keys: ReadonlyArray<string>) {
	const params = new URL(href, 'https://kody.local').searchParams
	const search = new URLSearchParams()
	for (const [key, value] of params) {
		if (keys.includes(key)) search.append(key, value)
	}
	return search.size ? `?${search}` : ''
}

// Older links store the selected id in search instead of the pathname.
function listDestination(href: string) {
	const url = new URL(href, 'https://kody.local')
	if (!url.searchParams.has('selected')) return href
	url.searchParams.delete('selected')
	return url.pathname + url.search + url.hash
}

function normalized(href: string) {
	const url = new URL(href, 'https://kody.local')
	url.searchParams.sort()
	return url.pathname + url.search
}

/** A copied detail URL has no list behind it. Never go back to an unrelated page. */
function usePreviousList() {
	const previous = useContext(ListContext)?.previous
	return (href: string) =>
		previous && normalized(previous.href) === normalized(href)
}

export function useReturnToList() {
	const router = useRouter()
	const isPreviousList = usePreviousList()
	return (destination: string) => {
		const href = listDestination(destination)
		if (isPreviousList(href)) {
			router.history.back()
			return
		}
		return router.navigate({ href, replace: true })
	}
}

/** A read-only record can have more filters than its Manage link carries. */
export function useRecordBackLink(
	destination: string,
	keepPreviousSearch = false,
) {
	const previous = useContext(ListContext)?.previous
	const fallback = listDestination(destination)
	const href =
		keepPreviousSearch &&
		previous &&
		new URL(previous.href, 'https://kody.local').pathname ===
			new URL(fallback, 'https://kody.local').pathname
			? previous.href
			: fallback
	const router = useRouter()
	const isPreviousList = usePreviousList()
	return {
		href,
		onClick(event: MouseEvent<HTMLAnchorElement>) {
			if (
				event.button ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey ||
				event.defaultPrevented ||
				!isPreviousList(href)
			)
				return
			event.preventDefault()
			router.history.back()
		},
	}
}

export function RecordBackLink({
	href,
	...props
}: Omit<ComponentProps<typeof BackLink>, 'onClick'> & { href: string }) {
	const link = useRecordBackLink(href)
	return <BackLink data-record-back resetScroll {...props} {...link} />
}
