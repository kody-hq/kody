import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import { isExecutedDirectly } from './node-runtime.ts'

export const defaultWorkspaceConfigPath = 'pnpm-workspace.yaml'
export const defaultOverridesDocPath = path.join(
	'docs',
	'contributing',
	'dependency-overrides.md',
)

export type OverrideTarget = {
	packageName: string
	parents: Array<string>
}

export type OverrideDocHeading = {
	line: number
	packageName: string | undefined
	parents: Array<string>
}

export type DependencyOverridesCheckResult = {
	ok: boolean
	errors: Array<string>
}

/**
 * pnpm writes a nested override as `parent>child` (`satori>fflate`); a plain
 * key overrides the package everywhere.
 */
export function listOverrideTargets(
	overrides: Record<string, unknown>,
): Array<OverrideTarget> {
	return Object.keys(overrides).map((key) => {
		const chain = key.split('>').map((part) => part.trim())
		const last = chain.at(-1) ?? key
		// `name@range` selectors keep only the package name.
		const packageName = last.replace(/(?<=.)@[^@/]*$/, '')
		return { packageName, parents: chain.slice(0, -1) }
	})
}

const fencePattern = /^ {0,3}(?<fence>`{3,}|~{3,})/

/**
 * Only code spans before `→` identify the override (package, then nested
 * parents); spans after it are version ranges.
 */
export function parseOverrideDocHeadings(
	markdown: string,
): Array<OverrideDocHeading> {
	const headings: Array<OverrideDocHeading> = []
	let openFence: string | null = null
	for (const [index, text] of markdown.split('\n').entries()) {
		const fence = fencePattern.exec(text)?.groups?.fence
		if (openFence) {
			if (
				fence !== undefined &&
				fence[0] === openFence[0] &&
				fence.length >= openFence.length &&
				text.trim() === fence
			) {
				openFence = null
			}
			continue
		}
		if (fence) {
			openFence = fence
			continue
		}
		if (!text.startsWith('### ')) continue
		const identity = text.split('→')[0] ?? ''
		const codeSpans = [...identity.matchAll(/`([^`]+)`/g)].flatMap((match) =>
			match[1] ? [match[1]] : [],
		)
		headings.push({
			line: index + 1,
			packageName: codeSpans[0],
			parents: codeSpans.slice(1),
		})
	}
	return headings
}

function describeTarget(target: OverrideTarget): string {
	return [...target.parents, target.packageName].join('>')
}

export function findOverrideDocumentationErrors(input: {
	targets: ReadonlyArray<OverrideTarget>
	headings: ReadonlyArray<OverrideDocHeading>
	docPath?: string
}): Array<string> {
	const docPath = input.docPath ?? defaultOverridesDocPath
	const errors: Array<string> = []
	for (const target of input.targets) {
		const documented = input.headings.some(
			(heading) =>
				heading.packageName === target.packageName &&
				target.parents.every((parent) => heading.parents.includes(parent)),
		)
		if (!documented) {
			const parentHint =
				target.parents.length > 0
					? ` that also names ${target.parents.map((parent) => `\`${parent}\``).join(', ')}`
					: ''
			errors.push(
				`pnpm-workspace.yaml override "${describeTarget(target)}" has no "### \`${target.packageName}\`" heading${parentHint} in ${docPath}. Document why it exists and when it can be removed.`,
			)
		}
	}
	for (const heading of input.headings) {
		const { packageName } = heading
		if (packageName === undefined) {
			errors.push(
				`${docPath}:${heading.line} heading must start with the overridden package name in backticks.`,
			)
			continue
		}
		const packageTargets = input.targets.filter(
			(target) => target.packageName === packageName,
		)
		if (packageTargets.length === 0) {
			errors.push(
				`${docPath}:${heading.line} documents \`${packageName}\`, but pnpm-workspace.yaml has no override for it. Remove the stale section.`,
			)
			continue
		}
		for (const parent of heading.parents) {
			if (!packageTargets.some((target) => target.parents.includes(parent))) {
				errors.push(
					`${docPath}:${heading.line} names \`${parent}\` for \`${packageName}\`, but pnpm-workspace.yaml has no "${parent}>${packageName}" override. Remove the stale parent.`,
				)
			}
		}
	}
	return errors
}

export async function checkDependencyOverrides(
	cwd: string = process.cwd(),
	workspaceConfigPath: string = defaultWorkspaceConfigPath,
	docPath: string = defaultOverridesDocPath,
): Promise<DependencyOverridesCheckResult> {
	const configSource = await readFile(
		path.join(cwd, workspaceConfigPath),
		'utf8',
	)
	let config: { overrides?: Record<string, unknown> } | null
	try {
		// `yaml` rejects repeated keys, so a duplicated override cannot hide.
		config = parse(configSource) as typeof config
	} catch (error) {
		return {
			ok: false,
			errors: [
				`${workspaceConfigPath} does not parse: ${error instanceof Error ? error.message : String(error)}`,
			],
		}
	}
	const docSource = await readFile(path.join(cwd, docPath), 'utf8')
	const errors = findOverrideDocumentationErrors({
		targets: listOverrideTargets(config?.overrides ?? {}),
		headings: parseOverrideDocHeadings(docSource),
		docPath,
	})
	return { ok: errors.length === 0, errors }
}

if (isExecutedDirectly(import.meta.url)) {
	const result = await checkDependencyOverrides()
	for (const error of result.errors) {
		console.error(error)
	}
	if (!result.ok) {
		process.exitCode = 1
	}
}
