/**
 * Join predicate from a live `users` alias `u` to that person's personal org.
 * Prefers `u.personal_org_id` when populated; else `u.stable_user_id` so
 * equal-id fixtures and any blank-column row still resolve. Production live
 * rows are asserted non-blank by migration 0146 (#3053 phase 3).
 */
export const personalOrgIdSql = `COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)`

/** `INNER JOIN orgs o ON o.id = <personal org for u>` */
export const joinOrgsOnPersonalOrgIdSql = `INNER JOIN orgs o ON o.id = ${personalOrgIdSql}`

/** Live membership used both to load a personal workspace and to switch accounts. */
export const personalOrgMembershipSql = `FROM users u
	INNER JOIN org_memberships m
	  ON m.user_id = u.stable_user_id
	 AND m.org_id = ${personalOrgIdSql}
	 AND m.deleted_at IS NULL
	INNER JOIN orgs o ON o.id = m.org_id
	WHERE u.stable_user_id = ? AND u.deleted_at IS NULL AND o.deleted_at IS NULL`
