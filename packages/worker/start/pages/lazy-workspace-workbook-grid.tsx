import { lazy, Suspense, type ComponentProps } from 'react'
import { LoadingIndicator } from '../components/loading-indicator.tsx'

const WorkbookGrid = lazy(() =>
	import('./workspace-workbook-grid.tsx').then((module) => ({
		default: module.WorkspaceWorkbookGrid,
	})),
)

export function WorkspaceWorkbookGrid(
	props: ComponentProps<typeof WorkbookGrid>,
) {
	return (
		<Suspense fallback={<LoadingIndicator label="Loading workbook" />}>
			<WorkbookGrid {...props} />
		</Suspense>
	)
}
