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

function cornerRadii(declarations: Map<string, string>) {
	const radii = new Map<Corner, string>()
	const shorthand = declarations.get('border-radius')
	if (shorthand) {
		const [horizontal = ''] = shorthand.split('/')
		const parts = horizontal.trim().split(/\s+/)
		const [tl = '0', tr = tl, br = tl, bl = tr] = parts
		radii.set('top-left', tl)
		radii.set('top-right', tr)
		radii.set('bottom-right', br)
		radii.set('bottom-left', bl)
	}
	for (const corner of [
		'top-left',
		'top-right',
		'bottom-right',
		'bottom-left',
	] as const) {
		const value = declarations.get(`border-${corner}-radius`)
		if (value !== undefined) radii.set(corner, value)
	}
	return radii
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
		const declarations = new Map<string, string>()
		for (const declaration of block[1]!.split(';')) {
			const index = declaration.indexOf(':')
			if (index < 0) continue
			declarations.set(
				declaration.slice(0, index).trim().toLowerCase(),
				declaration.slice(index + 1).trim(),
			)
		}
		const radii = cornerRadii(declarations)
		if (![...radii.values()].some((value) => !isZero(value))) continue
		for (const [alias, side] of Object.entries(sideAliases)) {
			const value = declarations.get(`border-${alias}`)
			const width = declarations.get(`border-${alias}-width`)
			const thick =
				(value !== undefined &&
					/\bsolid\b/.test(value) &&
					/(^|\s)(([2-9]|\d{2,})(\.\d+)?px|medium|thick)\b/.test(value)) ||
				(width !== undefined &&
					/^(([2-9]|\d{2,})(\.\d+)?px|medium|thick)$/.test(width))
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
.f { border-radius: 6px; border-bottom-width: 2px; }
.g { border-radius: 8px 8px 0 0; border-bottom: 3px solid red; }
`),
	).toEqual(['.a border-left', '.d border-inline-start', '.f border-bottom'])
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
