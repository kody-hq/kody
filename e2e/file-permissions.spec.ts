import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import { spacingTokenCss } from './design-token-css.ts'

let script: string
test.beforeAll(async () => {
	const mock = `
const file={id:'file',name:location.search.includes('asset')?'Launch.md':'Launch',mediaType:location.search.includes('asset')?'text/markdown':'application/vnd.kody.page+json',updatedAt:'2026-11-06T00:00:00Z',metadataVersion:0,accessMode:'inherit'};
const state={file,access:{read:true,manage:!location.search.includes('readonly')},personal:false,direct:{collaborators:[],options:{everyone:{orgId:'org'},teams:[{id:'writers',name:'Writers'}],members:[{userId:'kent',username:'kent',displayName:'Kent'}]}},ancestors:location.search.includes('restrictedParent')?[{id:'private',name:'Private',restricted:true,grants:[]}]:location.search.includes('inherited')?[{id:'plans',name:'Plans',restricted:false,grants:[{grantId:'g1',kind:'member',label:'@sam',displayName:'Sam',preset:'contribute'},{grantId:'g2',kind:'team',label:'Platform',displayName:null,preset:'read'}]}]:[],invites:[],publicLinkEnabled:location.search.includes('public'),linkVersion:0,customTried:false};
export async function readFilePermissions(){return structuredClone(state)}
export async function configureFileAsset(){}
export async function createSignedFileAsset(){return {href:"/signed-asset"}}
export async function changeFileCollaborator({data}){if(data.permissions&&!state.customTried){state.customTried=true;throw new Error('Could not save custom permissions.')}if(data.remove){state.direct.collaborators=state.direct.collaborators.filter(g=>g.grantId!==data.grantId);return}const old=state.direct.collaborators.find(g=>g.subjectId===data.subjectId);const person={grantId:data.subjectId,subjectId:data.subjectId,subjectType:data.subjectType,kind:data.subjectType==='team'?'team':'member',label:data.subjectId==='writers'?'Writers':'Kent',permissions:data.permissions??['file:read'],preset:data.permissions?null:data.preset};if(old)Object.assign(old,person);else state.direct.collaborators.push(person);state.direct.options.teams=state.direct.options.teams.filter(t=>t.id!==data.subjectId)}
export async function manageWorkspaceFile({data}){state.file.accessMode=data.input.access_mode;state.file.metadataVersion++;return {ok:true}}
export async function shareFile({data}){state.invites.push({id:'invite',invitee_email:data.email,preset:data.preset});return {ok:true,href:'/files/invites/test'}}
export async function revokeFileInvitation(){state.invites=[];return {ok:true}}
export async function setFilePublicLink({data}){state.publicLinkEnabled=data.enabled;if(data.enabled)state.linkVersion++;return {href:data.enabled?'/shared-files/test/token-'+state.linkVersion:null}}
`
	const result = await build({
		stdin: {
			contents: `import React from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import Panel from './packages/worker/start/pages/file-permissions-panel.tsx';createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><Panel item={{id:'file',name:location.search.includes('asset')?'Launch.md':'Launch',mediaType:location.search.includes('asset')?'text/markdown':'application/vnd.kody.page+json'}} orgSlug="team" onClose={()=>{}} onAccessChange={()=>{}}/></QueryClientProvider>)`,
			resolveDir: process.cwd(),
			loader: 'tsx',
		},
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		alias: {
			'#universal': resolve('packages/worker/universal'),
			'#client': resolve('packages/worker/client'),
		},
		define: { 'process.env.NODE_ENV': '"production"' },
		plugins: [
			{
				name: 'permissions-fixtures',
				setup(builder) {
					builder.onResolve(
						{
							filter:
								/^#start\/server\/|account-management-components\.tsx$|site-link\.tsx$/,
						},
						(args) => ({
							path: args.path.startsWith('#start/server/')
								? 'server'
								: args.path,
							namespace: 'fixture',
						}),
					)
					builder.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
						loader: 'tsx',
						resolveDir: process.cwd(),
						contents:
							args.path === 'server'
								? mock
								: args.path.includes('site-link')
									? 'export function SiteLink({href,children,...props}){return <a href={href} {...props}>{children}</a>}'
									: 'export const accountInputCss={width:"100%",boxSizing:"border-box"}',
					}))
				},
			},
		],
	})
	script = result.outputFiles[0]!.text
})
test.beforeEach(async ({ page }) => {
	await page.route('https://permissions.test/**', (route) =>
		route.fulfill(
			new URL(route.request().url()).pathname === '/app.js'
				? { contentType: 'application/javascript', body: script }
				: {
						contentType: 'text/html',
						body: `<!doctype html><html><head><style>${spacingTokenCss}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
					},
		),
	)
})

test('one panel manages team grants, custom permissions, invitations, restrictions, and public links', async ({
	page,
}) => {
	await page.goto('https://permissions.test/')
	const panel = page.getByRole('dialog')
	await panel.getByRole('tab', { name: 'Details', exact: true }).click()
	await expect(panel.getByText('Page', { exact: true })).toBeVisible()
	await panel.getByRole('tab', { name: 'Sharing', exact: true }).click()
	const addPeople = panel.getByRole('combobox', {
		name: 'Add people',
		exact: true,
	})
	await addPeople.fill('Wri')
	// The suggestion says it is a team, since a person can share the name.
	await panel.getByRole('option', { name: /^Writers\s*Team$/ }).click()
	await panel.getByRole('button', { name: 'Share', exact: true }).click()
	const writers = panel.getByLabel('Access for Writers', { exact: true })
	await expect(writers).toHaveValue('read')
	await writers.selectOption('customize')
	const comment = panel.getByRole('checkbox', { name: 'Comment', exact: true })
	await comment.check()
	await panel.getByRole('tab', { name: 'Details', exact: true }).click()
	await panel.getByRole('tab', { name: 'Sharing', exact: true }).click()
	await expect(comment).toBeChecked()
	const saveCustom = panel.getByRole('button', {
		name: 'Save custom permissions',
	})
	// A short window puts the end of the list below the fold.
	await page.setViewportSize({ width: 1280, height: 420 })
	await saveCustom.click()
	await expect(
		panel.getByText('Could not save custom permissions.'),
	).toBeInViewport()
	await page.setViewportSize({ width: 1280, height: 720 })
	await expect(comment).toBeChecked()
	await saveCustom.click()
	await expect(saveCustom).toHaveCount(0)
	await expect(writers).toHaveValue('custom')
	await expect(writers.locator('option', { hasText: 'Remove' })).toHaveCount(0)
	await panel
		.getByRole('button', { name: 'Remove access for Writers', exact: true })
		.click()
	await expect(writers).toHaveCount(0)
	await addPeople.fill('outside@example.com')
	await page
		.getByRole('option', { name: 'Invite outside@example.com', exact: true })
		.click()
	await panel.getByRole('button', { name: 'Share', exact: true }).click()
	await expect(
		panel.getByText('Pending: outside@example.com', { exact: true }),
	).toBeVisible()
	await expect(
		panel.getByLabel('Invitation link', { exact: true }),
	).toHaveValue('https://permissions.test/files/invites/test')
	await panel
		.getByRole('button', { name: 'Revoke invitation for outside@example.com' })
		.click()
	await expect(panel.getByText('Pending: outside@example.com')).toHaveCount(0)
	const generalAccess = panel.getByRole('combobox', {
		name: 'General access',
		exact: true,
	})
	await expect(generalAccess.locator('option')).toHaveText([
		'Inherit access from Files',
		'Only people and teams added here',
	])
	await generalAccess.selectOption('restricted')
	await expect(generalAccess).toHaveValue('restricted')
	const publicLink = panel.getByRole('switch', {
		name: 'Public link',
		exact: true,
	})
	await expect(publicLink).toHaveAttribute('aria-checked', 'false')
	await expect(panel.getByText('Anyone with the link can view')).toBeVisible()
	await publicLink.click()
	const linkUrl = panel.getByLabel('Public link URL')
	await expect(linkUrl).toHaveValue(
		'https://permissions.test/shared-files/test/token-1',
	)
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	const copyLink = panel.getByRole('button', { name: 'Copy public link' })
	await copyLink.click()
	await expect(copyLink.locator('[data-active]')).toHaveText('Copied')
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
		'https://permissions.test/shared-files/test/token-1',
	)
	await expect(copyLink.locator('[data-active]')).toHaveText('Copy')
	await panel.getByRole('button', { name: 'Replace public link' }).click()
	await panel.getByRole('button', { name: 'Replace link', exact: true }).click()
	await expect(linkUrl).toHaveValue(
		'https://permissions.test/shared-files/test/token-2',
	)
	await publicLink.click()
	await expect(publicLink).toHaveAttribute('aria-checked', 'false')
	await expect(panel.getByLabel('Public link URL')).toHaveCount(0)
})

test('inherited access and asset URLs stay collapsed until opened', async ({
	page,
}) => {
	await page.goto('https://permissions.test/?inherited&asset')
	const panel = page.getByRole('dialog')
	await expect(
		panel
			.getByRole('combobox', { name: 'General access', exact: true })
			.locator('option')
			.first(),
	).toHaveText('Inherit access from Plans')
	const inherited = panel.getByText('Inherited from Plans (2 people and teams)')
	await expect(inherited).toBeVisible()
	// Both use the shared disclosure look: a drawn chevron, no browser marker.
	for (const summary of [
		inherited,
		panel.getByText('Advanced: asset URLs', { exact: true }),
	]) {
		await expect(summary).toHaveCSS('list-style-type', 'none')
		await expect(summary).toHaveCSS('display', 'flex')
	}
	const sam = panel.getByRole('listitem').filter({ hasText: 'Sam' })
	await expect(sam).toBeHidden()
	await inherited.click()
	await expect(sam).toBeVisible()
	await expect(sam).toContainText('Can edit')
	await expect(panel.getByLabel('Public cache lifetime')).toBeHidden()
	await panel.getByText('Advanced: asset URLs', { exact: true }).click()
	await expect(panel.getByLabel('Public cache lifetime')).toBeVisible()
	await panel.getByRole('button', { name: 'Create signed URL' }).click()
	await expect(panel.getByLabel('Signed asset URL')).toHaveValue(
		'https://permissions.test/signed-asset',
	)
})

test('restricted parents block public links and read-only viewers cannot edit permissions', async ({
	page,
}) => {
	await page.goto('https://permissions.test/?restrictedParent')
	await expect(
		page.getByRole('switch', { name: 'Public link', exact: true }),
	).toBeDisabled()
	await expect(
		page.getByText('A grant here cannot bypass', { exact: false }),
	).toBeVisible()
	await page.goto('https://permissions.test/?restrictedParent&public')
	const storedLink = page.getByRole('switch', {
		name: 'Public link',
		exact: true,
	})
	await expect(storedLink).toHaveAttribute('aria-checked', 'true')
	await expect(page.getByText('This link cannot serve requests')).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Replace public link' }),
	).toHaveCount(0)
	await storedLink.click()
	await expect(storedLink).toHaveAttribute('aria-checked', 'false')
	await expect(storedLink).toBeDisabled()
	await page.goto('https://permissions.test/?readonly')
	await expect(page.getByRole('note')).toContainText(
		'only someone who can manage it can change who has access',
	)
	await expect(
		page.getByRole('combobox', { name: 'General access', exact: true }),
	).toBeDisabled()
	await expect(
		page.getByRole('switch', { name: 'Public link', exact: true }),
	).toHaveCount(0)
	await expect(page.getByLabel('Add people', { exact: true })).toHaveCount(0)
})
