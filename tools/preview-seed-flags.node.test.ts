import { expect, test, vi } from 'vitest'
import {
	previewSeedExtraEmailsFromLabels,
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

test('the execution contexts label seeds one account per e2e runner', () => {
	expect(previewSeedExtraEmailsFromLabels(['documentation'])).toEqual([])
	expect(
		previewSeedExtraEmailsFromLabels(['preview-flag:execution-contexts']),
	).toEqual([
		'ec-e2e-ubuntu-latest@example.com',
		'ec-e2e-macos-latest@example.com',
		'ec-e2e-windows-latest@example.com',
		'ec-e2e-windows-11-arm@example.com',
	])
})
