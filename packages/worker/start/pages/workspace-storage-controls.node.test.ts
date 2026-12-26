import { createElement } from 'react'
import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import {
	describeStorageUsage,
	WorkspaceStorageControls,
} from './workspace-storage-controls.tsx'

const mebibyte = 1024 * 1024

test('owners get the settings cog and exact usage before storage is full', async () => {
	const html = await renderStartPage(
		createElement(WorkspaceStorageControls, {
			usage: {
				includedBytes: 64 * mebibyte,
				usedBytes: 12 * mebibyte,
				external: false,
			},
			writesEnabled: true,
			onOpenSettings: () => {},
		}),
	)
	expect(html).toContain('aria-label="Storage settings"')
	expect(html).toContain('role="meter"')
	expect(html).toContain('tabindex="0"')
	expect(html).toContain('aria-valuenow="0.1875"')
	expect(html).toContain(
		'aria-valuetext="12 MiB of 64 MiB included storage used."',
	)
	expect(html).toContain('role="tooltip"')
})

test('members without storage access see usage but no cog', async () => {
	const html = await renderStartPage(
		createElement(WorkspaceStorageControls, {
			usage: { includedBytes: 64 * mebibyte, usedBytes: 0, external: false },
			writesEnabled: true,
		}),
	)
	expect(html).toContain('role="meter"')
	expect(html).not.toContain('Storage settings')
})

test('usage label explains full, external, and unavailable storage', () => {
	expect(
		describeStorageUsage({
			usage: {
				includedBytes: 64 * mebibyte,
				usedBytes: 70 * mebibyte,
				external: false,
			},
			writesEnabled: true,
		}),
	).toEqual({
		fraction: 1,
		blocked: true,
		status: 'Full',
		label: '70 MiB of 64 MiB included storage used. Included storage is full.',
	})
	expect(
		describeStorageUsage({
			usage: { includedBytes: 0, usedBytes: null, external: true },
			writesEnabled: true,
		}),
	).toEqual({
		fraction: 0,
		blocked: false,
		status: null,
		label: 'Storage usage is unavailable. New revisions use your bucket.',
	})
	expect(
		describeStorageUsage({
			usage: { includedBytes: 0, usedBytes: 0, external: false },
			writesEnabled: false,
		}).label,
	).toBe('0 MiB of 0 MiB included storage used. File storage is unavailable.')
})

test('full and almost full storage say so in words beside the bar', async () => {
	const render = (usedBytes: number, external = false) =>
		renderStartPage(
			createElement(WorkspaceStorageControls, {
				usage: { includedBytes: 64 * mebibyte, usedBytes, external },
				writesEnabled: true,
			}),
		)
	const full = await render(64 * mebibyte)
	expect(full).toMatch(/data-storage-status=""[^>]*>Full</)
	expect(full).toContain('Included storage is full.')
	const almost = await render(60 * mebibyte)
	expect(almost).toMatch(/data-storage-status=""[^>]*>Almost full</)
	expect(almost).toContain(
		'aria-valuetext="60 MiB of 64 MiB included storage used. Included storage is almost full."',
	)
	expect(await render(32 * mebibyte)).not.toContain('data-storage-status')
	// With a connected bucket the included allowance no longer limits writes.
	expect(await render(70 * mebibyte, true)).not.toContain('data-storage-status')
})
