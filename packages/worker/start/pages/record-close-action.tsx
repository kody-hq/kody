/** @jsxImportSource @emotion/react */
import { useHotkey } from '@tanstack/react-hotkeys'
import { useRecordBackLink, useReturnToList } from './record-navigation.tsx'
import { appHotkeys } from '../commands/hotkeys.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { Button } from '../components/button.tsx'

/** Escape belongs to these widgets while they are open. Hotkeys already skip open modal dialogs and popovers. */
const escapeOwnerSelector =
	'dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"][aria-expanded="true"]'

/**
 * Leaves a manage view for the record's read-only view without saving or
 * running an action. Escape does the same unless an open widget owns it.
 */
export function RecordCloseAction(props: {
	href: string
	label?: string
	ariaLabel?: string
}) {
	return (
		<ShortcutContext id="record">
			<RecordCloseButton {...props} />
		</ShortcutContext>
	)
}

function RecordCloseButton({
	href,
	label = 'Close',
	ariaLabel,
}: {
	href: string
	label?: string
	ariaLabel?: string
}) {
	const back = useRecordBackLink(href, true)
	const returnToRecord = useReturnToList()
	useHotkey(
		appHotkeys['record.close'],
		(event) => {
			const target = event.target
			if (target instanceof Element && target.closest(escapeOwnerSelector))
				return
			event.preventDefault()
			void returnToRecord(back.href)
		},
		{ preventDefault: false, ignoreDefaultPrevented: true },
	)
	return (
		<Button {...back} aria-label={ariaLabel} variant="ghost" mobileFullWidth>
			{label}
		</Button>
	)
}
