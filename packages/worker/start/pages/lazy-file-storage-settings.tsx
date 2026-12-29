/** @jsxImportSource @emotion/react */
import { lazy, Suspense, useState } from 'react'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Dialog } from '../components/dialog.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'

// Mount the frame immediately. The browser loads the controls after the user
// asks for them, without inserting a spinner into the Files toolbar.
const StorageControls = import.meta.env.SSR
	? null
	: lazy(() => import('./file-storage-settings.tsx'))
export function FileStorageSettings({
	orgSlug,
	storageReturn,
	onClose,
}: {
	orgSlug: string
	storageReturn?: 'complete' | 'cancelled'
	onClose: () => void
}) {
	const [action, setAction] = useState<'plan' | 'cleanup' | null>(null)
	if (!StorageControls) return null
	return (
		<Dialog
			open
			aria-label="File storage"
			onClose={() => {
				if (!action) onClose()
			}}
			size="md"
			flush
			css={{
				height: '28rem',
				display: 'flex',
				flexDirection: 'column',
				overflow: 'hidden',
			}}
		>
			<header
				css={{
					display: 'flex',
					alignItems: 'center',
					gap: spacing.md,
					padding: `${spacing.md} ${spacing.lg}`,
					borderBottom: `1px solid ${colors.border}`,
					flexShrink: 0,
				}}
			>
				<h2 css={{ margin: 0, flex: 1, fontSize: typography.fontSize.lg }}>
					File storage
				</h2>
				<Button
					variant="ghost"
					size="sm"
					iconOnly
					type="button"
					aria-label="Close storage settings"
					disabled={Boolean(action)}
					onClick={onClose}
				>
					{renderIcon('close', { size: '16px' })}
				</Button>
			</header>
			<Suspense
				fallback={<LoadingIndicator label="Opening storage settings" />}
			>
				<StorageControls
					orgSlug={orgSlug}
					storageReturn={storageReturn}
					onClose={onClose}
					action={action}
					setAction={setAction}
				/>
			</Suspense>
		</Dialog>
	)
}
