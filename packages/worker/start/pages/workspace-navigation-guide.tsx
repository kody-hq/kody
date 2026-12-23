/** @jsxImportSource @emotion/react */
import { useHotkeys } from '@tanstack/react-hotkeys'
import { useContext, useRef } from 'react'
import { navigationMoves } from '../navigation-moves.ts'
import type { AccountRailGroup } from '#client/routes/account-rail.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { routes } from '#universal/routes.ts'
import { Button } from '../components/button.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { TextLink } from '../components/text-link.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { useLayoutMeasure } from '../lib/primitives.ts'
import { tourSteps, WorkspaceGuideContext } from '../workspace-guide.ts'

const guideCss = {
	background: colors.primarySoftest,
	border: '1px solid ' + colors.primarySoftStrong,
	borderRadius: radius.lg,
	padding: spacing.md,
	lineHeight: 1.5,
}

export function WorkspaceWelcome() {
	const guide = useContext(WorkspaceGuideContext)
	if (!guide?.welcome) return null
	return (
		<Stack
			gap="sm"
			role="region"
			aria-label="Meet your new workspace"
			css={guideCss}
		>
			<h2 css={{ margin: 0, fontSize: typography.fontSize.lg }}>
				Meet your new workspace
			</h2>
			<p css={{ margin: 0 }}>
				Pick up recent work on Home and find Apps and Skills in Library. Your
				existing bookmarks still work.
			</p>
			<Inline>
				<Button size="sm" onClick={() => guide.show(0)}>
					Show me around
				</Button>
				<Button size="sm" variant="ghost" onClick={guide.dismiss}>
					Got it
				</Button>
			</Inline>
		</Stack>
	)
}

export function NavigationReference({
	groups,
}: {
	groups: Array<AccountRailGroup>
}) {
	const guide = useContext(WorkspaceGuideContext)
	if (guide?.view !== 'reference') return null
	const pages = new Map(
		groups
			.flatMap((group) =>
				group.items.flatMap((item) => [item, ...(item.tabs ?? [])]),
			)
			.map((page) => [page.id, page]),
	)
	const rows = new Map<
		string,
		Array<{
			section: string
			links: Array<{ id: string; label: string; href: string }>
		}>
	>()
	for (const [old, section, ...ids] of navigationMoves) {
		const links = ids.flatMap((id) => pages.get(id) ?? [])
		if (links.length)
			rows.set(old, [...(rows.get(old) ?? []), { section, links }])
	}
	return (
		<ModalDialog
			label="Where did things move?"
			width={540}
			dismissOnOutside
			onClose={() => guide.show(null)}
		>
			<Stack gap="md">
				<Inline justify="between">
					<h2 css={{ margin: 0, fontSize: typography.fontSize.lg }}>
						Where did things move?
					</h2>
					<Button variant="ghost" size="sm" onClick={() => guide.show(null)}>
						Close
					</Button>
				</Inline>
				<div css={{ fontSize: typography.fontSize.base }}>
					{Array.from(rows, ([old, sections]) => (
						<div
							key={old}
							css={{
								display: 'grid',
								gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2.2fr)',
								gap: spacing.md,
								borderTop: '1px solid ' + colors.borderSubtle,
								paddingBlock: spacing.sm,
								overflowWrap: 'anywhere',
							}}
						>
							<strong>{old}</strong>
							<Stack gap="sm">
								{sections.map(({ section, links }) => (
									<div key={section} css={{ lineHeight: 1.65 }}>
										<span css={{ color: colors.textMuted }}>{section} › </span>
										{links.map((page, i) => (
											<span key={page.id}>
												{i > 0 ? ' · ' : null}
												<TextLink
													href={page.href}
													onClick={() => guide.show(null)}
												>
													{page.label}
												</TextLink>
											</span>
										))}
									</div>
								))}
							</Stack>
						</div>
					))}
				</div>
				<Inline justify="between">
					<Button size="sm" onClick={() => guide.show(0)}>
						Show me around
					</Button>
					<TextLink
						href={routes.accountFeedback.href()}
						onClick={() => guide.show(null)}
					>
						Give feedback
					</TextLink>
				</Inline>
			</Stack>
		</ModalDialog>
	)
}

export function NavigationTip() {
	const guide = useContext(WorkspaceGuideContext)
	const panel = useRef<HTMLDivElement>(null)
	useLayoutMeasure(() => {
		const node = panel.current
		if (!node) return
		function reveal() {
			if (!node?.getClientRects().length) return
			node.focus({ preventScroll: true })
			node.scrollIntoView({ block: 'nearest' })
		}
		reveal()
		const media = matchMedia('(max-width: 600px)')
		media.addEventListener('change', reveal)
		return () => media.removeEventListener('change', reveal)
	}, [guide?.view])
	useHotkeys([{ hotkey: 'Escape', callback: close }], { target: panel })
	if (!guide?.step || typeof guide.view !== 'number') return null
	const index = guide.view
	const last = index === tourSteps.length - 1
	function close() {
		panel.current?.previousElementSibling
			?.closest<HTMLElement>('a, summary')
			?.focus()
		guide?.show(null)
	}
	return (
		<div
			ref={panel}
			role="dialog"
			tabIndex={-1}
			aria-label={guide.step.title + ' tour step'}
			data-navigation-tip=""
			css={{
				...guideCss,
				padding: spacing.sm,
				marginBlock: spacing.xs,
				fontSize: typography.fontSize.sm,
				whiteSpace: 'normal',
				'@media (pointer: coarse), (max-width: 600px)': {
					'& button': { minHeight: 40 },
				},
			}}
		>
			<Stack gap="sm">
				<Inline justify="between">
					<strong>{guide.step.title}</strong>
					<span>
						{index + 1} of {tourSteps.length}
					</span>
				</Inline>
				<p css={{ margin: 0 }}>{guide.step.text}</p>
				<Inline gap="xs">
					{!last && (
						<Button variant="ghost" size="xs" onClick={close}>
							Skip
						</Button>
					)}
					{index > 0 && (
						<Button
							variant="secondary"
							size="xs"
							onClick={() => guide.show(index - 1)}
						>
							Back
						</Button>
					)}
					<Button
						size="xs"
						onClick={last ? close : () => guide.show(index + 1)}
					>
						{last ? 'Done' : 'Next'}
					</Button>
				</Inline>
			</Stack>
		</div>
	)
}
