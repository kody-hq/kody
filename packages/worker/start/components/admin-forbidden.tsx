/** @jsxImportSource @emotion/react */
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { TextLink } from './text-link.tsx'

/**
 * What an admin route renders for someone without the admin role. The loader
 * already answered 403; this says so in words and offers a way out.
 */
export function AdminForbidden() {
	return (
		<section
			aria-labelledby="admin-forbidden-heading"
			css={{ display: 'grid', gap: spacing.sm, maxWidth: '36rem' }}
		>
			<h1
				id="admin-forbidden-heading"
				css={{
					margin: 0,
					fontFamily: typography.fontFamilyDisplay,
					fontSize: typography.fontSize.xl,
				}}
			>
				Forbidden
			</h1>
			<p css={{ margin: 0, color: colors.textMuted }}>
				This page is for Kody admins. An admin can give your account a role if
				you need it.
			</p>
			<p css={{ margin: 0 }}>
				<TextLink href="/">Back to Kody</TextLink>
			</p>
		</section>
	)
}
