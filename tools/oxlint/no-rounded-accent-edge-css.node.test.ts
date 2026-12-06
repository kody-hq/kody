import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')

type Side = 'left' | 'right' | 'top' | 'bottom'
type Corner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left'

const sideAliases: Record<string, Side> = {
	left: 'left',
	right: 'right',
	top: 'top',
	bottom: 'bottom',
	'inline-start': 'left',
	'inline-end': 'right',
	'block-start': 'top',
	'block-end': 'bottom',
}

const sideCorners: Record<Side, [Corner, Corner]> = {
	left: ['top-left', 'bottom-left'],
	right: ['top-right', 'bottom-right'],
	top: ['top-left', 'top-right'],
	bottom: ['bottom-left', 'bottom-right'],
}

function isZero(value: string | undefined) {
	return value !== undefined && /^0(px|rem|em|%)?$/.test(value.trim())
}

const radiusCorners: Record<string, Array<Corner>> = {
	'border-radius': ['top-left', 'top-right', 'bottom-right', 'bottom-left'],
	'border-top-left-radius': ['top-left'],
	'border-start-start-radius': ['top-left'],
	'border-top-right-radius': ['top-right'],
	'border-start-end-radius': ['top-right'],
	'border-bottom-right-radius': ['bottom-right'],
	'border-end-end-radius': ['bottom-right'],
	'border-bottom-left-radius': ['bottom-left'],
	'border-end-start-radius': ['bottom-left'],
}

const thickWidth = /^(([2-9]|\d{2,})(\.\d+)?px|medium|thick)$/

/** Effective corner radii and side styles of one block, applied in source order. */
function resolveBlock(declarations: Array<[string, string]>) {
	const radii = new Map<Corner, string>()
	const styles = new Map<string, string>()
	for (const [name, value] of declarations) {
		const corners = radiusCorners[name]
		if (corners?.length === 4) {
			const [horizontal = ''] = value.split('/')
			const [tl = '0', tr = tl, br = tl, bl = tr] = horizontal
				.trim()
				.split(/\s+/)
			radii.set('top-left', tl)
			radii.set('top-right', tr)
			radii.set('bottom-right', br)
			radii.set('bottom-left', bl)
		} else if (corners) {
			radii.set(corners[0]!, value)
		} else if (name === 'border' || name === 'border-style') {
			const style = /\b(solid|none|hidden|dashed|dotted|double)\b/.exec(value)
			if (style) {
				for (const alias of Object.keys(sideAliases)) {
					styles.set(alias, style[1]!)
				}
			}
		} else if (name.startsWith('border-')) {
			const alias = name.slice('border-'.length).replace(/-style$/, '')
			if (!(alias in sideAliases)) continue
			const style = /\b(solid|none|hidden|dashed|dotted|double)\b/.exec(value)
			if (style) styles.set(alias, style[1]!)
		}
	}
	return { radii, styles }
}

/**
 * Returns the sides of a CSS declaration block that draw a solid edge of 2px
 * or more while a corner on that side stays rounded.
 */
export function findRoundedAccentEdges(css: string) {
	const findings: Array<string> = []
	for (const block of css.matchAll(/\{([^{}]*)\}/g)) {
		const selector =
			css
				.slice(Math.max(0, block.index - 200), block.index)
				.split(/[{};]/)
				.at(-1)
				?.trim() ?? ''
		const declarations: Array<[string, string]> = []
		for (const declaration of block[1]!.split(';')) {
			const index = declaration.indexOf(':')
			if (index < 0) continue
			declarations.push([
				declaration.slice(0, index).trim().toLowerCase(),
				declaration.slice(index + 1).trim(),
			])
		}
		const { radii, styles } = resolveBlock(declarations)
		if (![...radii.values()].some((value) => !isZero(value))) continue
		const lookup = new Map(declarations)
		for (const [alias, side] of Object.entries(sideAliases)) {
			const value = lookup.get(`border-${alias}`)
			const width = lookup.get(`border-${alias}-width`)
			const solid = styles.get(alias) === 'solid'
			const thick =
				(value !== undefined &&
					solid &&
					value.split(/\s+/).some((token) => thickWidth.test(token))) ||
				(width !== undefined && solid && thickWidth.test(width))
			if (!thick) continue
			const rounded = sideCorners[side].filter(
				(corner) => radii.has(corner) && !isZero(radii.get(corner)),
			)
			if (rounded.length > 0) {
				findings.push(`${selector} border-${alias}`)
			}
		}
	}
	return findings
}

test('findRoundedAccentEdges flags rounded corners on a solid accent side', () => {
	expect(
		findRoundedAccentEdges(`
.a { border-radius: 8px; border-left: 3px solid red; }
.b { border-radius: 0 8px 8px 0; border-left: 3px solid red; }
.c { border-radius: 8px; border-top: 1px solid red; }
.d { border-radius: 8px; border-inline-start: 4px solid red; border-top-left-radius: 0; }
.e { border-left: 3px solid red; }
.f { border-radius: 6px; border-bottom-width: 2px; border-bottom-style: solid; }
.g { border-radius: 8px 8px 0 0; border-bottom: 3px solid red; }
.h { border-top-left-radius: 0; border-bottom-left-radius: 0; border-radius: 8px; border-left: 3px solid red; }
.i { border-radius: 8px; border-top-left-radius: 0; border-bottom-left-radius: 0; border-left: 3px solid red; }
.j { border-radius: 8px; border-left-width: 3px; border-left-style: none; }
.k { border-radius: 8px; border-left-width: 3px; }
`),
	).toEqual([
		'.a border-left',
		'.d border-inline-start',
		'.f border-bottom',
		'.h border-left',
	])
})

test('no stylesheet draws a solid accent edge around a rounded corner', () => {
	const files = execFileSync(
		'git',
		['ls-files', '*.css', '*.html', '*.ts', '*.tsx'],
		{ cwd: repoRoot, encoding: 'utf8' },
	)
		.split('\n')
		.filter(Boolean)
		.filter((file) => !file.endsWith('no-rounded-accent-edge-css.node.test.ts'))
	const findings = files.flatMap((file) => {
		const source = readFileSync(path.join(repoRoot, file), 'utf8')
		if (!source.includes('border-')) return []
		return findRoundedAccentEdges(source).map(
			(finding) => `${file}: ${finding}`,
		)
	})
	expect(findings).toEqual([])
})
