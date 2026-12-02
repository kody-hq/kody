import { loadOrgUsageWarningsEnabled } from '#worker/orgs/usage-warnings.ts'
import { isNotificationEnabled } from './preferences.ts'

/**
 * The execute plan-limit heads-up needs both switches: the org's usage
 * warnings setting and the person's Agent channel for plan limit warnings.
 */
export async function planLimitAgentHeadsUpEnabled(
	db: D1Database,
	input: { orgId: string; userId: string | null | undefined },
): Promise<boolean> {
	if (!input.userId) return false
	if (!(await loadOrgUsageWarningsEnabled(db, input.orgId))) return false
	return isNotificationEnabled(db, {
		userId: input.userId,
		kind: 'plan_limits',
		channel: 'agent',
	})
}
