import { createContext, useState, useSyncExternalStore } from 'react'

import { parseSidebarPreferences } from '#universal/sidebar-preferences.ts'
import {
	saveSidebarPreferences,
	useSidebarPreferences,
} from './components/sidebar-preferences.tsx'

export const tourSteps = [
	{
		target: 'home',
		title: 'Home',
		text: 'Pin frequently used work, check recent runs and see which jobs are coming up.',
	},
	{
		target: 'library',
		title: 'Library',
		text: 'Find saved work here. Use the Apps and Skills tabs to narrow the list.',
	},
	{
		target: 'Connections',
		title: 'Connections',
		text: 'Connect an agent, add a service or manage the credentials it uses.',
	},
	{
		target: 'Runs & activity',
		title: 'Runs & activity',
		text: 'Check schedules in Jobs, review requests in Waiting or inspect individual runs in Activity.',
	},
] as const

type GuideView = 'reference' | number | null
const dismissed = new Set<string>()
const change = 'kody:navigation-welcome'
function subscribe(refresh: () => void) {
	window.addEventListener(change, refresh)
	window.addEventListener('focus', refresh)
	return () => {
		window.removeEventListener(change, refresh)
		window.removeEventListener('focus', refresh)
	}
}

function dismissedNames() {
	try {
		return (
			parseSidebarPreferences(document.cookie).dismissedNavigationWelcome ?? []
		)
	} catch {
		return []
	}
}

export function useWorkspaceGuide(key: string, path: string) {
	const { dismissedNavigationWelcome } = useSidebarPreferences()
	const [state, setState] = useState<{
		key: string
		path: string
		view: GuideView
	} | null>(null)
	if (state && (state.key !== key || state.path !== path)) setState(null)
	const view = state?.view ?? null
	const welcome = useSyncExternalStore(
		subscribe,
		() => !dismissed.has(key) && !dismissedNames().includes(key),
		() => !dismissedNavigationWelcome?.includes(key),
	)
	function dismiss() {
		dismissed.add(key)
		const previous = dismissedNames()
		saveSidebarPreferences({
			dismissedNavigationWelcome: [
				...previous.filter((name) => name !== key),
				key,
			].slice(-8),
		})
		window.dispatchEvent(new Event(change))
	}
	function show(next: GuideView) {
		if (next === 0 && welcome) dismiss()
		setState(next === null ? null : { key, path, view: next })
	}
	return {
		welcome,
		dismiss,
		view,
		show,
		step: typeof view === 'number' ? tourSteps[view] : undefined,
	}
}

export const WorkspaceGuideContext = createContext<ReturnType<
	typeof useWorkspaceGuide
> | null>(null)
