import { createFileRoute } from '@tanstack/react-router'
import { ListHistoryProvider } from '../pages/record-navigation.tsx'
import { WorkspaceRouteLayout } from '../components/workspace-layout.tsx'
import { SidebarPreferencesProvider } from '../components/sidebar-preferences.tsx'
import { readSidebarPreferences } from '../server/sidebar-preferences.ts'

export const Route = createFileRoute('/_app')({
	staticData: { workspaceLayout: 'private' },
	beforeLoad: () => ({ sidebarPreferences: readSidebarPreferences() }),
	component: AppWorkspace,
})

function AppWorkspace() {
	const { sidebarPreferences, actorKey, pageLocation } = Route.useRouteContext()
	return (
		<SidebarPreferencesProvider value={sidebarPreferences}>
			<ListHistoryProvider key={actorKey} location={pageLocation}>
				<WorkspaceRouteLayout />
			</ListHistoryProvider>
		</SidebarPreferencesProvider>
	)
}
