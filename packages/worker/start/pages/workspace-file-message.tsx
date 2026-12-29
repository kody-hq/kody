/** @jsxImportSource @emotion/react */
import {
	fileStorageQuotaError,
	fileStorageQuotaNotice,
} from '#universal/file-storage.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { Alert } from '../components/alert.tsx'
import { Button } from '../components/button.tsx'

/**
 * Why a Files action failed, above the open item. A full workspace also gets
 * its next step, because retrying the save cannot work.
 */
export function WorkspaceFileMessage({
	message,
	onOpenStorage,
	inset = false,
}: {
	message: string
	/** The surrounding pane has no padding of its own. */
	inset?: boolean
	/** Omitted for members who cannot manage storage. */
	onOpenStorage?: () => void
}) {
	const full = message === fileStorageQuotaError
	return (
		<Alert
			tone="error"
			role="alert"
			css={{
				display: 'flex',
				flexWrap: 'wrap',
				alignItems: 'center',
				gap: `${spacing.sm} ${spacing.md}`,
				margin: inset ? `${spacing.sm} ${spacing.md}` : `0 0 ${spacing.md}`,
				padding: `${spacing.sm} ${spacing.md}`,
				overflowWrap: 'anywhere',
			}}
		>
			<span css={{ flex: '1 1 16rem', minWidth: 0 }}>
				{full
					? `${fileStorageQuotaNotice} ${
							onOpenStorage
								? 'Free up space, then try again.'
								: 'Ask a workspace owner for more space.'
						}`
					: message}
			</span>
			{full && onOpenStorage && (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					onClick={onOpenStorage}
				>
					Manage storage
				</Button>
			)}
		</Alert>
	)
}
