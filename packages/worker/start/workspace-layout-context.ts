import { createContext, useContext } from 'react'
import { workspaceWorkName } from '#universal/identity-icon-leaf.ts'
import type { AppLauncher } from './app-launch.ts'

export const WorkspaceLayoutContext = createContext(false)
export const WorkspaceAppContext = createContext<AppLauncher | null>(null)

/** Public package pages and outside collaborators keep their existing links. */
export function useWorkspaceAppLink(
	username: string,
	kodyId: string | undefined,
	appHref: string | null | undefined,
) {
	const launcher = useContext(WorkspaceAppContext)
	if (!launcher || launcher.slug !== username || !kodyId || !appHref) return
	return launcher.link({ name: workspaceWorkName(kodyId), kodyId, appHref })
}
