import { css } from '@tokenami/css'
import { useState, type ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { Input } from '../components/input.tsx'
import { Toolbar } from '../components/layout.tsx'

const defaultLimit = 25

/**
 * Client-side search and a "Show all" cap for lists that arrive whole from
 * the loader (members, invites, teams). Small lists render unchanged.
 */
export function useListWindow<T>(
	items: ReadonlyArray<T>,
	searchText: (item: T) => string,
	limit = defaultLimit,
) {
	const [query, setQuery] = useState('')
	const [showAll, setShowAll] = useState(false)
	const needle = query.trim().toLowerCase()
	const matched = needle
		? items.filter((item) => searchText(item).toLowerCase().includes(needle))
		: [...items]
	const shown = showAll ? matched : matched.slice(0, limit)
	return {
		query,
		setQuery,
		showAll,
		setShowAll,
		matched,
		shown,
		total: items.length,
		searchable: items.length > limit,
		hidden: matched.length - shown.length,
	}
}

type ListWindow = ReturnType<typeof useListWindow>

/** Search above the list; renders nothing while the list is short. */
export function ListWindowToolbar(props: {
	window: ListWindow
	label: string
	noun: string
}) {
	const { window: list } = props
	if (!list.searchable) return null
	return (
		<Toolbar
			search={
				<Input
					type="search"
					size="sm"
					aria-label={props.label}
					placeholder={props.label}
					value={list.query}
					onChange={(event) => list.setQuery(event.currentTarget.value)}
				/>
			}
			count={`Showing ${list.shown.length} of ${list.matched.length === list.total ? list.total : `${list.matched.length} matching`} ${props.noun}`}
		/>
	)
}

/** "Show all (N)" under a capped list. */
export function ListWindowMore(props: { window: ListWindow }): ReactNode {
	const { window: list } = props
	if (list.hidden > 0) {
		return (
			<Button
				type="button"
				variant="secondary"
				size="sm"
				{...css({ '--justify-self': 'start' })}
				onClick={() => list.setShowAll(true)}
			>
				Show all ({list.matched.length})
			</Button>
		)
	}
	if (list.showAll && list.searchable) {
		return (
			<Button
				type="button"
				variant="ghost"
				size="sm"
				{...css({ '--justify-self': 'start' })}
				onClick={() => list.setShowAll(false)}
			>
				Show fewer
			</Button>
		)
	}
	return null
}
