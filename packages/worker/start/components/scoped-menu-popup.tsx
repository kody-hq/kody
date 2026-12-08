import { Menu } from '@base-ui/react/menu'
import { HotkeysProvider } from '@tanstack/react-hotkeys'
import { type ComponentProps, useId } from 'react'

export function ScopedMenuPopup({
	children,
	...props
}: Omit<ComponentProps<typeof Menu.Popup>, 'render'>) {
	const scope = useId()
	return (
		<Menu.Popup
			{...props}
			render={(elementProps, { open }) => (
				<div {...elementProps}>
					<HotkeysProvider scope={'menu-' + scope} exclusive enabled={open}>
						{children}
					</HotkeysProvider>
				</div>
			)}
		/>
	)
}
