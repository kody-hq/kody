import type { BlockNode, InlineNode } from '@tanstack/markdown'
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import {
	findDocumentHeading,
	parseDocumentHeadings,
} from '#worker/guides/document-sections.ts'
import {
	parseLineAnchor,
	splitSourceLines,
} from '#worker/guides/line-anchor.ts'
import { parseGuideMarkdown } from '#worker/guides/parse-frontmatter.ts'
import { resolveCatalogGuide } from '#worker/guides/resolve-catalog-guide.ts'
import {
	docsCompanionPaths,
	docsIntroSlug,
	legacyDocSlugAliases,
	legacyGuideIdAliases,
	resolveLegacyDocSlug,
} from '#universal/docs-nav.ts'
import {
	nextMarkdownHeadingId,
	parseKodyMarkdown,
} from '#universal/markdown.ts'
import {
	markdownInlineText,
	markdownSectionAnchor,
} from '#universal/markdown-first-party.ts'
import type { MarkdownFileRefIssue } from './check-markdown-file-refs.ts'

const catalogFile = 'packages/worker/src/guides/catalog.ts'
const navFile = 'packages/worker/universal/docs-nav.ts'
const siteIndexes: ReadonlySet<string> = new Set(docsCompanionPaths)
const sourceFile = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|toml|sh|html|css|rs|py|sql)$/
const nonSourceFile =
	/(?:^|\/)(?:fixtures|__fixtures__|__snapshots__|test-fixtures)(?:\/|$)|\.(?:test|spec|gen|generated)\.|(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|node-shim\.d\.ts)$/
const markdownExtension = /\.mdx?$/i
const docsRoute = /^\/(?:docs|guides)(?:\/|\.|$)|^\/llms\.txt$/
const repoHosting =
	/^https:\/\/(?:raw\.githubusercontent\.com\/kody-hq\/kody\/(?:refs\/heads\/)?main|github\.com\/kody-hq\/kody\/(?:blob|tree)\/main)\//
const codeTargets =
	/https?:\/\/(?:www\.)?kody\.codes\/(?:docs|guides|llms\.txt)(?![\w-])[^\s"'`<>{}\\()\],;]*|(?<![\w./:-])\/(?:docs|guides)(?![\w-])[^\s"'`<>{}\\()\],;]*|(?<![\w./:-])\/llms\.txt\b|https:\/\/(?:raw\.githubusercontent\.com\/kody-hq\/kody\/(?:refs\/heads\/)?main|github\.com\/kody-hq\/kody\/(?:blob|tree)\/main)\/docs\/[^\s"'`<>{}\\()\],;]+|(?<![\w:])guide:[a-z][a-z0-9_-]*(?:#[\w.%~-]+)?|(?<![\w./:-])(?:\.\.?\/)*docs\/[\w./-]+\.mdx?(?:#[\w.%~-]+)?/gi
const docHelperCalls =
	/\b(docHref|docMarkdownHref|getGuideBySlug|getGuideById)\(\s*['"]([a-z0-9_-]+)['"]/g

type Target = {
	file: string
	line: number
	token: string
	markdownLink?: true
}

const nonDocExamples = new Map([
	['docs/contributing/decisions/0000-template.md', new Set(['./NNNN-slug.md'])],
	[
		'docs/contributing/decisions/0059-mcp-events-extension-behind-flag.md',
		new Set(['/docs/mcp-events/opt-in']),
	],
	[
		'packages/worker/src/app/handlers/legacy-guides-redirect.ts',
		new Set(['/docs.json', '/guides.json']),
	],
	['packages/worker/start/routes/guides[.]json.ts', new Set(['/guides.json'])],
	[
		'packages/worker/universal/package-readme-images.ts',
		new Set(['docs/README.md']),
	],
	['tools/check-worker-startup-bundles.ts', new Set(['/docs/guides/'])],
	['tools/control-kody/feature-catalog.ts', new Set(['/guides.json'])],
])

type MarkdownNode = BlockNode | InlineNode

function walkMarkdownNodes(
	nodes: ReadonlyArray<MarkdownNode>,
	visit: (node: MarkdownNode) => void,
) {
	for (const node of nodes) {
		visit(node)
		if ('children' in node && Array.isArray(node.children)) {
			walkMarkdownNodes(node.children, visit)
		}
		if (node.type === 'table') {
			for (const row of [node.header, ...node.rows]) {
				for (const cell of row) walkMarkdownNodes(cell.children, visit)
			}
		}
		if (node.type === 'list') {
			for (const item of node.items) walkMarkdownNodes(item.children, visit)
		}
	}
}

function stripFrontmatter(markdown: string) {
	return markdown.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
}

function collectTargets(file: string, content: string, markdown: boolean) {
	const targets: Array<Target> = []
	let fence: string | undefined
	const lines = content.split('\n')
	const linkedTokens = new Set<string>()
	if (markdown) {
		function addLink(token: string) {
			if (linkedTokens.has(token)) return
			linkedTokens.add(token)
			const line = lines.findIndex((source) => source.includes(token)) + 1
			targets.push({ file, line: line || 1, token, markdownLink: true })
		}
		walkMarkdownNodes(
			parseKodyMarkdown(stripFrontmatter(content), true).children,
			(node) => {
				if (node.type === 'link') addLink(node.href)
				if (node.type === 'html') {
					for (const match of node.value.matchAll(
						/<a\b[^>]*\bhref=["']([^"']+)["']/gi,
					))
						addLink(match[1]!)
				}
			},
		)
	}
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!
		if (markdown) {
			const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
			if (marker) {
				if (!fence) fence = marker[1]!
				else if (marker[1]!.startsWith(fence) && !marker[2]!.trim())
					fence = undefined
				continue
			}
			if (fence) continue
		}
		for (const match of line.matchAll(codeTargets)) {
			const token = match[0].replace(/\.+$/, '')
			const suffix = line.slice(match.index + match[0].length)
			if (suffix.startsWith('<') && /[/_]$/.test(token)) continue
			if (
				suffix.startsWith('${') ||
				(token.endsWith('$') && suffix.startsWith('{'))
			)
				continue
			if (/(?:^|\/)(?:[:$]\w+|\*+)/.test(token) || token.endsWith('$')) continue
			if (linkedTokens.has(token)) continue
			targets.push({ file, line: i + 1, token })
		}
		if (!markdown) {
			for (const [, helper, slug] of line.matchAll(docHelperCalls)) {
				const token =
					helper === 'getGuideById'
						? 'guide:' + slug
						: '/docs/' + slug + (helper === 'docMarkdownHref' ? '.md' : '')
				targets.push({ file, line: i + 1, token })
			}
		}
	}
	return targets.filter(
		(target) => !nonDocExamples.get(file)?.has(target.token),
	)
}

function decode(s: string) {
	try {
		return decodeURIComponent(s)
	} catch {
		return s
	}
}

function documentAnchors(markdown: string, site: boolean) {
	const anchors = new Set<string>()
	const seen = new Map<string, number>()
	const body = stripFrontmatter(markdown)
	const document = parseKodyMarkdown(
		site ? body.replace(/^# [^\n]*\n+/, '') : body,
		site,
	)
	walkMarkdownNodes(document.children, (node) => {
		if (node.type === 'heading') {
			const text = markdownInlineText(node.children)
			if (site) {
				anchors.add(nextMarkdownHeadingId(seen, text))
			} else {
				const base = text
					.toLowerCase()
					.replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
					.replace(/ /g, '-')
				let slug = base
				let suffix = 0
				while (anchors.has(slug)) slug = base + '-' + String(++suffix)
				anchors.add(slug)
			}
		} else if (node.type === 'html' && site) {
			const alias = markdownSectionAnchor(node.value)
			if (alias) anchors.add(alias)
		} else if (node.type === 'html') {
			for (const match of node.value.matchAll(
				/<a\b[^>]*\b(?:id|name)=["']([^"']+)["']/gi,
			)) {
				anchors.add(match[1]!)
			}
		}
	})
	return anchors
}

function siteDocPath(raw: string) {
	if (/^https?:\/\/(?:www\.)?kody\.codes\//i.test(raw))
		return new URL(raw).pathname
	if (raw.startsWith('/')) return raw
	return null
}

export function createDocLinkValidator(input: {
	markdownFiles: ReadonlyMap<string, string>
	catalogSource: string
	fileExists: (file: string) => Promise<boolean>
}) {
	const guides = [
		...input.catalogSource.matchAll(
			/import\s+(\w+)\s+from\s+['"](?:\.\.\/)+(docs\/guides\/[^'"]+\.md)['"]/g,
		),
	].flatMap((match) => {
		const [, variable, file] = match
		if (!variable || !file) return []
		const entry = new RegExp(
			'slug:\\s*[\'"]([a-z0-9-]+)[\'"],\\s*raw:\\s*' + variable + '\\b',
		).exec(input.catalogSource)
		const raw = input.markdownFiles.get(file)
		if (!entry || raw == null) return []
		return [parseGuideMarkdown(entry[1]!, raw)]
	})
	const guideBySlug = new Map(guides.map((guide) => [guide.slug, guide]))
	const anchorCache = new Map<string, Set<string>>()
	function hasAnchor(
		key: string,
		markdown: string,
		fragment: string,
		site: boolean,
	) {
		let anchors = anchorCache.get(key)
		if (!anchors) {
			anchors = documentAnchors(markdown, site)
			anchorCache.set(key, anchors)
		}
		return anchors.has(decode(fragment))
	}
	function validGuideSection(body: string, fragment: string) {
		const line = parseLineAnchor(fragment)
		if (line.status === 'invalid') return false
		if (line.status === 'ok')
			return line.endLine <= splitSourceLines(body).length
		return findDocumentHeading(parseDocumentHeadings(body), fragment) != null
	}
	async function validate(target: Target): Promise<string | null> {
		const { file, token } = target
		const [raw = '', fragment = ''] = token.split('#', 2)
		if (raw.startsWith('guide:')) {
			const id = raw.slice('guide:'.length)
			const resolved = resolveCatalogGuide(guides, id)
			const guide = guides.find((guide) => guide.id === resolved?.id)
			if (!guide) return 'does not resolve to a catalog guide'
			const section = fragment || resolved?.aliasSection
			return section && !validGuideSection(guide.body, section)
				? 'does not resolve to a guide section'
				: null
		}
		const pathname = siteDocPath(raw.split('?', 1)[0]!)
		if (pathname && docsRoute.test(pathname)) {
			const canonical = pathname
				.replace(/^\/guides(?=\/|\.|$)/, '/docs')
				.replace(/\/$/, '')
			if (siteIndexes.has(canonical))
				return fragment ? 'does not resolve to a docs index anchor' : null
			const slug =
				canonical === '/docs' || canonical === '/docs.md'
					? docsIntroSlug
					: /^\/docs\/([a-z0-9-]+)(?:\.md|\/og\.png)?$/.exec(canonical)?.[1]
			if (!slug) return 'does not resolve to a docs route'
			const alias = resolveLegacyDocSlug(slug)
			const guide = guideBySlug.get(alias.slug)
			if (
				!guide ||
				(canonical.endsWith('/og.png') && !guide.ogImage && !guide.image)
			)
				return 'does not resolve to a docs route'
			const anchor = canonical.endsWith('.md')
				? fragment
				: alias.fragment || fragment
			return anchor &&
				!hasAnchor('site:' + guide.slug, guide.body, anchor, true)
				? 'does not resolve to a docs heading'
				: null
		}
		const repoUrl = repoHosting.test(raw)
		if (repoUrl && !raw.replace(repoHosting, '').startsWith('docs/'))
			return null
		const candidate = decode(
			repoUrl ? raw.replace(repoHosting, '') : raw.split('?', 1)[0]!,
		)
		if (/^[a-z][\w+.-]*:|^\//i.test(candidate)) return null
		if (
			!target.markdownLink &&
			!repoUrl &&
			!/^(?:\.\.?\/)*docs\/.+\.mdx?$/.test(candidate)
		)
			return null
		const repoFile = !candidate
			? file
			: path.posix.normalize(
					repoUrl || (!target.markdownLink && candidate.startsWith('docs/'))
						? candidate
						: path.posix.join(path.posix.dirname(file), candidate),
				)
		if (repoFile === '..' || repoFile.startsWith('../')) return null
		const markdown = input.markdownFiles.get(repoFile)
		if (
			!repoUrl &&
			target.markdownLink &&
			!markdownExtension.test(repoFile) &&
			markdown == null
		)
			return null
		if (markdown == null && !(await input.fileExists(repoFile)))
			return 'does not exist in the repository'
		if (
			fragment &&
			markdown != null &&
			!hasAnchor('repo:' + repoFile, markdown, fragment, false)
		) {
			const line = parseLineAnchor(fragment)
			if (
				!repoUrl ||
				line.status !== 'ok' ||
				line.endLine > splitSourceLines(markdown).length
			) {
				return 'does not resolve to a repository heading'
			}
		}
		return null
	}
	async function check(targets: ReadonlyArray<Target>) {
		const results = await Promise.all(
			targets.map(async (target): Promise<MarkdownFileRefIssue | null> => {
				const reason = await validate(target)
				return reason
					? {
							file: target.file,
							line: target.line,
							reference: target.token,
							message: '`' + target.token + '` ' + reason + '.',
						}
					: null
			}),
		)
		return results.filter((issue) => issue != null)
	}
	return {
		checkSource: (file: string, content: string, markdown = false) =>
			check(collectTargets(file, content, markdown)),
		checkAliases: () =>
			check([
				...Object.keys(legacyDocSlugAliases).map((slug) => ({
					file: navFile,
					line: 1,
					token: '/docs/' + slug,
				})),
				...Object.keys(legacyGuideIdAliases).map((id) => ({
					file: navFile,
					line: 1,
					token: 'guide:' + id,
				})),
			]),
	}
}

export async function checkDocLinkTargets(
	repoRoot: string,
	markdownFiles: ReadonlyMap<string, string>,
) {
	const { stdout } = await promisify(execFile)(
		'git',
		['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
		{
			cwd: repoRoot,
			maxBuffer: 8 * 1024 * 1024,
		},
	)
	const validator = createDocLinkValidator({
		markdownFiles,
		catalogSource: await readFile(path.join(repoRoot, catalogFile), 'utf8'),
		fileExists: async (file) => {
			try {
				const info = await stat(path.join(repoRoot, file))
				return info.isFile() || info.isDirectory()
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
				return false
			}
		},
	})
	const codeFiles = stdout
		.split('\0')
		.filter(
			(file) =>
				sourceFile.test(file) &&
				!nonSourceFile.test(file) &&
				file !== 'tools/check-doc-link-targets.ts',
		)
	const results = await Promise.all([
		...Array.from(markdownFiles, ([file, content]) =>
			file.startsWith('packages/worker/src/blog/posts/')
				? []
				: validator.checkSource(file, content, true),
		),
		...codeFiles.map(async (file) => {
			try {
				const content = await readFile(path.join(repoRoot, file), 'utf8')
				return await validator.checkSource(file, content)
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
				return []
			}
		}),
		validator.checkAliases(),
	])
	return results.flat()
}
