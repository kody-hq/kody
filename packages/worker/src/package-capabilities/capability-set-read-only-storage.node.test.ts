import { expect, test } from 'vitest'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	packageAppProfileNeeds,
	readOnlyPackageStorageIdsOf,
} from '#worker/package-runtime/package-app-profile.ts'
import {
	capabilityEntriesWithin,
	dedupeCapabilityEntries,
	fingerprintCapabilityEntries,
	type CapabilitySetEntry,
} from './capability-set.ts'
import { filterProfileGrantsForAppGraph } from './compute-package-capability-set.ts'

const full: CapabilitySetEntry = {
	kind: 'storage',
	storageId: 'pkg-readonly-app',
	hosts: [],
	via: ['readonly-app'],
}
const readOnly: CapabilitySetEntry = { ...full, storageAccess: 'read' }

test('full storage fingerprints stay what they were; read-only storage has its own', async () => {
	const legacy = { kind: 'storage', storageId: full.storageId, hosts: [] }
	expect(await fingerprintCapabilityEntries([full])).toBe(
		await sha256Hex(JSON.stringify([legacy])),
	)
	expect(await fingerprintCapabilityEntries([readOnly])).not.toBe(
		await fingerprintCapabilityEntries([full]),
	)
})

test('read-only storage is within an approved full grant, not the other way around', () => {
	expect(capabilityEntriesWithin([readOnly], [full])).toBe(true)
	expect(capabilityEntriesWithin([readOnly], [readOnly])).toBe(true)
	expect(capabilityEntriesWithin([full], [readOnly])).toBe(false)
	expect(
		capabilityEntriesWithin([readOnly], [{ ...full, storageId: 'other' }]),
	).toBe(false)
})

test('a full entry for the same bucket replaces a read-only one', () => {
	expect(dedupeCapabilityEntries([readOnly, full])).toEqual([
		expect.not.objectContaining({ storageAccess: 'read' }),
	])
	expect(dedupeCapabilityEntries([readOnly])).toEqual([
		expect.objectContaining({ storageAccess: 'read' }),
	])
})

test('the app profile needs only package:read for read-only storage', () => {
	const needs = (entry: CapabilitySetEntry) =>
		packageAppProfileNeeds({
			orgId: 'org-acme',
			packageId: 'pkg-readonly-app',
			capabilities: [],
			surfacePermissionOf: () => null,
			capabilityEntries: [entry],
			importedPackages: [],
		}).map((need) => need.permissions)
	expect(needs(readOnly)).toEqual([['package:read']])
	expect(needs(full)).toEqual([['package:read', 'package:write']])
})

test('stored app grants drop package:write on read-only storage only', () => {
	const grants = [
		{
			resourceType: 'package' as const,
			resourceId: 'pkg-readonly-app',
			permissions: ['package:read' as const, 'package:write' as const],
		},
	]
	const filter = (entry: CapabilitySetEntry) =>
		filterProfileGrantsForAppGraph({
			hasApp: true,
			grants,
			dependencies: [],
			entries: [entry],
		})
	expect(filter(readOnly)).toEqual([
		{ ...grants[0], permissions: ['package:read'] },
	])
	expect(filter(full)).toEqual(grants)
	// Non-app packages (jobs, webhooks, exports) keep their grants as stored.
	expect(
		filterProfileGrantsForAppGraph({
			hasApp: false,
			grants,
			dependencies: [],
			entries: [readOnly],
		}),
	).toEqual(grants)
})

test('read-only storage ids come from a package grant with read and no write', () => {
	expect(
		readOnlyPackageStorageIdsOf([
			{
				resourceType: 'package',
				resourceId: 'pkg-reader',
				permissions: ['package:read'],
			},
			{
				resourceType: 'package',
				resourceId: 'pkg-writer',
				permissions: ['package:read', 'package:write'],
			},
			{
				resourceType: 'package',
				resourceId: 'pkg-dep',
				permissions: ['package:execute'],
			},
		]),
	).toEqual(['pkg-reader'])
})
