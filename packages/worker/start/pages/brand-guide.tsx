import { compactCorners } from '../components/control-corners.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { publicAsset } from '../public-assets.ts'
import { kodyBrandAssets } from '../brand/kody-mark-path.ts'
import {
	colors,
	layoutMaxWidths,
	pageGutter,
	radius,
	spacing,
} from '#universal/styles/tokens.ts'
import {
	pageEyebrowCss,
	pageHeadCss,
} from '#universal/styles/style-primitives.ts'

type PlateTone = 'light' | 'dark'

type BrandFile = {
	format: 'SVG' | 'PNG'
	href: string
	filename: string
	label: string
}

type BrandPreview = {
	tone: PlateTone
	caption: string
	preview: string
	alt: string
	files: Array<BrandFile>
}

type BrandSection = {
	id: string
	title: string
	note: string
	shape: 'logo' | 'mark' | 'tile'
	previews: [BrandPreview, BrandPreview]
}

const brandSections: Array<BrandSection> = [
	{
		id: 'logo',
		title: 'Logo',
		note: 'The mark with the “Kody” wordmark. PNGs are 2048px wide and transparent.',
		shape: 'logo',
		previews: [
			{
				tone: 'light',
				caption: 'Light',
				preview: kodyBrandAssets.logoSvgOutlined,
				alt: 'Kody logo: outlined mark and black wordmark',
				files: [
					{
						format: 'SVG',
						href: kodyBrandAssets.logoSvgOutlined,
						filename: 'kody-logo-outlined.svg',
						label: 'Download light logo SVG',
					},
					{
						format: 'PNG',
						href: kodyBrandAssets.logoPngOutlined,
						filename: 'kody-logo-outlined.png',
						label: 'Download light logo PNG',
					},
				],
			},
			{
				tone: 'dark',
				caption: 'Dark',
				preview: kodyBrandAssets.logoSvgWhite,
				alt: 'Kody logo: solid white mark and wordmark',
				files: [
					{
						format: 'SVG',
						href: kodyBrandAssets.logoSvgWhite,
						filename: 'kody-logo-white.svg',
						label: 'Download dark logo SVG',
					},
					{
						format: 'PNG',
						href: kodyBrandAssets.logoPngWhite,
						filename: 'kody-logo-white.png',
						label: 'Download dark logo PNG',
					},
				],
			},
		],
	},
	{
		id: 'mark',
		title: 'Mark',
		note: 'The koala on its own, for tight spaces. PNGs are 2048px wide and transparent.',
		shape: 'mark',
		previews: [
			{
				tone: 'light',
				caption: 'Light',
				preview: kodyBrandAssets.svgOutlined,
				alt: 'Outlined black Kody mark',
				files: [
					{
						format: 'SVG',
						href: kodyBrandAssets.svgOutlined,
						filename: 'kody-mark-outlined.svg',
						label: 'Download light mark SVG',
					},
					{
						format: 'PNG',
						href: kodyBrandAssets.pngOutlined,
						filename: 'kody-mark-outlined.png',
						label: 'Download light mark PNG',
					},
				],
			},
			{
				tone: 'dark',
				caption: 'Dark',
				preview: kodyBrandAssets.svgWhite,
				alt: 'Solid white Kody mark',
				files: [
					{
						format: 'SVG',
						href: kodyBrandAssets.svgWhite,
						filename: 'kody-mark-white.svg',
						label: 'Download dark mark SVG',
					},
					{
						format: 'PNG',
						href: kodyBrandAssets.pngWhite,
						filename: 'kody-mark-white.png',
						label: 'Download dark mark PNG',
					},
				],
			},
		],
	},
	{
		id: 'app-icon',
		title: 'App icon',
		note: 'Opaque 4096px squares for avatars, app stores, and anywhere the theme is unknown.',
		shape: 'tile',
		previews: [
			{
				tone: 'light',
				caption: 'Light',
				preview: kodyBrandAssets.pngOutlinedSolidLight,
				alt: 'Outlined black Kody mark on a white square',
				files: [
					{
						format: 'PNG',
						href: kodyBrandAssets.pngOutlinedSolidLight,
						filename: 'kody-mark-outlined-solid-light.png',
						label: 'Download light app icon PNG',
					},
				],
			},
			{
				tone: 'dark',
				caption: 'Dark',
				preview: kodyBrandAssets.pngSolidDark,
				alt: 'Solid white Kody mark on a black square',
				files: [
					{
						format: 'PNG',
						href: kodyBrandAssets.pngSolidDark,
						filename: 'kody-mark-solid-dark.png',
						label: 'Download dark app icon PNG',
					},
				],
			},
		],
	},
]

const usageRules = [
	{
		title: 'Two treatments.',
		body: 'Outlined black on light, solid white on dark. No other colors or gradients.',
	},
	{
		title: 'Give it room.',
		body: 'Keep clear space of a quarter of the mark’s height on every side.',
	},
	{
		title: 'Do not distort.',
		body: 'Scale proportionally. No stretching, skewing, rotating, or cropping.',
	},
	{
		title: 'Use the files.',
		body: 'Use the logo files rather than setting “Kody” next to the mark yourself.',
	},
]

/**
 * Public brand guide: one light/dark pair per asset, with downloads tucked
 * into each preview, and a few usage rules.
 */
export function BrandGuideRoute() {
	return (
		<article {...css(pageCss)}>
			<header {...headProps}>
				<div {...eyebrowProps}>Brand guide</div>
				<h1>
					One koala.
					<br />
					<em>Two</em> treatments.
				</h1>
				<p>
					Outlined black on light surfaces. Solid white on dark. Hover a preview
					to download it.
				</p>
			</header>

			{brandSections.map((section) => (
				<section
					key={section.id}
					aria-labelledby={`${section.id}-heading`}
					className={sectionClass}
				>
					<header className={sectionHeadClass}>
						<h2 id={`${section.id}-heading`}>{section.title}</h2>
						<p>{section.note}</p>
					</header>
					<div {...css(splitCss, splitShapeCss[section.shape])}>
						{section.previews.map((preview) => (
							<figure
								key={preview.tone}
								{...css(plateCss, plateShapeCss[section.shape])}
								data-tone={preview.tone}
							>
								<img
									src={publicAsset(preview.preview)}
									alt={preview.alt}
									loading="lazy"
								/>
								<figcaption>{preview.caption}</figcaption>
								<div className={downloadsClass}>
									{preview.files.map((file) => (
										<a
											key={file.href}
											href={publicAsset(file.href)}
											download={file.filename}
											aria-label={file.label}
											{...css(downloadCss)}
										>
											<span aria-hidden="true">↓</span> {file.format}
										</a>
									))}
								</div>
							</figure>
						))}
					</div>
				</section>
			))}

			<section aria-labelledby="usage-heading" className={sectionClass}>
				<header className={sectionHeadClass}>
					<h2 id="usage-heading">Usage</h2>
				</header>
				<ul {...css(usageListCss)}>
					{usageRules.map((rule) => (
						<li key={rule.title}>
							<strong>{rule.title}</strong> {rule.body}
						</li>
					))}
				</ul>
			</section>
		</article>
	)
}

/* The route owns its gutters: the app shell leaves `gutters: 'page'` routes
   unpadded. */
const pageCss: TokenamiProperties = {
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--padding': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl} + ${spacing.sm})) ${pageGutter} clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
	'--display': 'grid',
	'--gap': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl}))`,
}

const headProps = css(
	{
		'--display': 'grid',
		'--gap': spacing.md,
	},
	pageHeadCss,
	{
		'--{&>p}_margin': '0 auto',
		'--{&>p}_max-width': '44ch',
	},
)

const eyebrowProps = css(pageEyebrowCss)

const [sectionClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_lg)',
})()

const [sectionHeadClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'baseline',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_xs) var(--space_xl)',
	'--{&_h2}_margin': 0,
	'--{&_h2}_font-size': 'clamp(1.4rem, 2.6vw, 1.8rem)',
	'--{&_h2}_font-weight': 720,
	'--{&_h2}_letter-spacing': '-0.02em',
	'--{&_h2}_line-height': 1.1,
	'--{&_p}_margin': 0,
	'--{&_p}_color': 'var(--color_text-muted)',
	'--{&_p}_font-size': '0.95rem',
	'--{&_p}_max-width': '52ch',
	'--{&_p}_text-wrap': 'pretty',
})()

const splitCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--overflow': 'hidden',
	'--mobile_grid-template-columns': '1fr',
}

/* App icons are their own squares, so they sit side by side as separate
   tiles instead of halves of one frame. */
const splitShapeCss: Record<BrandSection['shape'], TokenamiProperties> = {
	logo: {},
	mark: {},
	tile: {
		'--grid-template-columns': 'repeat(2, minmax(0, 15rem))',
		'--gap': `clamp(${spacing.md}, 2.5vw, ${spacing.lg})`,
		'--border': '0',
		'--border-radius': '0',
		'--overflow': 'visible',
		'--mobile_grid-template-columns': 'repeat(2, minmax(0, 1fr))',
	},
}

const [downloadsClass] = css.compose({
	'--position': 'absolute',
	'--right': '0.9rem',
	'--bottom': '0.85rem',
	'--display': 'flex',
	'--gap': 'var(--space_sm)',
	/* Hidden until the preview is hovered or a link inside it has focus.
	   Touch screens can't hover, so they always show. */
	'--opacity': 0,
	'--transform': 'translateY(4px)',
	'--transition':
		'opacity 160ms var(--ease_out), transform 160ms var(--ease_out)',
	'--no-hover_opacity': 1,
	'--no-hover_transform': 'none',
	'--reduce-motion_transform': 'none',
})()

const plateCss: TokenamiProperties = {
	'--position': 'relative',
	'--margin': 0,
	'--display': 'grid',
	'--place-items': 'center',
	'--{&[data-tone="light"]}_background': 'var(--color_white)',
	'--{&[data-tone="light"]}_color': 'var(--color_black)',
	'--{&[data-tone="dark"]}_background': 'var(--color_black)',
	'--{&[data-tone="dark"]}_color': 'var(--color_white)',
	'--{&>img}_display': 'block',
	'--{&>img}_height': 'auto',
	'--{&>figcaption}_position': 'absolute',
	'--{&>figcaption}_left': '1.1rem',
	'--{&>figcaption}_bottom': '1rem',
	'--{&>figcaption}_font-size': '0.8rem',
	'--{&>figcaption}_letter-spacing': '0.01em',
	'--{&>figcaption}_opacity': 0.6,
	'--{&:hover>div,&:focus-within>div}_opacity': 1,
	'--{&:hover>div,&:focus-within>div}_transform': 'none',
}

const plateShapeCss: Record<BrandSection['shape'], TokenamiProperties> = {
	logo: {
		'--min-height': 'clamp(10rem, 22vw, 15rem)',
		'--padding': `${spacing['2xl']} ${spacing.lg} calc(${spacing['2xl']} + ${spacing.sm})`,
		'--{&>img}_width': 'clamp(10rem, 24vw, 16rem)',
	},
	mark: {
		'--min-height': 'clamp(12rem, 26vw, 18rem)',
		'--padding': `${spacing['2xl']} ${spacing.lg} calc(${spacing['2xl']} + ${spacing.sm})`,
		'--{&>img}_width': 'clamp(7rem, 16vw, 10rem)',
	},
	tile: {
		'--aspect-ratio': '1',
		'--border-radius': radius.card,
		'--overflow': 'hidden',
		'--box-shadow': `0 0 0 1.5px ${colors.border}`,
		'--{&>img}_position': 'absolute',
		'--{&>img}_inset': '0',
		'--{&>img}_width': '100%',
	},
}

const [, downloadCss] = css.compose({
	includes: [compactCorners],
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--padding': 'var(--space_sm) var(--space_sm)',
	'--font': '600 0.72rem/1 ui-monospace, "SF Mono", Menlo, monospace',
	'--letter-spacing': '0.04em',
	'--text-decoration': 'none',
	'--transition': 'background-color 160ms var(--ease_out)',
	'--{[data-tone="light"]_&}_color': 'var(--color_black)',
	'--{[data-tone="light"]_&}_background-color': 'rgb(0 0 0 / 0.06)',
	'--{[data-tone="light"]_&}_box-shadow': 'inset 0 0 0 1px rgb(0 0 0 / 0.14)',
	'--{[data-tone="dark"]_&}_color': 'var(--color_white)',
	'--{[data-tone="dark"]_&}_background-color': 'rgb(255 255 255 / 0.08)',
	'--{[data-tone="dark"]_&}_box-shadow':
		'inset 0 0 0 1px rgb(255 255 255 / 0.2)',
	'--fine-pointer_{[data-tone="light"]_&:hover}_background-color':
		'rgb(0 0 0 / 0.12)',
	'--fine-pointer_{[data-tone="dark"]_&:hover}_background-color':
		'rgb(255 255 255 / 0.18)',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
})()

const usageListCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
	'--gap': `${spacing.md} clamp(${spacing.lg}, 5vw, calc(${spacing['2xl']} + ${spacing.md}))`,
	'--color': colors.textMuted,
	'--line-height': 1.55,
	'--{&_strong}_color': colors.text,
	'--{&_strong}_font-weight': 650,
	'--mobile_grid-template-columns': '1fr',
}
