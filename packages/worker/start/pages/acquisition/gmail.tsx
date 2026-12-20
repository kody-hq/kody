import { css } from '@tokenami/css'
import * as styles from './gmail-styles.ts'
import { Button } from '../../components/button.tsx'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { gmail } from '#universal/acquisition/gmail.ts'
import { routes } from '#universal/routes.ts'

const threads = [
	{
		sender: 'Maya Chen',
		subject: 'Can we move the review?',
		preview: 'Thursday afternoon would work better for our team.',
		message:
			'Hi! Could we move the design review to Thursday afternoon? We need another day to collect feedback from the team.',
		draft:
			'Hi Maya, thanks for the heads-up. Thursday afternoon could work. What time were you thinking? I’ll confirm once we have a slot.',
		note: 'Asks for a time. Does not claim to have checked your calendar.',
	},
	{
		sender: 'Alex Rivera',
		subject: 'The proposal looks good',
		preview: 'One question about the handoff before we sign.',
		message:
			'The proposal looks good. Before we sign, could you clarify what happens after launch and who owns the handoff?',
		draft:
			'Hi Alex, glad the proposal is looking good. I’ll pull together the handoff details and confirm the post-launch responsibilities before you sign.',
		note: 'Leaves unverified contract details for you to confirm.',
	},
	{
		sender: 'Jordan Lee',
		subject: 'Receipt for September',
		preview: 'Attaching the receipt you asked for.',
		message:
			'Here’s the September receipt. Let me know if you need anything else for your records.',
		draft:
			'Hi Jordan, thanks for sending the September receipt. I’ll take a look and let you know if anything else is needed.',
		note: 'Acknowledges the message without claiming an attachment was processed.',
	},
]

export function GmailPage() {
	const [selected, setSelected] = useState(0)
	const [showDraft, setShowDraft] = useState(false)
	const thread = threads[selected]!
	return (
		<article className={styles.page}>
			<header className={styles.intro}>
				<h1 className={styles.title}>{gmail.title}</h1>
				<div>
					<p
						{...css({
							'--line-height': 1.7,
							'--margin': '0 0 var(--space_lg)',
							'--font-size': '1.15rem',
							'--color': 'var(--color_text-muted)',
						})}
					>
						Let your agent help with the inbox. It can prepare replies for you
						to review, and you can save the workflow to use again.
					</p>
					<Button href={routes.onboarding.href()} variant="primary" size="lg">
						Connect your agent
					</Button>
				</div>
			</header>
			<section
				{...css({
					'--border': '1px solid var(--color_border)',
					'--border-radius': '16px',
					'--overflow': 'hidden',
					'--box-shadow': '0 20px 60px #0000000c',
				})}
				aria-label="Illustrative Gmail draft workflow"
			>
				<div className={styles.workspaceBar}>
					<span>
						<span
							{...css({
								'--color': 'var(--color_primary-text)',
								'--margin-right': 'var(--space_sm)',
								'--font-size': '1.5rem',
							})}
							aria-hidden="true"
						>
							✉
						</span>{' '}
						Inbox → review → draft
					</span>
					<span
						{...css({
							'--font-size': '0.75rem',
							'--font-weight': 'var(--weight_normal)',
							'--color': 'var(--color_text-muted)',
						})}
					>
						Interactive example · fictional messages
					</span>
				</div>
				<div
					{...css({
						'--display': 'grid',
						'--grid-template-columns': '0.85fr 1.5fr',
						'--max-760_grid-template-columns': '1fr',
					})}
				>
					<div className={styles.inbox}>
						<h2 className={styles.inboxHeading}>Choose a thread</h2>
						<div
							{...css({
								'--max-760_display': 'grid',
								'--max-760_grid-template-columns': '1fr 1fr 1fr',
							})}
							role="group"
							aria-label="Example messages"
						>
							{threads.map((item, index) => (
								// oxlint-disable-next-line kody-custom/prefer-shared-button -- selectable thread row
								<button
									className={styles.threadButton}
									key={item.sender}
									type="button"
									aria-pressed={index === selected ? 'true' : 'false'}
									onClick={() => {
										setSelected(index)
										setShowDraft(false)
									}}
								>
									<span className={styles.sender}>{item.sender}</span>
									<strong className={styles.threadSubject}>
										{item.subject}
									</strong>
									<span className={styles.preview}>{item.preview}</span>
								</button>
							))}
						</div>
						<p className={styles.scopeNote}>
							Only the selected message is used in this example.
						</p>
					</div>
					<div
						{...css({
							'--padding': 'var(--space_xl)',
							'--min-height': '465px',
							'--max-760_padding': 'var(--space_lg)',
							'--max-760_min-height': '405px',
						})}
						aria-live="polite"
					>
						<div>
							<span
								{...css({
									'--font-size': '0.85rem',
									'--color': 'var(--color_text-muted)',
								})}
							>
								From: {thread.sender}
							</span>
							<h2 className={styles.messageTitle}>{thread.subject}</h2>
						</div>
						<p
							{...css({
								'--line-height': 1.7,
								'--margin-block': 'var(--space_lg) var(--space_xl)',
								'--font-size': '0.98rem',
							})}
						>
							{thread.message}
						</p>
						<div
							{...css({
								'--border-top': '1px dashed var(--color_border)',
								'--padding-top': 'var(--space_lg)',
								'--font-size': '0.95rem',
							})}
						>
							{showDraft ? (
								<>
									<div
										{...css({
											'--display': 'flex',
											'--justify-content': 'space-between',
											'--gap': 'var(--space_md)',
										})}
									>
										<strong>Suggested reply</strong>
										<span
											{...css({
												'--color': 'var(--color_primary-text)',
												'--font-size': '0.8rem',
											})}
										>
											Not sent
										</span>
									</div>
									<p className={styles.paragraph}>{thread.draft}</p>
									<p className={styles.draftNote}>{thread.note}</p>
									<Button
										size="xs"
										variant="ghost"
										type="button"
										onClick={() => {
											setShowDraft(false)
										}}
									>
										Back to message
									</Button>
								</>
							) : (
								<>
									<p
										{...css({
											'--line-height': 1.7,
											'--color': 'var(--color_text-muted)',
											'--margin-top': 0,
										})}
									>
										Prepare a reply you can review, with no option for the tool
										to send it.
									</p>
									<Button
										size="sm"
										variant="secondary"
										type="button"
										onClick={() => {
											setShowDraft(true)
										}}
									>
										Preview a suggested draft <span aria-hidden="true">↗</span>
									</Button>
								</>
							)}
						</div>
					</div>
				</div>
				<div className={styles.workspaceFoot}>
					<span>
						Illustration only. This page doesn’t connect to Gmail or create a
						draft.
					</span>
					<SiteLink className={styles.link} href="/docs/locked-gmail-drafts">
						Build the real workflow ↗
					</SiteLink>
				</div>
			</section>
			<section className={styles.choice}>
				<h2 className={styles.sectionHeading}>
					Keep the inbox workflow you worked out together.
				</h2>
				<div>
					<p {...css({ '--line-height': 1.7, '--margin-top': 0 })}>
						Ask your agent to sort through the messages you choose, prepare
						replies, and save the steps that worked.
					</p>
					<p className={styles.paragraph}>
						Kody keeps that workflow as a package, so you can run it again,
						connect it to another service, or use it from another agent.
					</p>
					<SiteLink
						className={styles.link}
						href="/docs/packages-integrations-mcp"
					>
						Build a reusable Gmail workflow ↗
					</SiteLink>
				</div>
			</section>
			<section className={styles.boundary}>
				<div>
					<h2 className={styles.sectionHeading}>
						“Don’t send” should be part of the tool.
					</h2>
					<p className={styles.paragraph}>
						Build a package that can create drafts but has no tool for sending
						them. Lock its published code, then lock the Google integration to
						that approved package.
					</p>
					<p
						{...css({
							'--line-height': 1.7,
							'--border-left': '3px solid var(--color_primary-text)',
							'--padding-left': 'var(--space_md)',
							'--font-size': '0.9rem',
						})}
					>
						Google has no drafts-only OAuth scope. Its compose scope can manage
						drafts and send mail. Locking the package alone doesn’t change those
						Google permissions.
					</p>
					<SiteLink className={styles.link} href="/docs/locked-gmail-drafts">
						Read the complete locking guide ↗
					</SiteLink>
				</div>
				<ol {...css({ '--margin': 0, '--padding-left': 'var(--space_lg)' })}>
					<li className={styles.boundaryStep}>
						<strong>Connect Google</strong>
						<p className={styles.stepCopy}>
							Approve the narrowest scopes needed for your workflow.
						</p>
						<SiteLink className={styles.stepLink} href="/docs/google">
							Connection guide
						</SiteLink>{' '}
						·{' '}
						<SiteLink className={styles.stepLink} href="/docs/google-oauth">
							OAuth setup
						</SiteLink>
					</li>
					<li className={styles.boundaryStep}>
						<strong>Test one draft</strong>
						<p className={styles.stepCopy}>
							Choose the source message. Inspect the result. Don’t include a
							send export.
						</p>
					</li>
					<li className={styles.boundaryStep}>
						<strong>Lock the package and its access</strong>
						<p className={styles.stepCopy}>
							Lock the published package and its integration usage. You’ll need
							to use the website to unlock it.
						</p>
					</li>
				</ol>
			</section>
			<section
				{...css({
					'--padding-block': 'calc(var(--space_2xl) + var(--space_xl))',
					'--max-760_padding-block': 'var(--space_2xl)',
				})}
			>
				<h2 className={styles.sectionHeading}>
					Turn those emails into a report.
				</h2>
				<div className={styles.workflowRow}>
					<span>Labeled messages</span>
					<span className={styles.arrow} aria-hidden="true">
						→
					</span>
					<span>A saved package</span>
					<span className={styles.arrow} aria-hidden="true">
						→
					</span>
					<span>Your weekly project report</span>
				</div>
				<div className={styles.beyondCopy}>
					<p className={styles.paragraph}>
						Build a package that turns selected emails into a report or collects
						receipts into another service. Decide what data can leave your inbox
						and who should review the output.
					</p>
					<p className={styles.paragraph}>
						Keep processing progress in package storage so the next run knows
						which messages it already handled. Build reply rules, such as
						quoting the thread, into the package and document its defaults.
					</p>
				</div>
				<SiteLink className={styles.link} href="/use-cases/scheduled-workflows">
					Put a reusable workflow on a schedule ↗
				</SiteLink>
			</section>
			<section className={styles.start} id="try-it">
				<div>
					<h2 className={styles.sectionHeading}>Start with one draft.</h2>
					<p
						{...css({
							'--line-height': 1.7,
							'--color': 'var(--color_text-muted)',
							'--margin-bottom': 'var(--space_lg)',
						})}
					>
						Connect your agent to Kody, then ask it to build a workflow you can
						inspect before you use it.
					</p>
					<Button href={routes.onboarding.href()} variant="primary" size="lg">
						Get started with Kody
					</Button>
				</div>
				<div
					{...css({
						'--padding': 'var(--space_lg)',
						'--background': 'var(--color_surface)',
						'--border': '1px solid var(--color_border)',
						'--border-radius': '8px',
					})}
				>
					<blockquote
						{...css({
							'--margin': '0 0 var(--space_lg)',
							'--font-size': '0.95rem',
							'--line-height': 1.75,
						})}
					>
						{gmail.prompt}
					</blockquote>
					<CopyTextButton
						value={gmail.prompt}
						idleLabel="Copy prompt"
						variant="pill"
					/>
				</div>
			</section>
			<nav className={styles.reading} aria-label="Gmail integration references">
				<SiteLink
					className={styles.link}
					href="https://developers.google.com/workspace/gmail/api/auth/scopes"
				>
					Google Gmail scopes
				</SiteLink>
				<SiteLink
					className={styles.link}
					href="/use-cases/claude-code-custom-tools"
				>
					Build reusable custom tools
				</SiteLink>
				<SiteLink className={styles.link} href="/integrations/claude">
					Connect Claude to Kody
				</SiteLink>
				<SiteLink className={styles.link} href={routes.pricing.href()}>
					Pricing and limits
				</SiteLink>
			</nav>
		</article>
	)
}
