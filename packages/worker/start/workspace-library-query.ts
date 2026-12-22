import { createPageQuery } from './page-query.ts'
import { loadWorkspaceLibrary } from '#start/server/org-management'

export const workspaceLibraryQuery = createPageQuery(
	'loadWorkspaceLibrary',
	loadWorkspaceLibrary,
	{ freshAuthorization: true, staleTime: 10_000 },
)
export type WorkspaceLibrary = Awaited<ReturnType<typeof loadWorkspaceLibrary>>
export type SavedWork = WorkspaceLibrary['items'][number]
