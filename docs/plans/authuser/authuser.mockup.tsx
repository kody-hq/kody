/** @jsxImportSource @emotion/react */
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import type { ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { UserAvatar } from '../../components/user-avatar.tsx'
import type { Mockup } from '../mockup.ts'

const alex = 'Alex Example'
const sam = 'Sam Sample'
const mobile = '@media (max-width: 640px)'
const heading = {
	fontFamily: typography.fontFamilyDisplay,
	letterSpacing: '-0.025em',
	lineHeight: 1.12,
	margin: 0,
}
const muted = { margin: 0, color: colors.textMuted }

function Avatar({ name, size = 36 }: { name: string; size?: number }) {
	return (
		<UserAvatar
			displayName={name}
			avatarUrl={null}
			size={size}
			variant="well"
		/>
	)
}

function Frame({ active, children }: { active: string; children: ReactNode }) {
	return (
		<div
			css={{
				minHeight: '100dvh',
				background: colors.background,
				color: colors.text,
			}}
		>
			<header
				css={{
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'space-between',
					minHeight: '68px',
					paddingInline: 'clamp(16px, 4vw, 56px)',
					borderBottom: `1px solid ${colors.border}`,
					background: colors.surface,
				}}
			>
				<div css={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
					<img src="/logo-64.webp" alt="" width="30" height="30" />
					<span css={{ ...heading, fontSize: '24px', fontWeight: 700 }}>
						Kody
					</span>
				</div>
				<div css={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
					<span css={{ fontSize: typography.fontSize.sm }}>{active}</span>
					<Avatar name={active} />
				</div>
			</header>
			{children}
		</div>
	)
}

function Prompt({
	title,
	description,
	target,
	state,
	actions,
	note,
}: {
	title: string
	description: string
	target?: string
	state?: string
	actions: ReactNode
	note?: string
}) {
	return (
		<Frame active={sam}>
			<main
				css={{
					width: 'min(100% - 48px, 540px)',
					marginInline: 'auto',
					paddingBlock: 'clamp(40px, 12vh, 108px) 40px',
					[mobile]: { width: 'calc(100% - 32px)' },
				}}
			>
				<section
					aria-labelledby="account-title"
					css={{
						display: 'grid',
						gap: spacing.lg,
						padding: 'clamp(20px, 5vw, 36px)',
						border: `1px solid ${colors.border}`,
						borderRadius: radius.card,
						background: colors.surface,
						boxShadow: shadows.sm,
					}}
				>
					<div css={{ display: 'grid', gap: spacing.sm }}>
						<p
							css={{
								...muted,
								fontSize: typography.fontSize.sm,
								fontWeight: 600,
							}}
						>
							Account link
						</p>
						<h1
							id="account-title"
							css={{ ...heading, fontSize: 'clamp(29px, 5vw, 36px)' }}
						>
							{title}
						</h1>
						<p css={{ ...muted, lineHeight: 1.6 }}>{description}</p>
					</div>
					{target ? (
						<div
							css={{
								display: 'flex',
								alignItems: 'center',
								gap: spacing.md,
								padding: spacing.md,
								border: `1px solid ${colors.border}`,
								borderRadius: radius.lg,
								background: colors.background,
							}}
						>
							<Avatar name={target} size={44} />
							<div>
								<strong>{target}</strong>
								<p css={{ ...muted, fontSize: typography.fontSize.sm }}>
									{state}
								</p>
							</div>
						</div>
					) : null}
					<div
						css={{
							display: 'flex',
							flexWrap: 'wrap',
							gap: spacing.sm,
							[mobile]: { display: 'grid', gridTemplateColumns: '1fr' },
						}}
					>
						{actions}
					</div>
					{note ? (
						<p css={{ ...muted, fontSize: typography.fontSize.sm }}>{note}</p>
					) : null}
				</section>
			</main>
		</Frame>
	)
}

function ResourcePage({ banner = false }: { banner?: boolean }) {
	const files = [
		{ name: 'Release checklist', detail: 'Markdown document' },
		{ name: 'Milestones', detail: 'Markdown document' },
		{ name: 'Design notes', detail: 'Markdown document' },
	]
	return (
		<Frame active={banner ? sam : alex}>
			<div
				css={{
					display: 'grid',
					gridTemplateColumns: '224px minmax(0, 1fr)',
					[mobile]: { gridTemplateColumns: '1fr' },
				}}
			>
				<aside
					aria-label="Workspace navigation"
					css={{
						background: colors.surface,
						minHeight: 'calc(100dvh - 68px)',
						borderRight: `1px solid ${colors.border}`,
						padding: '26px 16px',
						[mobile]: { display: 'none' },
					}}
				>
					<div
						css={{
							display: 'flex',
							justifyContent: 'space-between',
							padding: '0 12px 16px',
							fontWeight: 600,
						}}
					>
						Example workspace
						{renderIcon('chevron-down', { size: '16px' })}
					</div>
					{['Overview', 'Packages', 'Files', 'Settings'].map((item) => (
						<div
							key={item}
							css={{
								padding: '8px 12px',
								borderRadius: radius.md,
								background:
									item === 'Files' ? colors.primarySoft : 'transparent',
							}}
						>
							{item}
						</div>
					))}
				</aside>
				<main
					css={{
						width: 'min(100%, 960px)',
						marginInline: 'auto',
						padding: 'clamp(20px, 5vw, 56px)',
					}}
				>
					{banner ? (
						<section
							aria-label="Account notice"
							css={{
								display: 'flex',
								justifyContent: 'space-between',
								alignItems: 'center',
								gap: spacing.md,
								padding: spacing.md,
								marginBottom: spacing.xl,
								border: `1px solid ${colors.border}`,
								borderRadius: radius.lg,
								background: colors.primarySoft,
								[mobile]: { alignItems: 'start', flexDirection: 'column' },
							}}
						>
							<div>
								<strong>This link was meant for {alex}.</strong>
								<p css={muted}>You are viewing it as {sam}.</p>
							</div>
							<Button type="button" variant="secondary">
								Switch
							</Button>
						</section>
					) : null}
					<p css={{ ...muted, fontSize: typography.fontSize.sm }}>
						Example workspace / Files
					</p>
					<h1
						css={{
							...heading,
							fontSize: 'clamp(32px, 5vw, 44px)',
							marginBlock: '12px 8px',
						}}
					>
						Launch documents
					</h1>
					<p css={{ ...muted, marginBottom: spacing.xl }}>
						Shared files for the launch team.
					</p>
					<ul
						css={{
							padding: 0,
							margin: 0,
							listStyle: 'none',
							overflow: 'hidden',
							border: `1px solid ${colors.border}`,
							borderRadius: radius.card,
							background: colors.surface,
						}}
					>
						{files.map(({ name, detail }, index) => (
							<li
								key={name}
								css={{
									display: 'flex',
									alignItems: 'center',
									gap: spacing.md,
									padding: spacing.md,
									borderTop: index ? `1px solid ${colors.border}` : 0,
								}}
							>
								<span
									css={{
										display: 'grid',
										placeItems: 'center',
										width: 36,
										height: 36,
										flexShrink: 0,
										background: colors.primarySoft,
										borderRadius: radius.md,
										fontSize: typography.fontSize.xs,
									}}
								>
									MD
								</span>
								<div>
									<strong>{name}</strong>
									<p css={{ ...muted, fontSize: typography.fontSize.sm }}>
										{detail}
									</p>
								</div>
							</li>
						))}
					</ul>
				</main>
			</div>
		</Frame>
	)
}

// oxlint-disable-next-line import/no-default-export -- Required by the mockup loader.
export default {
	title: 'Account-targeted Kody links',
	description: 'Four link outcomes and the inline banner alternative',
	shell: 'bare',
	states: {
		'state-active': () => <ResourcePage />,
		'state-switch-needed': () => (
			<Prompt
				title="Switch accounts to open this link?"
				description="Continuing switches the active account for Kody in this browser and reloads your other Kody tabs."
				target={alex}
				state="Signed in on this browser"
				actions={
					<>
						<Button type="button" variant="primary">
							Continue as {alex}
						</Button>
						<Button type="button" variant="secondary">
							Stay as {sam}
						</Button>
					</>
				}
			/>
		),
		'state-switch-needed-banner': () => <ResourcePage banner />,
		'state-sign-in-needed': () => (
			<Prompt
				title="Sign in to open this link"
				description="This link is for Alex Example. Sign in to that account again, or choose a different account."
				target={alex}
				state="Needs sign-in"
				actions={
					<>
						<Button type="button" variant="primary">
							Sign in as {alex}
						</Button>
						<Button type="button" variant="secondary">
							Use another account
						</Button>
					</>
				}
			/>
		),
		'state-unknown-account': () => (
			<Prompt
				title="Choose an account to open this link"
				description="This link is for an account that is not signed in on this browser."
				note="The page may not be available to every account."
				actions={
					<>
						<Button type="button" variant="primary">
							Choose an account
						</Button>
						<Button type="button" variant="secondary">
							Add account
						</Button>
						<Button type="button" variant="secondary">
							Continue as current
						</Button>
					</>
				}
			/>
		),
	},
} satisfies Mockup
