import { expect, test } from 'vitest'
import {
	getPasswordLockoutDurationMs,
	initialPasswordLockoutState,
	isPasswordAttemptLockedOut,
	passwordLockoutBaseDurationMs,
	passwordLockoutMaxDurationMs,
	recordPasswordAttemptFailure,
	recordPasswordAttemptSuccess,
} from './password-change-lockout.ts'

const minuteMs = 60_000
const dayMs = 24 * 60 * minuteMs

test('lockout duration starts at 1 minute and doubles per consecutive failure', () => {
	expect(passwordLockoutBaseDurationMs).toBe(minuteMs)
	expect(getPasswordLockoutDurationMs(0)).toBe(0)
	expect(getPasswordLockoutDurationMs(1)).toBe(minuteMs)
	expect(getPasswordLockoutDurationMs(2)).toBe(2 * minuteMs)
	expect(getPasswordLockoutDurationMs(3)).toBe(4 * minuteMs)
	expect(getPasswordLockoutDurationMs(11)).toBe(1024 * minuteMs)
})

test('lockout duration is capped at 24 hours', () => {
	expect(passwordLockoutMaxDurationMs).toBe(dayMs)
	expect(getPasswordLockoutDurationMs(12)).toBe(dayMs)
	expect(getPasswordLockoutDurationMs(1_000)).toBe(dayMs)
	expect(getPasswordLockoutDurationMs(Number.MAX_SAFE_INTEGER)).toBe(dayMs)
	expect(getPasswordLockoutDurationMs(Number.POSITIVE_INFINITY)).toBe(0)
})

test('consecutive failures extend the lockout from the failure time', () => {
	const now = 1_700_000_000_000
	const first = recordPasswordAttemptFailure(initialPasswordLockoutState, now)
	expect(first).toEqual({
		consecutiveFailures: 1,
		lockedUntilMs: now + minuteMs,
	})
	const second = recordPasswordAttemptFailure(first, now + minuteMs)
	expect(second).toEqual({
		consecutiveFailures: 2,
		lockedUntilMs: now + 3 * minuteMs,
	})
	const third = recordPasswordAttemptFailure(second, now + 3 * minuteMs)
	expect(third.lockedUntilMs).toBe(now + 7 * minuteMs)
})

test('success resets the failure count and lockout', () => {
	const now = 1_700_000_000_000
	let state = initialPasswordLockoutState
	for (let i = 0; i < 5; i++) state = recordPasswordAttemptFailure(state, now)
	expect(isPasswordAttemptLockedOut(state, now)).toBe(true)
	state = recordPasswordAttemptSuccess()
	expect(state).toEqual({ consecutiveFailures: 0, lockedUntilMs: null })
	expect(isPasswordAttemptLockedOut(state, now)).toBe(false)
	expect(recordPasswordAttemptFailure(state, now).lockedUntilMs).toBe(
		now + minuteMs,
	)
})

test('an active lockout blocks and an expired lockout does not', () => {
	const now = 1_700_000_000_000
	const state = recordPasswordAttemptFailure(initialPasswordLockoutState, now)
	expect(isPasswordAttemptLockedOut(state, now)).toBe(true)
	expect(isPasswordAttemptLockedOut(state, now + minuteMs - 1)).toBe(true)
	expect(isPasswordAttemptLockedOut(state, now + minuteMs)).toBe(false)
	expect(isPasswordAttemptLockedOut(state, now + dayMs)).toBe(false)
	expect(isPasswordAttemptLockedOut(initialPasswordLockoutState, now)).toBe(
		false,
	)
})
