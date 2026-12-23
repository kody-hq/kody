import { createContext, useState, useSyncExternalStore } from 'react'

export const tourSteps = [
	{
		target: 'home',
		title: 'Home',
		text: 'Pick up where you left off. Pin work you use often to keep it in the sidebar.',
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
		text: 'Check schedules in Jobs, review requests in Waiting or open the original Overview.',
	},
] as const

type GuideView = 'reference' | number | null
const dismissed = new Set<string>()
const change = 'kody:navigation-welcome'
function subscribe(refresh: () => void) {
	window.addEventListener(change, refresh)
	window.addEventListener('storage', refresh)
	return () => {
		window.removeEventListener(change, refresh)
		window.removeEventListener('storage', refresh)
	}
}

export function useWorkspaceGuide(username: string, path: string) {
	const key = 'kody:navigation-welcome:v1:' + username
	const [state, setState] = useState<{
		key: string
		path: string
		view: GuideView
	} | null>(null)
	if (state && (state.key !== key || state.path !== path)) setState(null)
	const view = state?.view ?? null
	const welcome = useSyncExternalStore(
		subscribe,
		() => {
			if (dismissed.has(key)) return false
			try {
				return !localStorage.getItem(key)
			} catch {
				return true
			}
		},
		() => false,
	)
	function dismiss() {
		dismissed.add(key)
		try {
			localStorage.setItem(key, 'seen')
		} catch {
			// The in-memory choice lasts until reload if storage is blocked.
		}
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
