import { expect, test } from 'vitest'
import {
	desktopClientVersion,
	desktopNeedsUpdateForSignIn,
} from './desktop-client-version.ts'

const agent = (app: string) =>
	`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ${app} Chrome/142.0.7444.52 Electron/45.2.0 Safari/537.36`

test('desktop builds that cannot import the HTTPS session cookie must update', () => {
	expect(desktopClientVersion(agent('@kodycodes/desktop/0.1.214'))).toEqual([
		0, 1, 214,
	])
	expect(desktopNeedsUpdateForSignIn(agent('@kodycodes/desktop/0.1.214'))).toBe(
		true,
	)
	expect(desktopNeedsUpdateForSignIn(agent('@kodycodes/desktop/0.1.268'))).toBe(
		true,
	)
	expect(desktopNeedsUpdateForSignIn(agent('Kody/0.0.99'))).toBe(true)
})

test('current desktop builds and unrecognized agents keep browser sign-in', () => {
	expect(desktopNeedsUpdateForSignIn(agent('@kodycodes/desktop/0.1.270'))).toBe(
		false,
	)
	expect(desktopNeedsUpdateForSignIn(agent('Kody/0.1.271'))).toBe(false)
	expect(desktopNeedsUpdateForSignIn(agent('Kody/0.2.0'))).toBe(false)
	expect(desktopNeedsUpdateForSignIn(agent('Kody/1.0.0'))).toBe(false)
	expect(desktopNeedsUpdateForSignIn(agent('NotKody/0.1.1'))).toBe(false)
	expect(
		desktopNeedsUpdateForSignIn('Mozilla/5.0 Chrome/142.0 Safari/537.36'),
	).toBe(false)
})
