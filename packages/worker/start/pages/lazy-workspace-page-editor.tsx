import { lazy, Suspense, type ComponentProps } from 'react'
import { LoadingIndicator } from '../components/loading-indicator.tsx'

const PageEditor = lazy(() =>
	import('./workspace-page-editor.tsx').then((module) => ({
		default: module.WorkspacePageEditor,
	})),
)

export function WorkspacePageEditor(props: ComponentProps<typeof PageEditor>) {
	return (
		<Suspense fallback={<LoadingIndicator label="Loading page" />}>
			<PageEditor {...props} />
		</Suspense>
	)
}
