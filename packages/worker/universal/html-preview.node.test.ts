import { test, expect } from 'vitest'
import {
	htmlPreviewBootstrap,
	htmlPreviewCsp,
	htmlPreviewPath,
	parseExternalPreviewUrl,
	resolveFolderPreviewFile,
	resolveRelativePreviewPath,
} from './html-preview.ts'
import { workspaceDirectoryMediaType } from './workspace-media-types.ts'
test('preview bootstrap accepts only the trusted parent and keeps opaque origins', () => {
	const wrapper = htmlPreviewBootstrap('https://kody.test')
	expect(wrapper).toContain('event.source !== parent')
	expect(wrapper).toContain('event.origin !== "https://kody.test"')
	expect(wrapper).toContain('sandbox="allow-scripts"')
	expect(htmlPreviewCsp).toContain("connect-src 'none'")
	expect(htmlPreviewCsp).toContain("frame-src 'none'")
	expect(htmlPreviewCsp).not.toContain('allow-same-origin')
	expect(htmlPreviewPath('a/b')).toBe('/html-preview/a%2Fb')
})

test.each([
	['shot.jpg', ['shot.jpg']],
	['./shot.jpg', ['shot.jpg']],
	['sub/shot.jpg', ['sub', 'shot.jpg']],
	['shot.jpg?v=1#hash', ['shot.jpg']],
	['sub/%2E/space%20name.jpg', ['sub', 'space name.jpg']],
])('resolves relative asset path %s', (path, segments) => {
	expect(resolveRelativePreviewPath(path)).toEqual(segments)
})

test.each([
	'',
	' ',
	'.',
	'?v=1',
	'../secret.jpg',
	'%2e%2e/secret.jpg',
	'%2e%2e%2fsecret.jpg',
	'sub/../../secret.jpg',
	'/abs.jpg',
	'https://example.test/x.jpg',
	'//example.test/x.jpg',
	'..\\secret.jpg',
	'sub%5Csecret.jpg',
	'shot.jpg\u0000',
	'shot.jpg%00',
	'shot.jpg%7f',
	'shot.jpg%',
	'sub//shot.jpg',
	'sub/',
])('rejects invalid or escaping asset path %j', (path) => {
	expect(resolveRelativePreviewPath(path)).toBeNull()
})

test('walks only live descendants of the given parent folder', () => {
	const jpg = (id: string, name: string, parentId?: string | null) => ({
		id,
		name,
		parentId,
		mediaType: 'image/jpeg',
	})
	const directory = (id: string, name: string, parentId: string) => ({
		id,
		name,
		parentId,
		mediaType: workspaceDirectoryMediaType,
	})
	const local = jpg('local', 'shot.jpg', 'folder')
	const nested = jpg('nested', 'shot.jpg', 'sub')
	const root = jpg('root', 'shot.jpg', null)
	const files = [
		jpg('other', 'shot.jpg', 'sibling'),
		jpg('outside', 'secret.jpg', 'sibling'),
		local,
		nested,
		root,
		directory('sub', 'sub', 'folder'),
		{ ...jpg('trash', 'trash.jpg', 'folder'), trashedAt: '2026-01-01' },
		{ ...directory('gone', 'gone', 'folder'), trashedAt: '2026-01-01' },
		jpg('gone-child', 'shot.jpg', 'gone'),
	]
	expect(resolveFolderPreviewFile(files, 'folder', 'shot.jpg')).toBe(local)
	expect(resolveFolderPreviewFile(files, 'folder', 'sub/shot.jpg')).toBe(nested)
	expect(resolveFolderPreviewFile(files, undefined, 'shot.jpg')).toBe(root)
	for (const path of [
		'secret.jpg',
		'../sibling/secret.jpg',
		'trash.jpg',
		'gone/shot.jpg',
		'sub',
		'shot.jpg/sub',
		'absent/shot.jpg',
	]) {
		expect(resolveFolderPreviewFile(files, 'folder', path)).toBeNull()
	}
	expect(resolveFolderPreviewFile([], 'folder', 'shot.jpg')).toBeNull()
})

test.each([
	['https://example.com', 'https://example.com/'],
	['https://example.com/path?a=1#sec', 'https://example.com/path?a=1#sec'],
	['  http://example.org/docs  ', 'http://example.org/docs'],
])('accepts external preview URL %j', (raw, expected) => {
	expect(parseExternalPreviewUrl(raw)).toBe(expected)
})

test.each([
	'',
	'   ',
	'#details',
	'relative/page.html',
	'/absolute/path',
	'//example.com/protocol-relative',
	'javascript:alert(1)',
	'JAVASCRIPT:alert(1)',
	'data:text/html,<script>alert(1)</script>',
	'blob:https://example.com/123',
	'file:///etc/passwd',
	'mailto:user@example.com',
	`https://example.com/${'a'.repeat(8200)}`,
	`https://example.com/${'é'.repeat(2000)}`,
])('rejects non-http(s) or invalid external preview URL %j', (raw) => {
	expect(parseExternalPreviewUrl(raw)).toBeNull()
})
