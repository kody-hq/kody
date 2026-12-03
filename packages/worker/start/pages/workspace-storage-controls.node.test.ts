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
		label: 'Storage usage is unavailable. New revisions use your bucket.',
	})
	expect(
		describeStorageUsage({
			usage: { includedBytes: 0, usedBytes: 0, external: false },
			writesEnabled: false,
		}).label,
	).toBe('0 MiB of 0 MiB included storage used. File storage is unavailable.')
})
