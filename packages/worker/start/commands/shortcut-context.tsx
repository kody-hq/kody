import type { ReactNode } from 'react'
import { HotkeysProvider } from '@tanstack/react-hotkeys'
import type { ShortcutContextId } from './shortcut-catalog.ts'

/**
 * Marks where a shortcut context applies. Its app hotkeys work while this is
 * mounted, and the keyboard shortcuts dialog lists the context first.
 */
export function ShortcutContext({
	id,
	children,
}: {
	id: ShortcutContextId
	children?: ReactNode
}) {
	return <HotkeysProvider scope={id}>{children}</HotkeysProvider>
}
