import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { collectModuleImportNodes } from '#worker/package-runtime/import-specifiers.ts'
import { normalizeRepoWorkspacePath } from '#worker/repo/manifest.ts'
import {
	collectEventDispatchEdits,
	UnverifiedTransferEventDispatch,
} from './rewrite-event-dispatch.ts'
import { transferTopic } from './subscription-repoints.ts'

const scopedKodyImport = /^kody:(@[^/]+\/[^/#?]+)(.*)$/u

async function transferImportNodes(path: string, content: string) {
	if (!content.includes('kody:@')) return []
	const nodes = await collectModuleImportNodes(content, {
		includeTypeOnly: true,
		includeRequire: true,
		filePath: path,
	})
	if (nodes.parseError) throw new Error('Could not parse package imports.')
	return nodes.literalImports
}

export async function usesTransferDependencyRewrite(
	files: Record<string, string>,
	manifestPath: string,
	rewriteSources: ReadonlySet<string>,
) {
	const content = files[manifestPath]
	if (typeof content !== 'string') throw new Error('Missing package manifest.')
	const manifest = JSON.parse(content) as {
		kody?: { dependencies?: Record<string, unknown> }
	}
	if (
		Object.keys(manifest.kody?.dependencies ?? {}).some((name) =>
			rewriteSources.has(name),
		)
	)
		return true
	for (const [path, original] of Object.entries(files)) {
		if (!/\.[cm]?[jt]sx?$/u.test(path)) continue
		for (const node of await transferImportNodes(path, original)) {
			const match = scopedKodyImport.exec(node.specifier)
			if (match && rewriteSources.has(match[1]!)) return true
		}
	}
	return false
}

export async function rewriteTransferRelease(input: {
	files: Record<string, string>
	manifestPath: string
	sourceRoot?: string | null
	targetName: string
	fromSlug: string
	toSlug: string
	renames: ReadonlyMap<string, string>
	subscriptions?: ReadonlyMap<string, string>
	requiredEmittedTopics?: ReadonlyArray<string>
}) {
	const manifestContent = input.files[input.manifestPath]
	if (typeof manifestContent !== 'string')
		throw new Error('Missing package manifest.')
	const manifest = JSON.parse(manifestContent) as {
		name: string
		kody?: {
			emits?: Record<string, unknown>
			subscriptions?: Record<string, unknown>
			dependencies?: Record<string, unknown>
		}
	}
	manifest.name = input.targetName
	if (manifest.kody?.dependencies) {
		manifest.kody.dependencies = Object.fromEntries(
			Object.entries(manifest.kody.dependencies).map(([name, range]) => [
				input.renames.get(name) ?? name,
				range,
			]),
		)
	}
	const dispatchTopics = new Map<string, string>()
	const requiredTopics = new Set(input.requiredEmittedTopics)
	if (manifest.kody?.emits) {
		manifest.kody.emits = Object.fromEntries(
			Object.entries(manifest.kody.emits).map(([topic, schema]) => {
				const target = transferTopic(topic, input.fromSlug, input.toSlug)
				if (topic !== target && requiredTopics.size)
					dispatchTopics.set(topic, target)
				return [target, schema]
			}),
		)
	}
	for (const [from, to] of input.subscriptions ?? []) {
		const subscriptions = manifest.kody?.subscriptions
		if (
			!subscriptions ||
			!Object.hasOwn(subscriptions, from) ||
			Object.hasOwn(subscriptions, to)
		)
			throw new Error('The published subscription cannot be repointed.')
		subscriptions[to] = subscriptions[from]
		delete subscriptions[from]
	}
	for (const topic of input.requiredEmittedTopics ?? []) {
		if (!Object.hasOwn(manifest.kody?.emits ?? {}, topic))
			throw new Error(
				'The published release does not emit the required destination topic.',
			)
	}
	const files = { ...input.files }
	const edits = [input.manifestPath]
	const verifiedTopics = new Set<string>()
	const root = normalizeRepoWorkspacePath(input.sourceRoot ?? '').replace(
		/\/+$/u,
		'',
	)
	files[input.manifestPath] = `${JSON.stringify(manifest, null, '\t')}\n`
	for (const [path, original] of Object.entries(input.files)) {
		if (!/\.[cm]?[jt]sx?$/u.test(path)) continue
		const replacements: Array<{ start: number; end: number; value: string }> =
			[]
		if (
			dispatchTopics.size &&
			(!root || normalizeRepoWorkspacePath(path).startsWith(`${root}/`))
		)
			for (const edit of await collectEventDispatchEdits(
				original,
				path,
				dispatchTopics,
				verifiedTopics,
			))
				replacements.push({ ...edit, value: edit.topic })
		for (const node of await transferImportNodes(path, original)) {
			const match = scopedKodyImport.exec(node.specifier)
			if (!match) continue
			const renamed = input.renames.get(match[1]!)
			if (!renamed) continue
			replacements.push({
				start: node.start,
				end: node.end,
				value: `kody:${renamed}${match[2]}`,
			})
		}
		let content = original
		for (const edit of replacements.sort((a, b) => b.start - a.start)) {
			content =
				content.slice(0, edit.start) +
				JSON.stringify(edit.value) +
				content.slice(edit.end)
		}
		if (content === original) continue
		files[path] = content
		edits.push(path)
	}
	if ([...requiredTopics].some((topic) => !verifiedTopics.has(topic)))
		throw new UnverifiedTransferEventDispatch()
	return {
		files,
		edits,
		manifest: parseAuthoredPackageJson({
			content: files[input.manifestPath]!,
			manifestPath: input.manifestPath,
			expectedPackageScope: input.toSlug,
		}),
	}
}
