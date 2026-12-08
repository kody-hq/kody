import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { collectModuleImportNodes } from '#worker/package-runtime/import-specifiers.ts'
import { transferTopic } from './subscription-repoints.ts'

export async function rewriteTransferRelease(input: {
	files: Record<string, string>
	manifestPath: string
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
	if (manifest.kody?.emits) {
		manifest.kody.emits = Object.fromEntries(
			Object.entries(manifest.kody.emits).map(([topic, schema]) => [
				transferTopic(topic, input.fromSlug, input.toSlug),
				schema,
			]),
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
	files[input.manifestPath] = `${JSON.stringify(manifest, null, '\t')}\n`
	for (const [path, original] of Object.entries(input.files)) {
		if (!/\.[cm]?[jt]sx?$/u.test(path) || !original.includes('kody:@')) continue
		const nodes = await collectModuleImportNodes(original, {
			includeTypeOnly: true,
			includeRequire: true,
			filePath: path,
		})
		if (nodes.parseError) throw new Error('Could not parse package imports.')
		let content = original
		for (const node of nodes.literalImports.toSorted(
			(a, b) => b.start - a.start,
		)) {
			const match = /^kody:(@[^/]+\/[^/#?]+)(.*)$/u.exec(node.specifier)
			if (!match) continue
			const renamed = input.renames.get(match[1]!)
			if (!renamed) continue
			content =
				content.slice(0, node.start) +
				JSON.stringify(`kody:${renamed}${match[2]}`) +
				content.slice(node.end)
		}
		if (content === original) continue
		files[path] = content
		edits.push(path)
	}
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
