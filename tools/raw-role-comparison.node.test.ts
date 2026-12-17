import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import {
	rawRoleComparisonAllowlist,
	scanRawRoleComparisons,
} from './raw-role-comparison.ts'

async function roleFixture(files: Record<string, string>) {
	const root = await mkdtemp(path.join(tmpdir(), 'raw-role-comparison-'))
	for (const [file, contents] of Object.entries(files)) {
		const absolute = path.join(root, file)
		await mkdir(path.dirname(absolute), { recursive: true })
		await writeFile(absolute, contents)
	}
	return {
		root,
		async [Symbol.asyncDispose]() {
			await rm(root, { recursive: true, force: true })
		},
	}
}

test('org role comparisons are flagged only outside the role homes', async () => {
	await using fixture = await roleFixture({
		'packages/worker/src/app/membership.ts': `
			export const a = (request: any) => request.membership?.role === 'owner'
		`,
		'packages/worker/src/app/binding.ts': `
			export const b = (binding: any) =>
				binding.role !== 'admin' && (binding.role ?? 'member') !== 'member'
		`,
		'packages/worker/src/app/includes.ts': `
			export const c = (role: string) => ['owner', 'admin'].includes(role)
		`,
		'packages/worker/start/pages/switch.tsx': `
			export function d(role: string) {
				switch (role) {
					case 'billing':
						return 1
					default:
						return 0
				}
			}
		`,
		'packages/worker/src/app/property.ts': `
			export const j = (input: any) => input.targetRole !== 'owner'
		`,
		'packages/worker/src/app/mixed.ts': `
			export const k = (role: string) => ['owner', 'guest'].includes(role)
		`,
		'packages/worker/universal/org-roles.tsx': `
			export const l = (role: string) => role === 'owner'
		`,
		'packages/worker/src/app/fallback.ts': `
			export const m = (cached: any, membership: any) =>
				(cached ?? membership.role) === 'owner' ||
				['owner', 'admin'].includes(membership.role, 0)
		`,
		'packages/worker/src/app/fine.ts': `
			export const e = (node: any, kind: string) =>
				node.role === 'button' || kind === 'owner'
		`,
		'packages/worker/src/app/opted-out.ts': `
			// raw-role-comparison: opt-out (site role)
			export const f = (siteRole: string) => siteRole === 'admin'
		`,
		'packages/worker/src/app/thing.node.test.ts': `
			export const g = (role: string) => role === 'owner'
		`,
		'packages/worker/src/authorization/home.ts': `
			export const h = (role: string) => role === 'owner'
		`,
		'packages/worker/src/orgs/home.ts': `
			export const i = (role: string) => role === 'admin'
		`,
	})
	const violations = await scanRawRoleComparisons(fixture.root)
	expect(violations.map((violation) => violation.file).sort()).toEqual([
		'packages/worker/src/app/binding.ts',
		'packages/worker/src/app/binding.ts',
		'packages/worker/src/app/fallback.ts',
		'packages/worker/src/app/fallback.ts',
		'packages/worker/src/app/includes.ts',
		'packages/worker/src/app/membership.ts',
		'packages/worker/src/app/mixed.ts',
		'packages/worker/src/app/property.ts',
		'packages/worker/start/pages/switch.tsx',
		'packages/worker/universal/org-roles.tsx',
	])
})

test('opt-out markers only apply to the node leading comments or same-line trailing comments', async () => {
	await using fixture = await roleFixture({
		'packages/worker/src/app/trailing-prev-stmt.ts': `
			const unrelated = 1 // raw-role-comparison: opt-out
			export const leaked = (role: string) => role === 'owner'
		`,
		'packages/worker/src/app/string-marker.ts': `
			export const leaked = (role: string) => {
				const marker = 'raw-role-comparison: opt-out'
				return marker && role === 'owner'
			}
		`,
		'packages/worker/src/app/sibling-expr.ts': `
			export const mixed = (siteRole: string, orgRole: string) =>
				// raw-role-comparison: opt-out (site role)
				(siteRole === 'admin') &&
				orgRole === 'owner'
		`,
		'packages/worker/src/app/trailing-same-line.ts': `
			export const ok = (siteRole: string, featureEnabled: boolean) =>
				siteRole === 'admin' && featureEnabled // raw-role-comparison: opt-out
		`,
		'packages/worker/src/app/inline-block.ts': `
			export const ok = (siteRole: string) => /* raw-role-comparison: opt-out */ siteRole === 'admin'
		`,
		'packages/worker/src/app/same-line-prev-stmt-block.ts': `
			const unrelated = 1; /* raw-role-comparison: opt-out */ export const leaked = (role: string) => role === 'owner'
		`,
		'packages/worker/src/app/trailing-after-second-expr.ts': `
			export const leaked = (orgRole: string, siteRole: string) =>
				orgRole ===
					'owner' && siteRole === 'admin' // raw-role-comparison: opt-out
		`,
		'packages/worker/src/app/callback-leading.ts': `
			export const ok = (items: Array<any>) =>
				items.filter(
					// raw-role-comparison: opt-out (site role)
					(item) => item.requiredRole === 'admin',
				)
		`,
	})
	const violations = await scanRawRoleComparisons(fixture.root)
	expect(violations.map((violation) => violation.file).sort()).toEqual([
		'packages/worker/src/app/same-line-prev-stmt-block.ts',
		'packages/worker/src/app/sibling-expr.ts',
		'packages/worker/src/app/string-marker.ts',
		'packages/worker/src/app/trailing-after-second-expr.ts',
		'packages/worker/src/app/trailing-prev-stmt.ts',
	])
})

test('the grandfather allowlist stays empty', () => {
	expect(rawRoleComparisonAllowlist.size).toBe(0)
})
