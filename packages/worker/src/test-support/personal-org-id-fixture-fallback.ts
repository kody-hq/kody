/**
 * Allows legacy test fixtures that omit `users.personal_org_id` /
 * `user.personalOrgId` to fall back to the equal-id shape while production
 * throws on blank stamps (`personal-org-id.ts`).
 */
const blankPersonalOrgFallbackSymbol = Symbol.for(
	'kody.blankPersonalOrgIdFallback',
)
;(globalThis as Record<symbol, unknown>)[blankPersonalOrgFallbackSymbol] = true
