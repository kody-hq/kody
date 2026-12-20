import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { verifyTokenami } from '../tools/verify-tokenami.ts'

// These esbuild fixtures run without Vite, including on a fresh checkout.
// Build once per test process, leaving Vite's own stylesheet untouched.
let styles: string | undefined
export function fixtureCss() {
	if (styles !== undefined) return styles

	const root = resolve(import.meta.dirname, '..')
	const output = `packages/worker/.generated/tokenami-fixture-${process.pid}.css`
	const outputPath = resolve(root, output)
	try {
		execFileSync(
			process.execPath,
			[resolve(root, 'node_modules/tokenami/bin.js'), '--output', output],
			{ cwd: root },
		)
		// The fixture hosts don't serve fonts. Use the app's fallback stacks.
		const globalCss = readFileSync(
			resolve(root, 'packages/worker/public/styles.css'),
			'utf8',
		).replace(/@font-face\s*\{[^}]*\}/g, '')
		const sheet = readFileSync(outputPath, 'utf8')
		verifyTokenami(sheet)
		styles = `${globalCss}\n${sheet}\n`
		return styles
	} finally {
		rmSync(outputPath, { force: true })
	}
}
