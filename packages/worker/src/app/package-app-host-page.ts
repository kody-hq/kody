import { html, type SafeHtml } from 'remix/html-template'
import { createHtmlResponse } from 'remix/response/html'
import {
	pageGutter,
	renderButtonStylesheet,
	renderStaticCss,
} from '#universal/styles/style-primitives.ts'
import { surfaceCardCss } from '#universal/styles/surface.ts'

const hostPageButtonStyles = renderButtonStylesheet({
	'.kody-host-page a[data-variant="primary"]': {
		variant: 'primary',
		size: 'lg',
		mobileFullWidth: true,
	},
	'.kody-host-page a[data-variant="secondary"]': {
		variant: 'secondary',
		size: 'lg',
		mobileFullWidth: true,
	},
})

const hostPageCardStyles = renderStaticCss(
	'.kody-host-page .card',
	surfaceCardCss,
)

export type KodyHostPageAction = {
	href: string
	label: string
	variant: 'primary' | 'secondary'
	testId: string
}

/**
 * Kody-branded page for the terminal states Kody itself renders around a
 * hosted package app (handoff required or rejected, unusable open links, and
 * the open-the-app landing). These pages may be served on a package-app
 * host, so they link Kody's own stylesheet from `appBaseUrl`: the same design
 * tokens, fonts, and light/dark palette as the website, plus the shared
 * squircle button look from `renderButtonStylesheet`. No script runs here.
 */
export function renderKodyHostPage(input: {
	env: { APP_COMMIT_SHA?: string }
	appBaseUrl: string
	title: string
	testId: string
	body: SafeHtml
	actions: Array<KodyHostPageAction>
	footnote?: SafeHtml | string
	status: number
	headers: Record<string, string>
}) {
	const kodyOrigin = input.appBaseUrl.replace(/\/+$/, '')
	// Production caches /styles.css for a year, so key it to the deploy.
	const commitSha = input.env.APP_COMMIT_SHA?.trim()
	const stylesheetHref = commitSha
		? `${kodyOrigin}/styles.css?v=${encodeURIComponent(commitSha)}`
		: `${kodyOrigin}/styles.css`
	return createHtmlResponse(
		html`<!doctype html>
			<html lang="en">
				<head>
					<meta charset="utf-8" />
					<meta name="viewport" content="width=device-width, initial-scale=1" />
					<meta name="color-scheme" content="light dark" />
					<meta name="robots" content="noindex" />
					<title>${input.title} · Kody</title>
					<link rel="icon" href="${kodyOrigin}/favicon.ico" sizes="32x32" />
					<link
						rel="icon"
						type="image/svg+xml"
						href="${kodyOrigin}/favicon.svg"
					/>
					<link rel="stylesheet" href="${stylesheetHref}" />
					<style>
						.kody-host-page {
							box-sizing: border-box;
							min-height: 100vh;
							min-height: 100dvh;
							display: grid;
							align-content: center;
							justify-items: center;
							gap: var(--spacing-xl);
							padding: clamp(2rem, 8vh, 5rem) ${pageGutter};
						}
						.kody-host-page .brand {
							display: block;
							width: 124px;
							height: 34px;
							color: var(--color-text);
						}
						.kody-host-page .brand img {
							display: block;
							width: 100%;
							height: 100%;
						}
						.kody-host-page .card {
							box-sizing: border-box;
							width: 100%;
							max-width: 34rem;
							display: grid;
							gap: var(--spacing-md);
							padding: clamp(1.5rem, 5vw, 2.5rem);
						}
						${html.raw`${hostPageCardStyles}`}
						.kody-host-page h1 {
							margin: 0;
							font: 700 clamp(1.6rem, 4vw, 2.1rem) / 1.15 var(--font-display);
							letter-spacing: -0.02em;
							overflow-wrap: anywhere;
							color: var(--color-text);
						}
						.kody-host-page p {
							margin: 0;
							color: var(--color-text-muted);
							text-wrap: pretty;
						}
						.kody-host-page nav {
							display: flex;
							flex-wrap: wrap;
							gap: var(--spacing-sm);
							margin-top: var(--spacing-sm);
						}
						.kody-host-page .footnote {
							padding-top: var(--spacing-md);
							border-top: 1px solid var(--color-border);
							font-size: var(--font-size-sm);
						}
						${html.raw`${hostPageButtonStyles}`}
					</style>
				</head>
				<body>
					<main class="kody-host-page" data-testid="${input.testId}">
						<a class="brand" href="${kodyOrigin}/" aria-label="Kody"
							><picture
								><source
									srcset="${kodyOrigin}/images/brand/kody-logo-white.svg"
									media="(prefers-color-scheme: dark)" />
								<img
									src="${kodyOrigin}/images/brand/kody-logo-outlined.svg"
									alt=""
									width="124"
									height="34" /></picture
						></a>
						<section class="card" aria-labelledby="kody-host-page-title">
							<h1 id="kody-host-page-title">${input.title}</h1>
							${input.body}
							${
								input.actions.length > 0
									? html`<nav aria-label="Next step">
											${input.actions.map(
												(action) =>
													html`<a
														data-variant="${action.variant}"
														href="${action.href}"
														data-testid="${action.testId}"
														>${action.label}</a
													>`,
											)}
										</nav>`
									: ''
							}
							${
								input.footnote
									? html`<p class="footnote">${input.footnote}</p>`
									: ''
							}
						</section>
					</main>
				</body>
			</html>`,
		{ status: input.status, headers: input.headers },
	)
}
