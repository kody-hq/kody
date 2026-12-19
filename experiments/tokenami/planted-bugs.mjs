import { chromium } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { compile, serialize, stringify } from 'stylis'
import { cases } from './bug-cases.mjs'

const root = resolve('experiments/tokenami/.local/bug-fixtures')
const tools = resolve('node_modules/.bin')
const tokenamiConfig = '../../../../.tokenami/tokenami.config.ts'
mkdirSync(join(root, '.tokenami'), { recursive: true })
writeFileSync(
	join(root, '.tokenami/tokenami.config.ts'),
	`
import config from '../${tokenamiConfig}'
export default () => ({ ...config(), include: ['./*.ts'] })
`,
)
writeFileSync(
	join(root, '.tokenami/tokenami.env.d.ts'),
	`
import config from './tokenami.config.ts'
declare module 'tokenami' {
	interface TokenamiConfig extends ReturnType<typeof config> {}
}
`,
)
function writeTsconfig(files) {
	writeFileSync(
		join(root, 'tsconfig.json'),
		JSON.stringify({
			compilerOptions: {
				noEmit: true,
				strict: true,
				skipLibCheck: true,
				target: 'ES2023',
				module: 'ESNext',
				moduleResolution: 'Bundler',
				allowImportingTsExtensions: true,
				plugins: [{ name: 'tokenami' }],
			},
			include: [...files, '.tokenami/tokenami.env.d.ts'],
		}),
	)
}

const emotionImports = `
import { css, type CSSObject } from '@emotion/react'
import { colors, spacing, mq } from '../../../../packages/worker/universal/styles/tokens.ts'
const tones = { neutral: { color: colors.textMuted }, accent: { color: colors.primary } }
const tone = (value: { tone: keyof typeof tones }) => tones[value.tone] ?? {}
`
const tokenamiImports = `
import { createCss } from '@tokenami/css'
const css = createCss(null, { escapeSpecialChars: false })
const tone = css.compose({
	variants: { tone: {
		neutral: { '--color': 'var(--color_textMuted)' },
		accent: { '--color': 'var(--color_primary)' }
	} }
})
const props = (value: ReturnType<typeof tone>) => ({ className: value[0], style: value[1] })
`
for (const [
	id,
	,
	emotionGood,
	emotionBad,
	tokenamiGood,
	tokenamiBad,
] of cases) {
	writeFileSync(
		join(root, `emotion-${id}.ts`),
		`${emotionImports}
export const good = css(${emotionGood} satisfies CSSObject)
export const bad = css(${emotionBad} satisfies CSSObject)
`,
	)
	const wrap = (value) =>
		value.startsWith('tone(') ? `props(${value})` : `css(${value})`
	writeFileSync(
		join(root, `tokenami-${id}.ts`),
		`${tokenamiImports}
export const good = ${wrap(tokenamiGood)}
export const bad = ${wrap(tokenamiBad)}
`,
	)
}

const fixtureFiles = cases.flatMap(([id]) => [
	`emotion-${id}.ts`,
	`tokenami-${id}.ts`,
])
writeTsconfig(fixtureFiles)
function diagnostics(bin, args) {
	const result = spawnSync(join(tools, bin), args, {
		cwd: root,
		encoding: 'utf8',
	})
	if (result.error) throw result.error
	const log = stripVTControlCharacters(result.stdout + result.stderr)
	if (result.status !== 0 && !fixtureFiles.some((name) => log.includes(name))) {
		throw new Error(`${bin} failed without fixture diagnostics: ${log}`)
	}
	return log
}
const tsc = diagnostics('tsc', ['--pretty', 'false'])
const oxlint = diagnostics(
	'oxlint',
	fixtureFiles.map((name) => join(root, name)),
)
const tokenamiCheck = cases
	.map(([id]) => {
		writeTsconfig([`emotion-${id}.ts`, `tokenami-${id}.ts`])
		return diagnostics('tokenami', ['check'])
	})
	.join('\n')
writeTsconfig(fixtureFiles)
const results = { tsc, tokenamiCheck, oxlint }
for (const [name, log] of Object.entries(results)) {
	writeFileSync(join(root, `${name}.log`), log)
}

const generation = spawnSync(
	join(tools, 'tokenami'),
	['--output', 'fixtures.css'],
	{
		cwd: root,
		encoding: 'utf8',
	},
)
if (generation.status !== 0)
	throw new Error(generation.stdout + generation.stderr)
const stylesheet = readFileSync(join(root, 'fixtures.css'), 'utf8')
const base = readFileSync('packages/worker/public/styles.css', 'utf8')
const browser = await chromium.launch()
const rows = []
try {
	const page = await browser.newPage({
		viewport: { width: 800, height: 400 },
		colorScheme: 'light',
	})
	for (const [id, property] of cases) {
		for (const system of ['emotion', 'tokenami']) {
			const file = `${system}-${id}.ts`
			const { good, bad } = await import(join(root, file))
			const rendered = []
			for (const fixture of [good, bad]) {
				const fixtureSheet =
					system === 'emotion'
						? serialize(compile(`.test{${fixture.styles}}`), stringify)
						: stylesheet
				await page.setContent(
					`<style>${base}</style><style>${fixtureSheet}</style><div style="color: purple"><div class="test">Sample</div></div>`,
				)
				const target = page.locator('div.test')
				if (system === 'tokenami') {
					await target.evaluate((element, props) => {
						element.className += ` ${props.className ?? ''}`
						for (const [key, value] of Object.entries(props.style ?? {})) {
							element.style.setProperty(key, value)
						}
					}, fixture)
				}
				if (id === '04') await target.hover()
				rendered.push(
					await target.evaluate(
						(element, prop) => getComputedStyle(element).getPropertyValue(prop),
						property,
					),
				)
			}
			rows.push({
				id,
				system,
				...Object.fromEntries(
					Object.entries(results).map(([name, log]) => {
						const source = readFileSync(join(root, file), 'utf8')
						const plantedLine =
							source
								.split('\n')
								.findIndex((line) => line.startsWith('export const bad')) + 1
						return [
							name,
							log.includes(`${file}:${plantedLine}:`) ||
								log.includes(`${file}(${plantedLine},`),
						]
					}),
				),
				expected: rendered[0],
				actual: rendered[1],
				runtimeMismatch: rendered[0] !== rendered[1],
			})
		}
	}
} finally {
	await browser.close()
}
writeFileSync(join(root, 'results.json'), JSON.stringify(rows, null, 2) + '\n')
console.table(rows)
