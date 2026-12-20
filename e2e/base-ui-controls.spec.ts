import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import { fixtureCss } from './design-token-css.ts'

test.beforeEach(async ({ page }) => {
	const bundle = await build({
		stdin: {
			loader: 'tsx',
			resolveDir: process.cwd(),
			contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CopyTextButton } from './packages/worker/start/components/copy-text-button.tsx'
import { Dialog } from './packages/worker/start/components/dialog.tsx'
import { Menu, MenuTrigger, MenuContent, MenuItem } from './packages/worker/start/components/menu.tsx'
import { css } from '@tokenami/css'

function Fixture() {
	const [open, setOpen] = useState(false)
	return <>
		<CopyTextButton iconOnly title="" value="source" ariaLabel="Copy index.ts"
			tooltip={{ id: 'copy-source-tooltip', text: 'Copy source' }} />
		<button onClick={() => setOpen(true)}>Delete package</button>
		<Dialog className="confirmation" open={open} aria-label="Delete example" role="alertdialog" onClose={() => setOpen(false)}>
			<button onClick={() => setOpen(false)}>Cancel</button>
		</Dialog>
        <Menu>
            <MenuTrigger>Options</MenuTrigger>
            <MenuContent aria-label="Options" className="options" style={{ minWidth: '226px' }}>
                <MenuItem className={({ highlighted }) => highlighted ? 'current' : 'resting'}
                    style={({ highlighted }) => highlighted ? css({ '--color': '#123456' }).style : undefined}>
                    Rename
                </MenuItem>
                <MenuItem tone="danger">Remove</MenuItem>
            </MenuContent>
        </Menu>
	</>
}
createRoot(document.getElementById('root')).render(<Fixture />)
`,
		},
		alias: {
			'#universal': resolve('packages/worker/universal'),
			'#client': resolve('packages/worker/client'),
		},
		bundle: true,
		write: false,
		jsx: 'automatic',
		platform: 'browser',
		define: { 'import.meta.env.BASE_URL': '"/"' },
	})
	await page.route('https://overlays.test/**', (route) =>
		route.fulfill(
			new URL(route.request().url()).pathname === '/app.js'
				? { contentType: 'text/javascript', body: bundle.outputFiles[0]!.text }
				: {
						contentType: 'text/html',
						body: `<!doctype html><style>${fixtureCss()}</style><div id="root"></div><script src="/app.js"></script>`,
					},
		),
	)
	await page.goto('https://overlays.test/')
})

test('preview tooltips keep keyboard focus and alert dialogs require explicit dismissal', async ({
	page,
}) => {
	const copy = page.getByRole('button', { name: 'Copy index.ts' })
	await page.keyboard.press('Tab')
	await expect(copy).toBeFocused()
	const tooltip = page.getByText('Copy source', { exact: true })
	await expect(tooltip).toBeVisible()
	await expect(copy).toHaveAccessibleDescription('Copy source')
	await copy.press('Escape')
	await expect(tooltip).toBeHidden()
	await expect(copy).toBeFocused()
	await page.mouse.move(400, 400)
	await copy.hover()
	await expect(tooltip).toBeVisible()

	const trigger = page.getByRole('button', { name: 'Delete package' })
	await trigger.click()
	const dialog = page.getByRole('alertdialog', { name: 'Delete example' })
	await expect(dialog).toBeVisible()
	await expect(dialog).toContainClass('confirmation')
	await expect(dialog).toHaveCSS('width', '448px')
	await expect(dialog).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
	await page.mouse.click(5, 5)
	await expect(dialog).toBeVisible()
	await dialog.getByRole('button', { name: 'Cancel' }).press('Escape')
	await expect(dialog).toBeHidden()
	await expect(trigger).toBeFocused()
})

test('menu parts preserve static props and state-dependent styles', async ({
	page,
}) => {
	await page.getByRole('button', { name: 'Options' }).press('ArrowDown')
	const menu = page.getByRole('menu', { name: 'Options' })
	await expect(menu).toContainClass('options')
	await expect(menu).toHaveCSS('min-width', '226px')
	const item = menu.getByRole('menuitem', { name: 'Rename' })
	await expect(item).toContainClass('current')
	await expect(item).toHaveCSS('color', 'rgb(18, 52, 86)')
	await expect(item).toHaveCSS('min-height', '32px')
	await item.press('ArrowDown')
	await expect(item).toContainClass('resting')
	await expect(item).not.toHaveCSS('color', 'rgb(18, 52, 86)')
	await expect(menu.getByRole('menuitem', { name: 'Remove' })).toBeFocused()
})
