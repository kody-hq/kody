import { redirect } from '@tanstack/react-router'
import { afterEach, expect, test, vi } from 'vitest'
import {
	deferReadRedirectDuringSignOut,
	signOutWithNavigation,
} from './sign-out-navigation.ts'

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

test('read redirects propagate normally without a sign-out', async () => {
	const readRedirect = redirect({ href: '/account', reloadDocument: true })
	await expect(deferReadRedirectDuringSignOut(readRedirect)).rejects.toBe(
		readRedirect,
	)
})

test('read redirects wait for sign-out and resume if it fails', async () => {
	vi.stubGlobal('window', new EventTarget())
	let rejectRequest!: (error: Error) => void
	const request = new Promise<never>((_, reject) => {
		rejectRequest = reject
	})
	const navigate = vi.fn()
	const logout = signOutWithNavigation(() => request, navigate)
	const readRedirect = redirect({ href: '/account', reloadDocument: true })
	const settled = vi.fn()
	const read = deferReadRedirectDuringSignOut(readRedirect).catch(settled)
	const error = new Error('Sign-out failed')
	await expect(deferReadRedirectDuringSignOut(error)).rejects.toBe(error)
	expect(settled).not.toHaveBeenCalled()

	rejectRequest(error)
	await expect(logout).rejects.toBe(error)
	await read
	expect(settled).toHaveBeenCalledWith(readRedirect)
	expect(navigate).not.toHaveBeenCalled()
})

test('a cancelled navigation releases held read redirects', async () => {
	vi.useFakeTimers()
	vi.stubGlobal('window', new EventTarget())
	await signOutWithNavigation(async () => '/login', vi.fn())
	const readRedirect = redirect({ href: '/account', reloadDocument: true })
	const settled = vi.fn()
	const read = deferReadRedirectDuringSignOut(readRedirect).catch(settled)
	expect(settled).not.toHaveBeenCalled()
	await vi.runAllTimersAsync()
	await read
	expect(settled).toHaveBeenCalledWith(readRedirect)
})

test('a second failed sign-out cannot release redirects held by a first sign-out', async () => {
	const window = new EventTarget()
	vi.stubGlobal('window', window)
	const navigate = vi.fn()
	const first = signOutWithNavigation(async () => '/login', navigate)
	const error = new Error('Second sign-out failed')
	const second = signOutWithNavigation(async () => {
		throw error
	}, vi.fn())
	const readRedirect = redirect({ href: '/account', reloadDocument: true })
	const settled = vi.fn()
	void deferReadRedirectDuringSignOut(readRedirect).then(settled, settled)
	await expect(second).rejects.toBe(error)
	await expect(first).resolves.toBe('/login')
	expect(navigate).toHaveBeenCalledWith('/login')
	expect(settled).not.toHaveBeenCalled()
	window.dispatchEvent(new Event('pagehide'))
	await expect(deferReadRedirectDuringSignOut(readRedirect)).rejects.toBe(
		readRedirect,
	)
	expect(settled).not.toHaveBeenCalled()
})

test('a successful sign-out navigates before stale reads can redirect', async () => {
	const window = new EventTarget()
	vi.stubGlobal('window', window)
	const navigate = vi.fn()
	const logout = signOutWithNavigation(async () => '/login', navigate)
	const readRedirect = redirect({ href: '/account', reloadDocument: true })
	const settled = vi.fn()
	void deferReadRedirectDuringSignOut(readRedirect).then(settled, settled)
	await expect(logout).resolves.toBe('/login')
	expect(navigate).toHaveBeenCalledWith('/login')
	expect(settled).not.toHaveBeenCalled()

	window.dispatchEvent(new Event('pagehide'))
	await expect(deferReadRedirectDuringSignOut(readRedirect)).rejects.toBe(
		readRedirect,
	)
	expect(settled).not.toHaveBeenCalled()
})
