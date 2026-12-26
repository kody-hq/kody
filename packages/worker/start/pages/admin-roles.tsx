/** @jsxImportSource @emotion/react */
import { spacing, typography } from '#universal/styles/tokens.ts'
import {
	AccountManagementPanel,
	AccountManagementShell,
	AccountManagementHeader,
} from './account-management-components.tsx'
import type { AdminRolesLoaderData } from '#universal/loader-data.ts'
export function AdminRolesPage({
	payload: data,
	currentHref,
}: {
	payload: AdminRolesLoaderData
	currentHref: string
}) {
	const roles = data.roles
	return (
		<AccountManagementShell layout="list" currentHref={currentHref}>
			<AccountManagementHeader
				title="Admin roles"
				description="Read-only view of roles and the permissions attached to each."
			/>
			<div css={{ display: 'grid', gap: spacing.lg }}>
				{roles.map((role) => (
					<AccountManagementPanel
						key={role.name}
						title={role.name}
						description={role.description || 'No description provided.'}
					>
						<ul
							css={{
								margin: 0,
								paddingLeft: spacing.lg,
								display: 'grid',
								gap: spacing.xs,
							}}
						>
							{role.permissions.map((permission) => (
								<li key={permission}>
									<code css={{ fontSize: typography.fontSize.sm }}>
										{permission}
									</code>
								</li>
							))}
						</ul>
					</AccountManagementPanel>
				))}
			</div>
		</AccountManagementShell>
	)
}
