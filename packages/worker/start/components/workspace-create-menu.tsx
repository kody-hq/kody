/** @jsxImportSource @emotion/react */
import { lazy, Suspense, useState } from 'react'
import { LoadingIndicator } from './loading-indicator.tsx'
import { Button } from './button.tsx'
import { renderIcon } from './icon.tsx'
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuLinkItem,
	MenuTrigger,
} from './menu.tsx'
import { colors } from '#universal/styles/tokens.ts'
const FileStorageSettings = lazy(
	() => import('../pages/file-storage-settings.tsx'),
)
/** The link the Create menu's New page item opens. */
export function workspaceNewPageHref(orgSlug: string, parentId?: string) {
	return `/@${orgSlug}/-/files?new=page${parentId ? `&parent=${parentId}` : ''}`
}

export function WorkspaceCreateMenu({
	orgSlug,
	parentId,
	triggerId,
	canCreate,
	onUpload,
	onCreatePageFromTemplate,
	onCreateOfficeFile,
	canManageStorage = false,
}: {
	orgSlug: string
	parentId?: string
	triggerId: string
	canCreate: boolean
	onUpload: () => void
	onCreatePageFromTemplate?: () => void
	onCreateOfficeFile?: (kind: 'workbook' | 'presentation') => void
	canManageStorage?: boolean
}) {
	const [storageOpen, setStorageOpen] = useState(false)
	if (!canCreate) return null
	return (
		<>
			<Menu>
				<MenuTrigger
					id={triggerId}
					aria-label="Create"
					title="Create"
					render={
						<Button variant="ghost" size="xs" iconOnly css={denseIconCss} />
					}
				>
					{renderIcon('plus', { size: '16px' })}
				</MenuTrigger>
				<MenuContent aria-label="Create item">
					<MenuLinkItem href={workspaceNewPageHref(orgSlug, parentId)}>
						New page
					</MenuLinkItem>
					<MenuLinkItem
						href={`/@${orgSlug}/-/files?new=folder${parentId ? `&parent=${parentId}` : ''}`}
					>
						New directory
					</MenuLinkItem>
					{onCreatePageFromTemplate && (
						<MenuItem onClick={onCreatePageFromTemplate}>
							New page from template
						</MenuItem>
					)}
					{onCreateOfficeFile && (
						<>
							<MenuItem onClick={() => onCreateOfficeFile('workbook')}>
								New workbook
							</MenuItem>
							<MenuItem onClick={() => onCreateOfficeFile('presentation')}>
								New presentation
							</MenuItem>
						</>
					)}
					{canManageStorage && (
						<MenuItem onClick={() => setStorageOpen(true)}>
							Storage settings
						</MenuItem>
					)}
					<MenuItem onClick={onUpload}>Upload files</MenuItem>
				</MenuContent>
			</Menu>
			{storageOpen && (
				<Suspense
					fallback={<LoadingIndicator label="Opening storage settings" />}
				>
					<FileStorageSettings
						orgSlug={orgSlug}
						onClose={() => setStorageOpen(false)}
					/>
				</Suspense>
			)}
		</>
	)
}

// Sits in 28px explorer rows, so touch keeps the same size.
const denseIconCss = {
	color: colors.textMuted,
	'@media (any-pointer: coarse)': { minHeight: 28, minWidth: 28 },
}
