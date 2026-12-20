import { css } from '@tokenami/css'
import { describeFollowEvents } from '#client/routes/follows-shared.ts'
import { docHref } from '#universal/docs-nav.ts'
import {
	followEventCopy,
	type FollowEvent,
	type FollowRecentUpdate,
} from '#universal/follows.ts'
import { colors, typography } from '#universal/styles/tokens.ts'
import { formatNullableTimestamp } from './local-timestamp.tsx'
import { renderIcon } from './icon.tsx'
import { SiteLink } from './site-link.tsx'

/**
 * Shown when no enabled package subscription handles some of the selected
 * follow events, so delivery keeps them as Recent updates instead.
 */
export function FollowUnhandledNotice(props: {
	events: ReadonlyArray<FollowEvent>
	where: 'below' | 'on the Follows page'
}) {
	if (props.events.length === 0) return null
	return (
		<p data-testid="follow-unhandled-notice" className={noticeClass}>
			<span aria-hidden="true" className={noticeIconClass}>
				{renderIcon('information', { size: '1.05rem' })}
			</span>
			<span>
				No package handles {describeFollowEvents(props.events).toLowerCase()}{' '}
				yet. They appear under Recent updates {props.where}. To get them by
				email, Discord, or anything else, add a{' '}
				<SiteLink href={docHref('package-subscriptions')}>
					package subscription
				</SiteLink>{' '}
				for{' '}
				{props.events.map((event) => followEventCopy[event].topic).join(' or ')}
				.
			</span>
		</p>
	)
}

export function FollowRecentUpdatesList(props: {
	updates: ReadonlyArray<FollowRecentUpdate>
	showName: boolean
	emptyCopy: string
}) {
	if (props.updates.length === 0) {
		return (
			<p data-testid="follow-recent-updates-empty" className={mutedClass}>
				{props.emptyCopy}
			</p>
		)
	}
	return (
		<ul data-testid="follow-recent-updates" className={listClass}>
			{props.updates.map((update) => (
				<li
					key={update.id}
					data-testid="follow-recent-update"
					data-follow-event={update.event}
					className={itemClass}
				>
					<span aria-hidden="true" className={iconClass}>
						{renderIcon(update.event === 'published' ? 'box' : 'git-fork', {
							size: '1rem',
						})}
					</span>
					<span className={textClass}>
						<span className={summaryClass}>
							{props.showName ? (
								<>
									{update.href ? (
										<SiteLink href={update.href} className={nameClass}>
											{update.name}
										</SiteLink>
									) : (
										<span className={nameClass}>{update.name}</span>
									)}
									{' · '}
								</>
							) : null}
							{update.href && !props.showName ? (
								<SiteLink href={update.href}>{update.summary}</SiteLink>
							) : (
								update.summary
							)}
						</span>
						<span {...css(metaCss)}>
							{update.event === 'published' ? 'New version' : 'Push'} ·{' '}
							<time dateTime={update.occurredAt}>
								{formatNullableTimestamp(update.occurredAt, '—')}
							</time>
						</span>
					</span>
				</li>
			))}
		</ul>
	)
}

const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--line-height': 1.5,
	'--font-size': 'var(--size_sm)',
})()

const [noticeClass] = css.compose({
	'--margin': 0,
	'--display': 'flex',
	'--gap': 'var(--space_sm)',
	'--align-items': 'flex-start',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border-radius': 'var(--radius_card)',
	'--border': '1.5px solid var(--color_border)',
	'--background-color': 'var(--color_background)',
	'--color': 'var(--color_text)',
	'--line-height': 1.5,
	'--font-size': 'var(--size_sm)',
})()

const [noticeIconClass] = css.compose({
	'--display': 'inline-flex',
	'--padding-top': 'var(--space_xs)',
	'--color': 'var(--color_text-muted)',
	'--flex-shrink': 0,
})()

const [listClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
})()

const [itemClass] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_sm)',
	'--align-items': 'flex-start',
	'--min-width': '0',
})()

const [iconClass] = css.compose({
	'--display': 'inline-flex',
	'--padding-top': 'var(--space_xs)',
	'--color': 'var(--color_text-muted)',
	'--flex-shrink': 0,
})()

const [textClass] = css.compose({
	'--display': 'grid',
	'--gap': '0.1rem',
	'--min-width': '0',
})()

const [summaryClass] = css.compose({
	'--color': 'var(--color_text)',
	'--line-height': 1.45,
	'--overflow-wrap': 'anywhere',
})()

const [nameClass] = css.compose({
	'--font-weight': 650,
	'--color': 'var(--color_text)',
})()

const metaCss = {
	'--font-size': typography.fontSize.xs,
	'--color': colors.textMuted,
}
