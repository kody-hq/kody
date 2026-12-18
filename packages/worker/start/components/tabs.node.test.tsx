import { expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Tab, TabList, TabPanel, Tabs } from './tabs.tsx'

function hexToRgb(hex: string): [number, number, number] {
	const raw = hex.replace('#', '')
	return [
		Number.parseInt(raw.slice(0, 2), 16),
		Number.parseInt(raw.slice(2, 4), 16),
		Number.parseInt(raw.slice(4, 6), 16),
	]
}

function blendOver(
	overlayHex: string,
	alpha: number,
	baseHex: string,
): [number, number, number] {
	const fg = hexToRgb(overlayHex)
	const bg = hexToRgb(baseHex)
	return [
		fg[0] * alpha + bg[0] * (1 - alpha),
		fg[1] * alpha + bg[1] * (1 - alpha),
		fg[2] * alpha + bg[2] * (1 - alpha),
	]
}

function contrastRatio(
	foreground: string | [number, number, number],
	background: string | [number, number, number],
) {
	const luminance = ([r, g, b]: [number, number, number]) => {
		const linear = [r, g, b].map((channel) => {
			const normalized = channel / 255
			return normalized <= 0.03928
				? normalized / 12.92
				: ((normalized + 0.055) / 1.055) ** 2.4
		})
		return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
	}
	const l1 = luminance(
		typeof foreground === 'string' ? hexToRgb(foreground) : foreground,
	)
	const l2 = luminance(
		typeof background === 'string' ? hexToRgb(background) : background,
	)
	return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

test('segmented inactive, interactive, and selected tabs meet 4.5:1 contrast in light and dark themes', () => {
	const html = renderToStaticMarkup(
		<Tabs defaultActiveTab="one">
			<TabList aria-label="Views">
				<Tab name="one">Overview</Tab>
				<Tab name="two">Details</Tab>
			</TabList>
			<TabPanel name="one">First</TabPanel>
			<TabPanel name="two">Second</TabPanel>
		</Tabs>,
	)

	const inactiveColorMatch = html.match(
		/color:light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/i,
	)
	expect(inactiveColorMatch).not.toBeNull()
	const lightInactive = inactiveColorMatch![1]!
	const darkInactive = inactiveColorMatch![2]!

	const lightTrackTop = blendOver('#000000', 0.06, '#EBEBEB')
	const darkTrackTop = blendOver('#ffffff', 0.08, '#2c2c2c')

	expect(contrastRatio(lightInactive, '#EBEBEB')).toBeGreaterThanOrEqual(4.5)
	expect(contrastRatio(lightInactive, lightTrackTop)).toBeGreaterThanOrEqual(
		4.5,
	)
	expect(contrastRatio(darkInactive, '#2c2c2c')).toBeGreaterThanOrEqual(4.5)
	expect(contrastRatio(darkInactive, darkTrackTop)).toBeGreaterThanOrEqual(4.5)

	const activeColorMatch = html.match(
		/\[data-state="active"\]\{[^}]*color:light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/i,
	)
	expect(activeColorMatch).not.toBeNull()
	const lightSelected = activeColorMatch![1]!
	const darkSelected = activeColorMatch![2]!
	expect(
		contrastRatio(lightSelected, blendOver('#000000', 0.04, '#FFFFFF')),
	).toBeGreaterThanOrEqual(4.5)
	expect(
		contrastRatio(darkSelected, blendOver('#ffffff', 0.08, '#1a1a1a')),
	).toBeGreaterThanOrEqual(4.5)

	expect(html).toMatch(
		/\[data-state="inactive"\]:hover:not\(:disabled\):not\(\[aria-disabled="true"\]\)\{[^}]*color:light-dark\(#101010,\s*#ececec\)/i,
	)
	expect(html).toMatch(
		/\[data-state="inactive"\]:active:not\(:disabled\):not\(\[aria-disabled="true"\]\)\{[^}]*color:light-dark\(#101010,\s*#ececec\)/i,
	)
})

test('underline tabs use readable semantic text tokens for inactive and selected states', () => {
	const html = renderToStaticMarkup(
		<Tabs variant="underline" defaultActiveTab="one">
			<TabList aria-label="Sections">
				<Tab name="one">General</Tab>
				<Tab name="two">Security</Tab>
			</TabList>
			<TabPanel name="one">First</TabPanel>
			<TabPanel name="two">Second</TabPanel>
		</Tabs>,
	)

	expect(html).toContain('color:var(--color-text-muted)')
	expect(html).toContain('color:var(--color-text)')
})
