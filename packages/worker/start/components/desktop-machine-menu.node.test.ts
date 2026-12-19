import { expect, test } from 'vitest'
import type { DesktopMachineMenuCommand } from '../desktop-shell.ts'
import { createDesktopMachineMenu } from './desktop-machine-menu.ts'

function delayedMenu() {
	let release!: (command: DesktopMachineMenuCommand | null) => void
	const pending = new Promise<DesktopMachineMenuCommand | null>((resolve) => {
		release = resolve
	})
	let reads = 0
	const menu = createDesktopMachineMenu({
		takeMenuCommand: async (): Promise<DesktopMachineMenuCommand | null> =>
			++reads === 1 ? pending : 'logs',
	})!
	return { menu, release, reads: () => reads }
}

test('a remounted machine panel dispatches a late native command exactly once', async () => {
	const { menu, release, reads } = delayedMenu()
	const original = menu.claim('jane', 'ec_mac')
	await Promise.resolve()
	expect(reads()).toBe(1)
	const remounted = menu.claim('jane', 'ec_mac')
	release('resume')
	const claim = await remounted
	expect(claim?.command).toBe('resume')
	expect(reads()).toBe(1)
	expect(menu.consume(claim!, 'jane', 'ec_mac')).toBe(true)
	expect(menu.consume((await original)!, 'jane', 'ec_mac')).toBe(false)
	expect((await menu.claim('jane', 'ec_mac'))?.command).toBe('logs')
})

test('a late native command cannot follow a different registration', async () => {
	const { menu, release } = delayedMenu()
	const original = menu.claim('jane', 'ec_old')
	await Promise.resolve()
	const replacement = menu.claim('jane', 'ec_new')
	release('pause')
	const claim = await replacement
	expect(claim?.command).toBe('logs')
	expect(menu.consume((await original)!, 'jane', 'ec_old')).toBe(false)
	expect(menu.consume(claim!, 'jane', 'ec_new')).toBe(true)
})

test('a changed destination between claim and dispatch drops the old command', async () => {
	const { menu, release } = delayedMenu()
	release('pause')
	const claim = await menu.claim('jane', 'ec_mac')
	expect(menu.consume(claim!, 'jane', 'ec_new')).toBe(false)
	expect(menu.consume(claim!, 'jane', 'ec_mac')).toBe(false)
})

test('a notification arriving during an empty read still pulls the next command', async () => {
	const { menu, release } = delayedMenu()
	const cold = menu.claim('jane', 'ec_mac')
	await Promise.resolve()
	const notification = menu.claim('jane', 'ec_mac')
	release(null)
	expect(await cold).toBeNull()
	expect((await notification)?.command).toBe('logs')
})
