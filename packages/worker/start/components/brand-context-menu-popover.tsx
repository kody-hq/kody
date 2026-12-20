import { css, type TokenamiProperties } from '@tokenami/css'
import {
	useCallback,
	useId,
	useMemo,
	useRef,
	useState,
	type RefObject,
} from 'react'
import { useNavigate } from '@tanstack/react-router'
import { isPopoverOpen } from '#client/popover-open.ts'
import { toast } from '#client/toast.ts'
import { publicAsset } from '../public-assets.ts'
import {
	kodyBrandAssets,
	kodyMarkOutlinedSvgMarkup,
} from '../brand/kody-mark-path.ts'
import { kodyLogoOutlinedSvgMarkup } from '../brand/kody-logo.ts'
import {
	colors,
	shadows,
	transitions,
	spacing,
} from '#universal/styles/tokens.ts'

type PlateTone = 'light' | 'dark'

type BrandFile = { href: string; filename: string }

/** One downloadable treatment: a preview, its SVG, and an optional PNG. */
type BrandVariant = {
	id: string
	label: string
	tone: PlateTone
	shape: 'logo' | 'mark' | 'tile'
	preview: string
	svg?: BrandFile
	png: BrandFile
}

type MenuItem =
	| {
			kind: 'action'
			id: string
			label: string
			run: () => void | Promise<void>
	  }
	| { kind: 'link'; id: string; label: string; href: string }

const brandVariants: Array<BrandVariant> = [
	{
		id: 'logo-light',
		label: 'Logo (light)',
		tone: 'light',
		shape: 'logo',
		preview: kodyBrandAssets.logoSvgOutlined,
		svg: {
			href: kodyBrandAssets.logoSvgOutlined,
			filename: 'kody-logo-outlined.svg',
		},
		png: {
			href: kodyBrandAssets.logoPngOutlined,
			filename: 'kody-logo-outlined.png',
		},
	},
	{
		id: 'logo-dark',
		label: 'Logo (dark)',
		tone: 'dark',
		shape: 'logo',
		preview: kodyBrandAssets.logoSvgWhite,
		svg: {
			href: kodyBrandAssets.logoSvgWhite,
			filename: 'kody-logo-white.svg',
		},
		png: {
			href: kodyBrandAssets.logoPngWhite,
			filename: 'kody-logo-white.png',
		},
	},
	{
		id: 'mark-light',
		label: 'Mark (light)',
		tone: 'light',
		shape: 'mark',
		preview: kodyBrandAssets.svgOutlined,
		svg: {
			href: kodyBrandAssets.svgOutlined,
			filename: 'kody-mark-outlined.svg',
		},
		png: {
			href: kodyBrandAssets.pngOutlined,
			filename: 'kody-mark-outlined.png',
		},
	},
	{
		id: 'mark-dark',
		label: 'Mark (dark)',
		tone: 'dark',
		shape: 'mark',
		preview: kodyBrandAssets.svgWhite,
		svg: { href: kodyBrandAssets.svgWhite, filename: 'kody-mark-white.svg' },
		png: { href: kodyBrandAssets.pngWhite, filename: 'kody-mark-white.png' },
	},
	{
		id: 'tile-light',
		label: 'App icon (light)',
		tone: 'light',
		shape: 'tile',
		preview: kodyBrandAssets.svgOutlined,
		png: {
			href: kodyBrandAssets.pngOutlinedSolidLight,
			filename: 'kody-mark-outlined-solid-light.png',
		},
	},
	{
		id: 'tile-dark',
		label: 'App icon (dark)',
		tone: 'dark',
		shape: 'tile',
		preview: kodyBrandAssets.svgWhite,
		png: {
			href: kodyBrandAssets.pngSolidDark,
			filename: 'kody-mark-solid-dark.png',
		},
	},
]

const guideItem: MenuItem = {
	kind: 'link',
	id: 'brand-guide',
	label: 'All brand assets',
	href: kodyBrandAssets.guide,
}

export function BrandContextMenuPopover({
	rootRef,
	coords,
	onCoordsChange,
	onClose,
}: {
	rootRef: RefObject<HTMLDivElement | null>
	coords: { x: number; y: number }
	onCoordsChange: (coords: { x: number; y: number }) => void
	onClose: (options?: { restoreFocus?: boolean }) => void
}) {
	const navigate = useNavigate()
	const menuId = useId()
	const menuRef = useRef<HTMLDivElement>(null)
	const [activeIndex, setActiveIndex] = useState(0)

	const copySvg = useCallback(async (markup: string, what: string) => {
		try {
			await navigator.clipboard.writeText(markup)
			toast.success('Copied SVG to clipboard', {
				id: 'kody-brand-svg-copied',
				description: `Outlined light-mode ${what} markup is ready to paste.`,
			})
		} catch {
			toast.error('Could not copy SVG', {
				id: 'kody-brand-svg-copy-failed',
				description: 'Download it from the brand guide instead.',
			})
		}
	}, [])

	const download = useCallback((file: BrandFile) => {
		const anchor = document.createElement('a')
		anchor.href = publicAsset(file.href)
		anchor.download = file.filename
		anchor.rel = 'noopener'
		document.body.append(anchor)
		anchor.click()
		anchor.remove()
	}, [])

	const copyItems: Array<MenuItem> = useMemo(
		() => [
			{
				kind: 'action',
				id: 'copy-logo-svg',
				label: 'Copy logo as SVG',
				run: () => copySvg(kodyLogoOutlinedSvgMarkup('#000000'), 'logo'),
			},
			{
				kind: 'action',
				id: 'copy-mark-svg',
				label: 'Copy mark as SVG',
				run: () => copySvg(kodyMarkOutlinedSvgMarkup('#000000'), 'mark'),
			},
		],
		[copySvg],
	)

	// Each variant contributes its row item, then its PNG chip when the row
	// itself downloads the SVG, so arrow keys walk them in reading order.
	const variantItems = useMemo(
		() =>
			brandVariants.map((variant) => {
				const primary = variant.svg ?? variant.png
				const format = variant.svg ? 'SVG' : 'PNG'
				const row: MenuItem = {
					kind: 'action',
					id: variant.id,
					label: `Download ${variant.label} ${format}`,
					run: () => download(primary),
				}
				const chip: MenuItem | null = variant.svg
					? {
							kind: 'action',
							id: `${variant.id}-png`,
							label: `Download ${variant.label} PNG`,
							run: () => download(variant.png),
						}
					: null
				return { variant, format, row, chip }
			}),
		[download],
	)

	const items = useMemo(
		() => [
			...copyItems,
			...variantItems.flatMap(({ row, chip }) => (chip ? [row, chip] : [row])),
			guideItem,
		],
		[copyItems, variantItems],
	)

	const activate = useCallback(
		async (item: MenuItem) => {
			onClose({ restoreFocus: true })
			if (item.kind === 'link') {
				await navigate({ to: item.href })
				return
			}
			await item.run()
		},
		[onClose, navigate],
	)

	function itemProps(item: MenuItem) {
		const index = items.indexOf(item)
		return {
			type: 'button' as const,
			role: 'menuitem',
			'data-menu-index': index,
			tabIndex: index === activeIndex ? 0 : -1,
			'data-active': index === activeIndex ? '' : undefined,
			onMouseEnter: () => setActiveIndex(index),
			onClick: () => void activate(item),
		}
	}

	const menuCallback = useCallback(
		(node: HTMLDivElement | null) => {
			menuRef.current = node
			if (!node) return
			showMenuPopover(node)
			const rect = node.getBoundingClientRect()
			const margin = 8
			// innerWidth/innerHeight include classic scrollbars; the root's client
			// box is the area the menu can actually show in.
			const { clientWidth, clientHeight } = document.documentElement
			const x = Math.max(
				margin,
				Math.min(coords.x, clientWidth - rect.width - margin),
			)
			const y = Math.max(
				margin,
				Math.min(coords.y, clientHeight - rect.height - margin),
			)
			if (x !== coords.x || y !== coords.y) onCoordsChange({ x, y })
			function onPointerDown(event: PointerEvent) {
				const target = event.target as Node | null
				if (!target) return
				if (menuRef.current?.contains(target)) return
				if (rootRef.current?.contains(target) && event.button === 2) return
				onClose()
			}

			function onKey(event: KeyboardEvent) {
				if (event.key === 'Escape') {
					event.preventDefault()
					onClose({ restoreFocus: true })
					return
				}
				const target = event.target
				const focusInsideMenu =
					target instanceof Node && Boolean(menuRef.current?.contains(target))
				if (!focusInsideMenu) {
					// Focus already left (for example after Tab): drop the menu so
					// the document listener stops intercepting page controls.
					onClose()
					return
				}
				if (event.key === 'Tab') {
					// Let Tab move focus, then close so later keys are not stolen.
					onClose()
					return
				}
				if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
					event.preventDefault()
					setActiveIndex((index) => (index + 1) % items.length)
					return
				}
				if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
					event.preventDefault()
					setActiveIndex((index) => (index - 1 + items.length) % items.length)
					return
				}
				if (event.key === 'Home') {
					event.preventDefault()
					setActiveIndex(0)
					return
				}
				if (event.key === 'End') {
					event.preventDefault()
					setActiveIndex(items.length - 1)
					return
				}
				if (event.key === 'Enter' || event.key === ' ') {
					event.preventDefault()
					const item = items[activeIndex]
					if (!item) return
					void activate(item)
				}
			}

			function onFocusOut(event: FocusEvent) {
				const next = event.relatedTarget
				if (next instanceof Node && menuRef.current?.contains(next)) return
				onClose()
			}

			// Native context menus dismiss on resize; do the same so the menu
			// never sits outside a viewport that shrank under it.
			function onResize() {
				onClose()
			}

			document.addEventListener('pointerdown', onPointerDown, true)
			document.addEventListener('keydown', onKey, true)
			window.addEventListener('resize', onResize)
			node.addEventListener('focusout', onFocusOut)
			node
				.querySelector<HTMLElement>(`[data-menu-index="${activeIndex}"]`)
				?.focus()
			return () => {
				document.removeEventListener('pointerdown', onPointerDown, true)
				document.removeEventListener('keydown', onKey, true)
				window.removeEventListener('resize', onResize)
				node.removeEventListener('focusout', onFocusOut)
			}
		},
		[coords, activeIndex, onClose, onCoordsChange, items, activate, rootRef],
	)

	return (
		<div
			ref={menuCallback}
			id={menuId}
			// Hand-built on purpose: opens from the keyboard and lays
			// download rows out as a grid, which the shared Menu does not.
			// oxlint-disable-next-line kody-custom/no-raw-overlay
			role="menu"
			aria-label="Kody brand"
			popover="manual"
			{...css(menuCss, { '--left': `${coords.x}px`, '--top': `${coords.y}px` })}
		>
			{copyItems.map((item) => (
				// oxlint-disable-next-line kody-custom/prefer-shared-button -- menu item owned by the context menu
				<button key={item.id} {...itemProps(item)} {...textItemProps}>
					{item.label}
				</button>
			))}
			<div role="separator" className={separatorClass} />
			{variantItems.map(({ variant, format, row, chip }) => (
				<div key={variant.id} className={variantRowClass}>
					{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- menu item owned by the context menu */}
					<button
						{...itemProps(row)}
						aria-label={row.label}
						{...variantItemProps}
					>
						<span className={variantLabelClass}>
							{variant.label}
							<span>{format}</span>
						</span>
						<span
							{...css(plateCss, plateShapeCss[variant.shape])}
							data-tone={variant.tone}
						>
							<img src={publicAsset(variant.preview)} alt="" />
						</span>
					</button>
					{chip ? (
						// oxlint-disable-next-line kody-custom/prefer-shared-button -- menu item owned by the context menu
						<button {...itemProps(chip)} aria-label={chip.label} {...chipProps}>
							PNG
						</button>
					) : (
						<span {...css(chipSpacerCss)} />
					)}
				</div>
			))}
			<div role="separator" className={separatorClass} />
			{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- menu item owned by the context menu */}
			<button {...itemProps(guideItem)} {...textItemProps}>
				{guideItem.label}
			</button>
		</div>
	)
}

const menuCss: TokenamiProperties = {
	'--position': 'fixed',

	// Top layer ignores this; it still lifts the non-popover fallback.
	'--z-index': 1000,

	// Reset the UA popover centering; inline left/top place it at the pointer.
	'--inset': 'auto',
	'--width': 'min(21rem, calc(100vw - 1rem))',
	'--margin': 0,
	'--padding': spacing.xs,

	// Only rendered while open, and shown before paint, so a base `display`
	// never exposes a closed popover; it also keeps the non-popover fallback.
	'--display': 'grid',
	'--gap': '0.1rem',
	'--border': `1.5px solid ${colors.border}`,
	'--border-radius': '12px',
	'--background-color': colors.surface,
	'--box-shadow': shadows.md,
	'--color': colors.text,

	/* Short viewports (landscape phones, zoomed desktops): scroll rather
	   than push the last rows off-screen. */
	'--max-height': 'calc(100dvh - 16px)',
	'--overflow-y': 'auto',
	'--overscroll-behavior': 'contain',
}

const activeItemCss: TokenamiProperties = {
	'--{&[data-active],&:focus-visible}_background-color': colors.primarySoftest,
	'--{&[data-active],&:focus-visible}_outline': 'none',
	'--fine-pointer_hover_background-color': colors.primarySoftest,
}

const baseItemCss: TokenamiProperties = css(
	{
		'--border': '0',
		'--border-radius': '8px',
		'--background': 'transparent',
		'--color': colors.text,
		'--font-size': '0.92rem',
		'--font-weight': 550,
		'--text-align': 'left',
		'--cursor': 'pointer',
		'--transition': `background-color ${transitions.fast}`,
	},
	activeItemCss,
).style

const textItemProps = css(baseItemCss, {
	'--display': 'flex',
	'--align-items': 'center',
	'--min-height': '2.25rem',
	'--padding': `0 ${spacing.md}`,
})

const [separatorClass] = css.compose({
	'--height': '1px',
	'--margin': 'var(--space_xs) var(--space_sm)',
	'--background-color': 'var(--color_border)',
})()

const [variantRowClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
})()

const variantItemProps = css(baseItemCss, {
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': spacing.md,
	'--min-height': '3rem',
	'--padding': `${spacing.xs} ${spacing.sm} ${spacing.xs} ${spacing.md}`,
})

const [variantLabelClass] = css.compose({
	'--display': 'grid',
	'--gap': '0.1rem',
	'--{&>span}_font': '600 0.68rem/1 ui-monospace, "SF Mono", Menlo, monospace',
	'--{&>span}_letter-spacing': '0.06em',
	'--{&>span}_color': 'var(--color_text-muted)',
})()

const plateCss: TokenamiProperties = {
	'--flex': 'none',
	'--display': 'grid',
	'--place-items': 'center',
	'--height': '2.25rem',
	'--box-shadow': `0 0 0 1px ${colors.border}`,
	'--{&[data-tone="light"]}_background-color': 'var(--color_white)',
	'--{&[data-tone="dark"]}_background-color': 'var(--color_black)',
	'--{&_img}_display': 'block',
	'--{&_img}_height': '1.35rem',
	'--{&_img}_width': 'auto',
}

const plateShapeCss: Record<BrandVariant['shape'], TokenamiProperties> = {
	logo: { '--padding': `0 ${spacing.md}`, '--border-radius': '999px' },
	mark: { '--padding': `0 ${spacing.sm}`, '--border-radius': '999px' },
	tile: {
		'--width': '2.25rem',
		'--border-radius': '9px',
		'--{&_img}_height': 'auto',
		'--{&_img}_width': '1.55rem',
	},
}

const chipProps = css(baseItemCss, {
	'--min-width': '2.75rem',
	'--height': '2rem',
	'--padding': `0 ${spacing.sm}`,
	'--text-align': 'center',
	'--font': '600 0.7rem/1 ui-monospace, "SF Mono", Menlo, monospace',
	'--letter-spacing': '0.06em',
	'--color': colors.textMuted,
	'--box-shadow': `inset 0 0 0 1px ${colors.border}`,
})

const chipSpacerCss: TokenamiProperties = { '--min-width': '2.75rem' }

// Without the Popover API (Safari < 17) it stays a plain fixed menu.
function showMenuPopover(menu: HTMLDivElement) {
	if (typeof menu.showPopover !== 'function' || isPopoverOpen(menu)) return
	menu.showPopover()
}
