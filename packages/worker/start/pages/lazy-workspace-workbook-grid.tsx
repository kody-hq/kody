import { lazy, Suspense, type ComponentProps } from 'react'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useHydrated } from '../components/use-hydrated.ts'

type WorkspaceWorkbookGridProps = ComponentProps<
	typeof import('./workspace-workbook-grid.tsx').WorkspaceWorkbookGrid
>

const WorkbookGrid = import.meta.env.SSR
	? null
	: lazy(() =>
			import('./workspace-workbook-grid.tsx').then((module) => ({
				default: module.WorkspaceWorkbookGrid,
			})),
		)

export function WorkspaceWorkbookGrid(props: WorkspaceWorkbookGridProps) {
	const hydrated = useHydrated()
	if (!WorkbookGrid || !hydrated) {
		return <LoadingIndicator label="Loading workbook" />
	}
	return (
		<Suspense fallback={<LoadingIndicator label="Loading workbook" />}>
			<WorkbookGrid {...props} />
		</Suspense>
	)
}
