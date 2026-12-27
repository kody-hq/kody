import { expect, test, vi } from 'vitest'
import {
	previewSeedExtraEmails,
	previewSeedFirstPartyPackagesFromLabels,
	previewSeedFlagKeysFromLabels,
	previewSeedPlanFromLabels,
} from './preview-seed-flags.ts'

test('preview seed flags skip a label whose key is not allowlisted yet', () => {
	const warn = vi.fn()
	expect(
		previewSeedFlagKeysFromLabels(
			[
				'preview-flag:mcp-events-extension',
				'preview-flag:not-a-real-flag',
				'preview-flag:mcp-events-extension',
				'documentation',
			],
			warn,
		),
	).toEqual(['mcp-events-extension'])
	expect(warn).toHaveBeenCalledOnce()
	expect(warn.mock.calls[0]?.[0]).toContain('preview-flag:not-a-real-flag')
	expect(warn.mock.calls[0]?.[0]).toContain(
		'tools/preview-seed-flag-allowlist.ts',
	)
})

test('preview seed opts into MCP Tasks only with its label', () => {
	expect(previewSeedFlagKeysFromLabels([])).not.toContain('mcp-tasks')
	expect(previewSeedFlagKeysFromLabels(['preview-flag:mcp-tasks'])).toEqual([
		'mcp-tasks',
	])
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

test('preview seed defaults to pro when installing first-party packages unless overridden', () => {
	expect(previewSeedPlanFromLabels([])).toBe('free')
	expect(previewSeedPlanFromLabels(['preview-seed:first-party-packages'])).toBe(
		'pro',
	)
	expect(
		previewSeedPlanFromLabels([
			'preview-seed:first-party-packages',
			'preview-plan:standard',
		]),
	).toBe('standard')
	expect(
		previewSeedPlanFromLabels([
			'preview-seed:first-party-packages',
			'preview-plan:free',
		]),
	).toBe('free')
})

test('every preview seeds one account per e2e runner', () => {
	expect(previewSeedExtraEmails()).toEqual([
		'ec-e2e-ubuntu-latest@example.com',
		'ec-e2e-macos-latest@example.com',
		'ec-e2e-windows-latest@example.com',
		'ec-e2e-windows-11-arm@example.com',
	])
})
