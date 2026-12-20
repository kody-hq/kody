import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { useNow } from '../lib/use-now.ts'
import { sessionGuestClaimPath } from '#universal/guest-claim-link.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { noticeCardCss } from './account-management-components.tsx'

export type GuestBannerInfo = {
	phase: 'active' | 'hold'
	fullAccessUntil: string
	deleteAt: string
}

function formatGuestTimeLeft(ms: number) {
	if (ms <= 0) return 'less than a minute'
	const totalMinutes = Math.max(1, Math.floor(ms / 60_000))
	const days = Math.floor(totalMinutes / (60 * 24))
	const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
	const minutes = totalMinutes % 60
	if (days > 0) return `${days}d ${hours}h`
	if (hours > 0) return `${hours}h ${minutes}m`
	return `${minutes}m`
}

export function formatGuestDate(iso: string) {
	return new Intl.DateTimeFormat('en-US', {
		timeZone: 'America/Denver',
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
	}).format(new Date(iso))
}

/** Countdown and Claim button shown across the dashboard for guests. */
export function GuestBanner(props: { guest: GuestBannerInfo }) {
	const { guest } = props
	const now = useNow(30_000)
	const active =
		guest.phase === 'active' && Date.parse(guest.fullAccessUntil) > now
	const title = active
		? `Guest account: ${formatGuestTimeLeft(Date.parse(guest.fullAccessUntil) - now)} of full access left`
		: 'Guest account: read-only'
	const body = active
		? `Claim it before ${formatGuestDate(guest.fullAccessUntil)} MT to keep everything. Your connected agents keep working.`
		: `Full access ended. You can still look around, but saving changes and running code need a claimed account. Claim it before ${formatGuestDate(guest.deleteAt)} MT or it is deleted.`
	return (
		<section
			aria-label="Guest account"
			data-guest-banner={active ? 'active' : 'hold'}
			{...css(
				noticeCardCss,
				{
					'--display': 'flex',
					'--align-items': 'center',
					'--flex-wrap': 'wrap',
					'--gap': `${spacing.md} ${spacing.md}`,
					'--padding': `${spacing.md} ${spacing.md}`,
					'--margin-bottom': spacing.lg,
				},
				active ? undefined : { '--border-color': colors.warning },
			)}
		>
			<div {...css({ '--flex': 1, '--min-width': '14rem' })}>
				<h2
					suppressHydrationWarning
					{...css({
						'--margin': 0,
						'--font-size': '1rem',
						'--font-weight': 700,
						'--line-height': 1.35,
					})}
				>
					{title}
				</h2>
				<p
					suppressHydrationWarning
					{...css({
						'--margin': `${spacing.xs} 0 0`,
						'--color': colors.textMuted,
						'--font-size': '0.9rem',
						'--line-height': 1.5,
					})}
				>
					{body}
				</p>
			</div>
			<Button
				href={sessionGuestClaimPath}
				variant="primary"
				size="lg"
				reloadDocument
			>
				Claim account
			</Button>
		</section>
	)
}
