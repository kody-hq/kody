import { expect, test, vi } from 'vitest'
import {
	previewSeedFirstPartyPackagesFromLabels,
	previewSeedFlagKeysFromLabels,
} from './preview-seed-flags.ts'

test('preview seed flags skip a label whose key is not allowlisted yet', () => {
	const warn = vi.fn()
	expect(
		previewSeedFlagKeysFromLabels(
			[
				'preview-flag:execution-contexts',
				'preview-flag:not-a-real-flag',
				'preview-flag:execution-contexts',
				'documentation',
			],
			warn,
		),
	).toEqual(['execution-contexts'])
	expect(warn).toHaveBeenCalledOnce()
	expect(warn.mock.calls[0]?.[0]).toContain('preview-flag:not-a-real-flag')
	expect(warn.mock.calls[0]?.[0]).toContain(
		'tools/preview-seed-flag-allowlist.ts',
	)
})

test('preview seed installs first-party packages only with its label', () => {
	expect(
		previewSeedFirstPartyPackagesFromLabels([
			'documentation',
			'preview-seed:first-party-packages',
		]),
	).toBe(true)
	expect(
		previewSeedFirstPartyPackagesFromLabels(['preview-seed:team-org']),
	).toBe(false)
})
