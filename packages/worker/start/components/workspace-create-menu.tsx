/** @jsxImportSource @emotion/react */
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
/** The link the Create menu's New page item opens. */
export function workspaceNewPageHref(orgSlug: string, parentId?: string) {
	return `/@${orgSlug}/-/files?new=page${parentId ? `&parent=${parentId}` : ''}`
}

export function WorkspaceCreateMenu({
	orgSlug,
	parentId,
	canCreate,
	onUpload,
}: {
	orgSlug: string
	parentId?: string
	canCreate: boolean
	onUpload: () => void
}) {
	if (!canCreate) return null
	return (
		<Menu>
			<MenuTrigger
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
				<MenuItem onClick={onUpload}>Upload files</MenuItem>
			</MenuContent>
		</Menu>
	)
}

// Sits in 28px explorer rows, so touch keeps the same size.
const denseIconCss = {
	color: colors.textMuted,
	'@media (any-pointer: coarse)': { minHeight: 28, minWidth: 28 },
}
