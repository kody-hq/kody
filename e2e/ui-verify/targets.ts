import type { Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { executeE2eD1Command, seedUserInE2eDatabase } from '../d1-utils.ts'
import { seedStableUserIdFromEmail } from '../../tools/seed-sql.ts'
import { expect } from '../playwright-utils.ts'
import { primaryTestUser } from '../auth-test-user.ts'

export type Theme = 'light' | 'dark'
export const themes: Array<Theme> = ['light', 'dark']

export const viewports = {
	desktop: { width: 1280, height: 800 },
	mobile: { width: 390, height: 844 },
} as const
export type ViewportName = keyof typeof viewports

/**
 * How a target is compared with its committed baseline:
 * - `sections`: one baseline per `[data-ui-gallery-section]` (the gallery)
 * - `page`: one full-page baseline
 * - `none`: content varies per run (ids, dates); screenshot and scan only
 */
export type VisualCheck =
	| { kind: 'sections' }
	| { kind: 'page'; mask?: Array<string> }
	| { kind: 'none'; reason: string }

export type UiVerifyTarget = {
	id: string
	path: string
	session: 'anonymous' | 'user' | 'new-user' | 'admin'
	visual: VisualCheck
	ready: (page: Page) => Promise<void>
	prepare?: () => Promise<void>
	/** Selector axe skips, with the owner of the known violation. */
	axeExclude?: string
}

/**
 * Hydration enables the auth submit button and fades it from the disabled
 * 0.7 opacity. Axe blends that opacity into the measured colours, so a scan
 * mid-fade reports a false contrast failure (#4507).
 */
async function expectSubmitSettled(page: Page) {
	const submit = page.getByRole('button', {
		name: /^(Sign in|Create account)$/,
	})
	await expect(submit).toBeEnabled()
	await expect(submit).toHaveCSS('opacity', '1')
}

const uiVerifyInviteToken = '7'.repeat(64)

export const newWorkspaceUser = {
	email: 'new-workspace@example.com',
	username: 'river',
	password: 'ui-verify-new-workspace-password',
}

export const uiVerifyTargets: Array<UiVerifyTarget> = [
	{
		id: 'workspace-home',
		path: '/@' + newWorkspaceUser.username + '/-/home',
		session: 'new-user',
		visual: { kind: 'page' },
		ready: async (page) => {
			await expect(
				page.getByRole('link', { name: 'Connect an agent', exact: true }),
			).toBeVisible()
			await expect(
				page.getByRole('button', { name: 'Copy prompt' }),
			).toBeEnabled()
		},
	},
	{
		id: 'workspace-library',
		path: '/@' + newWorkspaceUser.username + '/-/library',
		session: 'new-user',
		visual: { kind: 'page' },
		ready: async (page) => {
			await expect(
				page.getByRole('navigation', { name: 'Library pages' }),
			).toBeVisible()
			await expect(
				page.getByRole('link', { name: 'Choose a first project' }),
			).toBeVisible()
		},
	},
	{
		id: 'package-previews',
		path: '/@kody/ui-verify-previews',
		session: 'user',
		visual: {
			kind: 'none',
			reason: 'hosted URLs and preview expiry vary by environment',
		},
		prepare: async () => {
			const ownerId = seedStableUserIdFromEmail(primaryTestUser.email)
			const now = new Date().toISOString()
			const expires = new Date(Date.now() + 86_400_000).toISOString()
			const preview = 'f'.repeat(32)
			executeE2eD1Command(`
				INSERT OR IGNORE INTO saved_packages
				(id, user_id, name, kody_id, description, source_id, has_app, is_private, created_at, updated_at)
				VALUES ('ui-verify-previews-package', '${ownerId}', '@kody/ui-verify-previews',
					'ui-verify-previews', 'Preview verification app', 'ui-verify-previews-source', 1, 1, '${now}', '${now}');
				INSERT INTO package_previews
				(id, org_id, creator_user_id, source_package_id, source_id, source_commit, target, artifact_digest,
				 created_at, expires_at, promotion_commit, promotion_base_commit)
				VALUES ('${preview}', '${ownerId}', '${ownerId}', 'ui-verify-previews-package', 'ui-verify-previews-source',
					'${'a'.repeat(40)}', 'mock', '${'b'.repeat(64)}', '${now}', '${expires}', '${'a'.repeat(40)}', '${'c'.repeat(40)}')
				ON CONFLICT(id) DO UPDATE SET expires_at = excluded.expires_at;
				INSERT INTO package_preview_shares
				(id, preview_id, artifact_digest, origin, token_digest, created_at, expires_at)
				VALUES ('${'e'.repeat(32)}', '${preview}', '${'b'.repeat(64)}',
					'https://preview-share.example.test', '${'d'.repeat(64)}', '${now}', '${expires}')
				ON CONFLICT(id) DO UPDATE SET expires_at = excluded.expires_at;
			`)
		},
		ready: async (page) => {
			await page.getByRole('tab', { name: 'Previews' }).click()
			await expect(
				page.getByRole('heading', { name: 'Mock preview' }),
			).toBeVisible()
			await expect(
				page.getByText('Finishing publish', { exact: true }),
			).toBeVisible()
			await expect(
				page.getByRole('button', { name: 'Retry publish' }),
			).toBeEnabled()
			await expect(
				page.getByRole('button', { name: 'Delete preview' }),
			).toBeDisabled()
			const revoke = page.getByRole('button', { name: 'Revoke link' })
			const confirm = page.getByRole('button', { name: 'Confirm revoke' })
			await revoke.click()
			await expect(confirm).toBeVisible()
			await page.getByRole('button', { name: 'Cancel', exact: true }).click()
			await expect(confirm).toBeHidden()
			await revoke.click()
			await expect(confirm).toBeVisible()
		},
	},
	{
		id: 'guest-claim-merge',
		path: '/claim/uiverifyguestclaimabcdef',
		session: 'user',
		visual: { kind: 'none', reason: 'guest expiry dates vary per run' },
		prepare: async () => {
			const email = 'ui-verify-guest@guest.kody.invalid'
			await seedUserInE2eDatabase({
				email,
				username: 'ui-verify-guest',
				password: 'ui-verify-guest-password',
			})
			const personId = seedStableUserIdFromEmail(email)
			const hash = createHash('sha256')
				.update('guest-claim-url:uiverifyguestclaimabcdef')
				.digest('hex')
			const now = new Date()
			const expires = new Date(now.getTime() + 86400000).toISOString()
			const deleteAt = new Date(now.getTime() + 8 * 86400000).toISOString()
			executeE2eD1Command(`UPDATE users SET guest_expires_at = '${expires}' WHERE stable_user_id = '${personId}';
				INSERT INTO guest_accounts (person_id, personal_org_id, claim_code, client_name, guest_slug, expires_at, delete_at, created_at)
				VALUES ('${personId}', '${personId}', '${hash}', 'UI verify agent', 'ui-verify-guest', '${expires}', '${deleteAt}', '${now.toISOString()}')
				ON CONFLICT(person_id) DO UPDATE SET claim_code = excluded.claim_code, expires_at = excluded.expires_at, delete_at = excluded.delete_at, claimed_at = NULL;`)
		},
		ready: async (page) => {
			await expect(
				page.getByRole('heading', { name: 'Move it into kody', exact: true }),
			).toBeVisible()
			await expect(
				page.getByText(
					'The agent connection that created this guest keeps working',
					{ exact: false },
				),
			).toBeVisible()
		},
	},
	{
		// Signed in as the primary user, so this shows the wrong-account state.
		id: 'direct-invite',
		path: `/invites/${uiVerifyInviteToken}`,
		session: 'user',
		visual: { kind: 'none', reason: 'invite expiry dates vary per run' },
		prepare: async () => {
			const ownerId = seedStableUserIdFromEmail(primaryTestUser.email)
			const tokenHash = createHash('sha256')
				.update(uiVerifyInviteToken)
				.digest('hex')
			const now = new Date().toISOString()
			const expires = new Date(Date.now() + 86_400_000).toISOString()
			executeE2eD1Command(`
				INSERT OR IGNORE INTO orgs (id, slug, display_name, created_by_user_id, created_at, updated_at)
				VALUES ('org-ui-verify-invite', 'ui-verify-invite', 'Invite Org', '${ownerId}', '${now}', '${now}');
				INSERT INTO invites (
					id, org_id, kind, role, invitee_username, token_hash, status,
					invited_by_user_id, expires_at, created_at
				) VALUES (
					'ui-verify-direct-invite', 'org-ui-verify-invite', 'membership', 'owner',
					'invitedperson', '${tokenHash}', 'pending', '${ownerId}', '${expires}', '${now}'
				)
				ON CONFLICT(id) DO UPDATE SET status = 'pending', expires_at = excluded.expires_at;
			`)
		},
		ready: async (page) => {
			await expect(
				page.getByRole('heading', { name: "You're invited to Invite Org" }),
			).toBeVisible()
			await expect(page.getByTestId('org-direct-invite-wrong')).toBeVisible()
		},
	},
	{
		id: 'gallery',
		path: '/dev/ui',
		session: 'anonymous',
		visual: { kind: 'sections' },
		ready: async (page) => {
			await expect(
				page.getByRole('heading', { name: 'UI gallery', level: 1 }),
			).toBeVisible()
		},
	},
	{
		id: 'home',
		path: '/',
		session: 'anonymous',
		// The loader shuffles the agent marquee and walkthrough hosts per request.
		visual: { kind: 'page', mask: ['.landing-agents-row', '.landing-proof'] },
		ready: async (page) => {
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
		},
	},
	{
		id: 'login',
		path: '/login',
		session: 'anonymous',
		visual: { kind: 'page' },
		// signup-gateway owns this invalid aria-pressed link.
		axeExclude: 'a[aria-pressed]',
		ready: async (page) => {
			await expect(page.getByLabel('Email')).toBeVisible()
			await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
			await expectSubmitSettled(page)
		},
	},
	{
		id: 'signup',
		path: '/signup',
		session: 'anonymous',
		visual: { kind: 'page' },
		axeExclude: 'a[aria-pressed]',
		ready: async (page) => {
			await expect(
				page.getByRole('heading', { name: 'Create your account' }),
			).toBeVisible()
			await expect(
				page.getByRole('textbox', { name: 'Username' }),
			).toBeVisible()
			await expect(page.getByLabel('Email', { exact: true })).toBeVisible()
			await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
			await expectSubmitSettled(page)
		},
	},
	{
		id: 'with-tanstack',
		path: '/with/tanstack',
		session: 'anonymous',
		// The Query demo fetches live (Loading, then Cached) and the scenes
		// animate on a loop, so a pixel baseline would not be stable.
		visual: {
			kind: 'none',
			reason: 'live Query demo and looping scenes vary per run',
		},
		ready: async (page) => {
			await expect(
				page.getByRole('heading', {
					level: 1,
					name: /Build on the TanStack suite/,
				}),
			).toBeVisible()
			await expect(page.getByRole('tab', { name: /^Router/ })).toBeVisible()
		},
	},
	{
		id: 'not-found',
		path: '/this-page-does-not-exist',
		session: 'anonymous',
		visual: { kind: 'page' },
		ready: async (page) => {
			await expect(
				page.getByRole('heading', {
					name: "This doesn't quite connect.",
					level: 1,
				}),
			).toBeVisible()
			await expect(page.getByRole('link', { name: 'Go home' })).toBeVisible()
		},
	},
	{
		id: 'account',
		path: '/account',
		session: 'user',
		visual: { kind: 'page' },
		ready: async (page) => {
			await expect(
				page.getByRole('heading', {
					level: 1,
					name: 'Account settings',
					exact: true,
				}),
			).toBeVisible()
			await page
				.locator('[data-page-section="Get started with Kody"]')
				.scrollIntoViewIfNeeded()
			await expect(
				page.getByRole('link', { name: 'Continue onboarding' }),
			).toBeVisible()
			await page.evaluate(() => window.scrollTo(0, 0))
		},
	},
	{
		id: 'account-notifications',
		path: '/account/notifications',
		session: 'user',
		visual: { kind: 'page' },
		ready: async (page) => {
			await expect(
				page.getByRole('heading', {
					level: 1,
					name: 'Notifications',
					exact: true,
				}),
			).toBeVisible()
		},
	},
	{
		id: 'onboarding',
		path: '/onboarding',
		session: 'user',
		// The featured agent grid is shuffled per session.
		visual: { kind: 'page', mask: ['[data-testid="onboarding-agent-picker"]'] },
		ready: async (page) => {
			await expect(
				page.getByRole('heading', { name: /Get started with\s*Kody/i }),
			).toBeVisible()
		},
	},
	{
		id: 'admin-users',
		path: '/admin/users',
		session: 'admin',
		visual: { kind: 'none', reason: 'lists every seeded user' },
		ready: async (page) => {
			await expect(
				page.getByRole('heading', { name: 'Admin users', exact: true }),
			).toBeVisible()
		},
	},
]
