import { defineAppHotkeys } from '@tanstack/react-hotkeys'

declare module '@tanstack/react-hotkeys' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface HotkeyMeta {
		/** Row label in the keyboard shortcuts dialog. Shortcuts that share a row are listed together. Defaults to `name`. */
		row?: string
		/** Show a shared row as its first and last key, such as 0 to 9. */
		range?: boolean
	}
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface Register {
		appHotkeys: typeof appHotkeys
	}
}

/**
 * Registry of rebindable app shortcuts. See
 * {@link ../../../../docs/contributing/keyboard-shortcuts.md} for registration
 * and scope rules.
 */
export const appHotkeys = defineAppHotkeys({
	'commands.open': {
		hotkey: 'Mod+K',
		meta: { name: 'Search and commands' },
		options: { requireReset: true },
	},
	'shortcuts.open': {
		hotkey: '?',
		meta: { name: 'Keyboard shortcuts' },
		options: { requireReset: true },
	},
	'search.focus': { hotkey: '/', meta: { name: 'Search' } },
	'nav.overview': { hotkey: ['G', 'O'], meta: { name: 'Go to home' } },
	'nav.repositories': {
		hotkey: ['G', 'R'],
		meta: { name: 'Go to repositories' },
	},
	'nav.builds': { hotkey: ['G', 'B'], meta: { name: 'Go to builds' } },
	'nav.jobs': { hotkey: ['G', 'J'], meta: { name: 'Go to jobs' } },
	'nav.credentials': {
		hotkey: ['G', 'C'],
		meta: { name: 'Go to credentials' },
	},
	'nav.memories': { hotkey: ['G', 'M'], meta: { name: 'Go to memories' } },
	'nav.activity': { hotkey: ['G', 'A'], meta: { name: 'Go to activity' } },
	'nav.waiting': { hotkey: ['G', 'W'], meta: { name: 'Go to waiting' } },
	'nav.settings': {
		hotkey: ['G', 'S'],
		meta: { name: 'Go to account settings' },
	},
	'nav.docs': { hotkey: ['G', 'D'], meta: { name: 'Go to documentation' } },

	'media.toggle': {
		hotkey: 'K',
		scope: 'media',
		meta: { name: 'Play or pause', row: 'Play or pause' },
		options: { requireReset: true },
	},
	'media.toggleSpace': {
		hotkey: 'Space',
		scope: 'media',
		meta: { name: 'Play or pause (Space)', row: 'Play or pause' },
		options: { requireReset: true },
	},
	'media.back10': {
		hotkey: 'J',
		scope: 'media',
		meta: { name: 'Back 10 seconds' },
	},
	'media.forward10': {
		hotkey: 'L',
		scope: 'media',
		meta: { name: 'Forward 10 seconds' },
	},
	'media.back5': {
		hotkey: 'ArrowLeft',
		scope: 'media',
		meta: { name: 'Back 5 seconds' },
	},
	'media.forward5': {
		hotkey: 'ArrowRight',
		scope: 'media',
		meta: { name: 'Forward 5 seconds' },
	},
	'media.volumeUp': {
		hotkey: 'ArrowUp',
		scope: 'media',
		meta: { name: 'Volume up' },
	},
	'media.volumeDown': {
		hotkey: 'ArrowDown',
		scope: 'media',
		meta: { name: 'Volume down' },
	},
	'media.mute': {
		hotkey: 'M',
		scope: 'media',
		meta: { name: 'Mute or unmute' },
		options: { requireReset: true },
	},
	'media.fullscreen': {
		hotkey: 'F',
		scope: 'media',
		meta: { name: 'Fullscreen' },
		options: { requireReset: true },
	},
	...mediaSeekHotkeys(),
	'media.start': { hotkey: 'Home', scope: 'media', meta: { name: 'Start' } },
	'media.end': { hotkey: 'End', scope: 'media', meta: { name: 'End' } },
	'media.frameBack': {
		hotkey: ',',
		scope: 'media',
		meta: { name: 'Frame back, while paused' },
	},
	'media.frameForward': {
		hotkey: '.',
		scope: 'media',
		meta: { name: 'Frame forward, while paused' },
	},
	'media.slower': { hotkey: '<', scope: 'media', meta: { name: 'Slower' } },
	'media.faster': { hotkey: '>', scope: 'media', meta: { name: 'Faster' } },
	'media.comment': {
		hotkey: 'C',
		scope: 'media',
		meta: { name: 'Comment at the current time' },
		options: { requireReset: true },
	},

	'comments.send': {
		hotkey: 'Mod+Enter',
		scope: 'comments',
		meta: { name: 'Send comment' },
	},
	'comments.next': {
		hotkey: 'Alt+ArrowDown',
		scope: 'comments',
		meta: { name: 'Next discussion' },
	},
	'comments.previous': {
		hotkey: 'Alt+ArrowUp',
		scope: 'comments',
		meta: { name: 'Previous discussion' },
	},
	'comments.close': {
		hotkey: 'Escape',
		scope: 'comments',
		meta: { name: 'Close comments' },
	},

	'files.open': {
		hotkey: 'Mod+O',
		scope: 'files',
		meta: { name: 'Open selected item', row: 'Open selected item' },
	},
	'files.openSpace': {
		hotkey: 'Space',
		scope: 'files',
		meta: { name: 'Open selected item (Space)', row: 'Open selected item' },
	},
	'files.openDown': {
		hotkey: 'Mod+ArrowDown',
		scope: 'files',
		meta: {
			name: 'Open selected item (arrow)',
			row: 'Open selected item',
		},
	},
	'files.rename': {
		hotkey: 'Enter',
		scope: 'files',
		meta: { name: 'Rename selected item' },
	},
	'files.parent': {
		hotkey: 'Escape',
		scope: 'files',
		meta: { name: 'Back to the folder' },
	},
	'files.viewColumns': {
		hotkey: 'Mod+Alt+1',
		scope: 'files',
		meta: { name: 'Column view' },
	},
	'files.viewIcons': {
		hotkey: 'Mod+Alt+2',
		scope: 'files',
		meta: { name: 'Icon view' },
	},
	'files.viewList': {
		hotkey: 'Mod+Alt+3',
		scope: 'files',
		meta: { name: 'Detailed list view' },
	},
	'files.viewGallery': {
		hotkey: 'Mod+Alt+4',
		scope: 'files',
		meta: { name: 'Gallery view' },
	},

	'editor.save': {
		hotkey: 'Mod+S',
		scope: 'editor',
		meta: { name: 'Save' },
	},
	'editor.comment': {
		hotkey: 'Mod+Alt+M',
		scope: 'editor',
		meta: { name: 'Comment on selection' },
	},

	'image.zoomIn': {
		hotkey: '+',
		scope: 'image',
		meta: { name: 'Zoom in', row: 'Zoom in' },
	},
	'image.zoomInEquals': {
		hotkey: '=',
		scope: 'image',
		meta: { name: 'Zoom in (=)', row: 'Zoom in' },
	},
	'image.zoomOut': { hotkey: '-', scope: 'image', meta: { name: 'Zoom out' } },
	'image.fit': { hotkey: '0', scope: 'image', meta: { name: 'Fit to window' } },
	'image.actual': {
		hotkey: '1',
		scope: 'image',
		meta: { name: 'Actual size' },
	},
	'image.fullscreen': {
		hotkey: 'F',
		scope: 'image',
		meta: { name: 'Fullscreen' },
		options: { requireReset: true },
	},

	'avatar.panLeft': {
		hotkey: 'ArrowLeft',
		scope: 'avatar',
		meta: { name: 'Move photo left' },
	},
	'avatar.panRight': {
		hotkey: 'ArrowRight',
		scope: 'avatar',
		meta: { name: 'Move photo right' },
	},
	'avatar.panUp': {
		hotkey: 'ArrowUp',
		scope: 'avatar',
		meta: { name: 'Move photo up' },
	},
	'avatar.panDown': {
		hotkey: 'ArrowDown',
		scope: 'avatar',
		meta: { name: 'Move photo down' },
	},
	'avatar.zoomIn': {
		hotkey: '+',
		scope: 'avatar',
		meta: { name: 'Zoom in', row: 'Zoom in' },
	},
	'avatar.zoomInEquals': {
		hotkey: '=',
		scope: 'avatar',
		meta: { name: 'Zoom in (=)', row: 'Zoom in' },
	},
	'avatar.zoomOut': {
		hotkey: '-',
		scope: 'avatar',
		meta: { name: 'Zoom out', row: 'Zoom out' },
	},
	'avatar.zoomOutUnderscore': {
		hotkey: '_',
		scope: 'avatar',
		meta: { name: 'Zoom out (_)', row: 'Zoom out' },
	},

	'chain.grab': {
		hotkey: 'Space',
		scope: 'chain',
		meta: { name: 'Grab or drop', row: 'Grab or drop' },
	},
	'chain.grabEnter': {
		hotkey: 'Enter',
		scope: 'chain',
		meta: { name: 'Grab or drop (Enter)', row: 'Grab or drop' },
	},
	'chain.moveUp': {
		hotkey: 'ArrowUp',
		scope: 'chain',
		meta: { name: 'Move up' },
	},
	'chain.moveDown': {
		hotkey: 'ArrowDown',
		scope: 'chain',
		meta: { name: 'Move down' },
	},
	'chain.cancel': {
		hotkey: 'Escape',
		scope: 'chain',
		meta: { name: 'Cancel the move' },
	},

	'table.next': { hotkey: 'J', scope: 'table', meta: { name: 'Next row' } },
	'table.previous': {
		hotkey: 'K',
		scope: 'table',
		meta: { name: 'Previous row' },
	},
	'table.select': {
		hotkey: 'X',
		scope: 'table',
		meta: { name: 'Select or clear the row' },
		options: { requireReset: true },
	},
	'table.menu': {
		hotkey: '.',
		scope: 'table',
		meta: { name: 'Row actions' },
		options: { requireReset: true },
	},

	'record.close': {
		hotkey: 'Escape',
		scope: 'record',
		meta: { name: 'Close the manage view' },
	},

	'menu.next': {
		hotkey: 'ArrowDown',
		scope: 'command-menu',
		meta: { name: 'Next result' },
	},
	'menu.previous': {
		hotkey: 'ArrowUp',
		scope: 'command-menu',
		meta: { name: 'Previous result' },
	},
	'menu.open': {
		hotkey: 'Enter',
		scope: 'command-menu',
		meta: { name: 'Open selected' },
	},
	...menuResultHotkeys(),
	'menu.actions': {
		hotkey: 'Mod+ArrowRight',
		scope: 'command-menu',
		meta: { name: 'Result actions' },
	},
	'menu.results': {
		hotkey: 'Mod+ArrowLeft',
		scope: 'command-menu',
		meta: { name: 'Back to results' },
	},
	'menu.favorite': {
		hotkey: 'Mod+P',
		scope: 'command-menu',
		meta: { name: 'Favorite selected' },
	},
	'menu.confirm': {
		hotkey: 'Mod+Enter',
		scope: 'command-menu',
		meta: { name: 'Confirm action' },
	},
	'menu.back': {
		hotkey: 'Escape',
		scope: 'command-menu',
		meta: { name: 'Back or close' },
	},
})

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
export const mediaSeekDigits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const
export const menuResultDigits = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

function mediaSeekHotkeys() {
	const entry = <const D extends Digit>(digit: D) => ({
		hotkey: `${digit}` as const,
		scope: 'media',
		meta: {
			name: `Jump to ${digit * 10}%`,
			row: 'Jump to 0% through 90%',
			range: true,
		},
	})
	return {
		'media.seek0': entry(0),
		'media.seek1': entry(1),
		'media.seek2': entry(2),
		'media.seek3': entry(3),
		'media.seek4': entry(4),
		'media.seek5': entry(5),
		'media.seek6': entry(6),
		'media.seek7': entry(7),
		'media.seek8': entry(8),
		'media.seek9': entry(9),
	}
}

function menuResultHotkeys() {
	const entry = <const D extends Exclude<Digit, 0>>(digit: D) => ({
		hotkey: `Mod+${digit}` as const,
		scope: 'command-menu',
		meta: {
			name: `Open result ${digit}`,
			row: 'Open result 1 through 9',
			range: true,
		},
	})
	return {
		'menu.result1': entry(1),
		'menu.result2': entry(2),
		'menu.result3': entry(3),
		'menu.result4': entry(4),
		'menu.result5': entry(5),
		'menu.result6': entry(6),
		'menu.result7': entry(7),
		'menu.result8': entry(8),
		'menu.result9': entry(9),
	}
}

export const navigationHotkeys = [
	['nav.overview', 'Home'],
	['nav.repositories', 'Repositories'],
	['nav.builds', 'Builds'],
	['nav.jobs', 'Jobs'],
	['nav.credentials', 'Credentials'],
	['nav.memories', 'Memory'],
	['nav.activity', 'Activity'],
	['nav.waiting', 'Waiting'],
	['nav.settings', 'Account settings'],
	['nav.docs', 'Documentation'],
] as const
