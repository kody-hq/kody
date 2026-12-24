import { expect, test } from 'vitest'
import { avatarInitials } from './user-avatar.tsx'

test('one initial keeps the whole first character', () => {
	expect(avatarInitials('  tanner', 1)).toBe('T')
	expect(avatarInitials('A\u0303lvaro', 1)).toBe('\u00C3')
	expect(avatarInitials('🐨 Kody', 1)).toBe('🐨')
	expect(avatarInitials('', 1)).toBe('?')
})

test('two initials take the first two letters or digits', () => {
	expect(avatarInitials('OverLand Lawn and Landscape', 2)).toBe('OV')
	expect(avatarInitials('Lynxx', 2)).toBe('LY')
	expect(avatarInitials('Kent C. Dodds 🐨', 2)).toBe('KE')
	expect(avatarInitials('An\u0303o', 2)).toBe('A\u00D1')
	expect(avatarInitials('🐨', 2)).toBe('?')
})
