import {
	parse,
	serialize,
	defaultTreeAdapter,
	type DefaultTreeAdapterTypes,
} from 'parse5'
import postcss from 'postcss'
import valueParser from 'postcss-value-parser'
import type { z } from 'zod'
import {
	isHyperframesRuntimeUrl,
	type hyperFramesImportSchema,
} from '#universal/workspace-presentation.ts'

type Assets = NonNullable<z.infer<typeof hyperFramesImportSchema>['assets']>
const bundleRoot = 'https://presentation.invalid/'
const mediaTypes = /^(?:image\/|audio\/|video\/|font\/|application\/font-woff$)/

function assetUrl(path: string, base: string) {
	const url = new URL(path, base)
	if (
		!['http:', 'https:'].includes(url.protocol) ||
		url.username ||
		url.password
	)
		throw new Error('Invalid presentation asset path.')
	url.hash = ''
	return url.href
}

export function assemblePresentationBundle(html: string, assets: Assets) {
	const files = new Map(
		Object.entries(assets).map(([path, asset]) => [
			assetUrl(path, bundleRoot),
			asset,
		]),
	)
	if (files.size !== Object.keys(assets).length)
		throw new Error('Two presentation assets resolve to the same URL.')
	function read(path: string, base: string) {
		const asset = files.get(assetUrl(path, base))
		if (!asset) throw new Error('Supply the presentation asset ' + path + '.')
		return asset
	}
	function media(path: string, base: string) {
		if (/^(?:data:|#)/i.test(path)) return path
		const asset = read(path, base)
		if (asset.encoding !== 'base64' || !mediaTypes.test(asset.mediaType))
			throw new Error('Expected a media or font asset for ' + path + '.')
		return `data:${asset.mediaType};base64,${asset.content}`
	}
	function cssValue(value: string, base: string) {
		const parsed = valueParser(value)
		parsed.walk((node) => {
			if (node.type !== 'function' || node.value.toLowerCase() !== 'url') return
			const source = node.nodes[0]
			if (!source || (source.type !== 'string' && source.type !== 'word'))
				return
			node.nodes = [
				{
					...source,
					type: 'string',
					quote: '"',
					value: media(source.value, base),
				},
			]
			return false
		})
		return parsed.toString()
	}
	function stylesheet(css: string, base: string) {
		const parsed = postcss.parse(css)
		parsed.walkAtRules('import', () => {
			throw new Error('Combine CSS imports before importing the presentation.')
		})
		parsed.walkDecls((declaration) => {
			declaration.value = cssValue(declaration.value, base)
		})
		return parsed.toString().replace(/<\/style/gi, '\\3c /style')
	}
	function textAsset(path: string) {
		const asset = read(path, bundleRoot)
		if (asset.encoding !== 'utf8')
			throw new Error('Expected a text asset for ' + path + '.')
		return asset.content
	}
	const document = parse(html)
	const nodes: Array<DefaultTreeAdapterTypes.Node> = [document]
	while (nodes.length) {
		const node = nodes.pop()!
		if ('childNodes' in node) nodes.push(...node.childNodes)
		if (!('tagName' in node)) continue
		if (node.tagName === 'template' && 'content' in node)
			nodes.push((node as DefaultTreeAdapterTypes.Template).content)
		const src = node.attrs.find((attr) => attr.name === 'src')
		const href = node.attrs.find((attr) => attr.name === 'href')
		const style = node.attrs.find((attr) => attr.name === 'style')
		if (style) style.value = cssValue(style.value, bundleRoot)
		if (node.tagName === 'style') {
			for (const child of node.childNodes)
				if ('value' in child) child.value = stylesheet(child.value, bundleRoot)
		} else if (node.tagName === 'script' && src) {
			if (isHyperframesRuntimeUrl(src.value)) {
				defaultTreeAdapter.detachNode(node)
				continue
			}
			const script = textAsset(src.value).replace(/<\/script/gi, '<\\/script')
			node.attrs = node.attrs.filter((attr) => attr !== src)
			defaultTreeAdapter.insertText(node, script)
		} else if (
			node.tagName === 'link' &&
			href &&
			node.attrs.some(
				(attr) =>
					attr.name === 'rel' && attr.value.toLowerCase() === 'stylesheet',
			)
		) {
			const css = stylesheet(
				textAsset(href.value),
				assetUrl(href.value, bundleRoot),
			)
			const replacement = defaultTreeAdapter.createElement(
				'style',
				node.namespaceURI,
				node.attrs.filter((attr) => attr.name === 'media'),
			)
			defaultTreeAdapter.insertText(replacement, css)
			const parent = node.parentNode!
			defaultTreeAdapter.insertBefore(parent, replacement, node)
			defaultTreeAdapter.detachNode(node)
		} else if (
			['img', 'source', 'audio', 'video', 'track'].includes(node.tagName)
		) {
			if (src) src.value = media(src.value, bundleRoot)
			const poster = node.attrs.find((attr) => attr.name === 'poster')
			if (poster) poster.value = media(poster.value, bundleRoot)
		}
	}
	return serialize(document)
}
