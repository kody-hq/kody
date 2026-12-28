import { useLoaderData } from '@tanstack/react-router'
import { useHydrated } from './use-hydrated.ts'

export function useHomeHref() {
	const loaded = useLoaderData({ from: '__root__' })
	// A rejected root loader can leave the error page without a personal slug.
	return useHydrated() &&
		window.kodyDesktop?.navigation.initialState?.platform === 'darwin'
		? (loaded?.desktopHomeHref ?? '/account/organizations')
		: '/'
}
