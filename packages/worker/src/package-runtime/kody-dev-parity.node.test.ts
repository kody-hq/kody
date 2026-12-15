import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { alwaysRemoteBindingKeys } from '../../../dev-runtime/src/local-config.ts'
import {
	kodyDevAllowlist,
	kodyDevBoundaryBridgeMethods,
	kodyDevBoundaryMocks,
	kodyDevWontDo,
} from '../../../dev-runtime/src/surface.ts'
import { slugifyDocumentHeading } from '../guides/document-sections.ts'
import { getPackageAppSandboxBridgeMethods } from './package-app-bridge-methods.ts'
import { kodyRuntimeSharedExportNames } from './runtime-source-modules.ts'

/**
 * Drift guard for `kody dev`. The mock target runs the hosted package runtime
 * on local workers, so every runtime export and bridge method is real unless it
 * is a named boundary mock. The working-tree bridge used by `--target prod`
 * must export the same names, and anything it nulls or refuses must be an open
 * gap on the allowlist or an intentional won't-do, each with a docs entry.
 */
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
const read = (path: string) => readFileSync(`${repoRoot}${path}`, 'utf8')

function headingsBySlug(markdown: string) {
	return new Map(
		[...markdown.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => [
			heading!
				.trim()
				.toLowerCase()
				.replace(/[^a-z0-9 -]/g, '')
				.replace(/ /g, '-'),
			heading!.trim(),
		]),
	)
}

function headingSlugs(markdown: string) {
	return new Set(headingsBySlug(markdown).keys())
}

const legacyRuntimeSource = read(
	'packages/cli/src/package-local-runtime-source.ts',
)
const openGapExports = kodyDevAllowlist.flatMap((e) => e.exports)
const wontDoExports = kodyDevWontDo.flatMap((e) => e.exports)
const acceptedExports = new Set([...openGapExports, ...wontDoExports])

test("every allowlist, won't-do and boundary mock entry links a docs heading", () => {
	const links = [
		...kodyDevAllowlist.map((entry) => entry.docs),
		...kodyDevWontDo.map((entry) => entry.docs),
		...Object.values(kodyDevBoundaryMocks),
	]
	for (const link of links) {
		const [path, anchor] = link.split('#')
		expect(anchor, link).toBeTruthy()
		expect(headingSlugs(read(path!)), link).toContain(anchor)
	}
})

test('bindings dropped from the local stack are named boundary mocks', () => {
	for (const key of alwaysRemoteBindingKeys) {
		expect(Object.keys(kodyDevBoundaryMocks)).toContain(key)
	}
})

test('every bridge method runs real code or a named boundary mock', () => {
	const methods = new Set<string>(getPackageAppSandboxBridgeMethods())
	for (const method of Object.keys(kodyDevBoundaryBridgeMethods)) {
		expect(methods, `${method} is not a bridge method anymore`).toContain(
			method,
		)
	}
})

test('the working-tree bridge exports every hosted runtime export', () => {
	const exported = new Set(
		[
			...legacyRuntimeSource.matchAll(
				/^export (?:const|function|async function) (\w+)/gm,
			),
		].map(([, name]) => name),
	)
	for (const name of kodyRuntimeSharedExportNames) {
		expect(exported, `kody:runtime export ${name}`).toContain(name)
	}
})

test('nulled or refused working-tree exports are allowlisted', () => {
	const nulled = [
		...legacyRuntimeSource.matchAll(/^export const (\w+) = null;/gm),
	].map(([, name]) => name!)
	const refused = [
		...[
			...legacyRuntimeSource.matchAll(
				/^export function (\w+)\(\) \{\n\tthrow new Error/gm,
			),
		].map(([, name]) => name!),
		...[
			...legacyRuntimeSource.matchAll(/function __kody(\w+)Unavailable\(/g),
		].map(([, name]) => name!.charAt(0).toLowerCase() + name!.slice(1)),
	]
	for (const name of [...nulled, ...refused]) {
		expect(
			acceptedExports,
			`${name} is null or refused in package-local-runtime-source.ts`,
		).toContain(name)
	}
	// Entries come off both lists as soon as the bridge serves them.
	expect([...acceptedExports].sort()).toEqual([...nulled, ...refused].sort())
})

test("open gaps and won't-do entries do not overlap", () => {
	expect(openGapExports.filter((name) => wontDoExports.includes(name))).toEqual(
		[],
	)
	expect(new Set(wontDoExports).size).toBe(wontDoExports.length)
})

test("prod refusals link the won't-do section on kody.codes", () => {
	for (const entry of kodyDevWontDo) {
		const [path, anchor] = entry.docs.split('#')
		const heading = headingsBySlug(read(path!)).get(anchor!)
		expect(heading, entry.docs).toBeTruthy()
		const url = `https://kody.codes/docs/package-apps#${slugifyDocumentHeading(heading!)}`
		expect(legacyRuntimeSource, entry.title).toContain(url)
	}
})
