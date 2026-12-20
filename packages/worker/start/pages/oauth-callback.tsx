import { css } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	cardCss,
	pageDescriptionCss,
	pageEyebrowCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'

export function OAuthCallbackRoute() {
	const search = useMatchedPageScope().pageLocation.searchStr
	const params = new URLSearchParams(search)
	const error = params.get('error')
	const description = params.get('error_description')
	const code = params.get('code')
	const state = params.get('state')
	const isError = Boolean(error || description)
	const title = isError ? 'Authorization failed' : 'Authorization completed'
	const message = description || error
	const detail = isError ? message : code

	return (
		<section {...pageProps}>
			<header {...css(headerCss)}>
				<span {...css(eyebrowCss)}>Kody secure connection</span>
				<h1 {...css(pageTitleCss)}>OAuth callback</h1>
				<p {...css(pageDescriptionCss)}>{title}.</p>
			</header>
			{detail ? <pre {...detailCardProps}>{detail}</pre> : null}
			{state ? <p {...css(pageDescriptionCss)}>State: {state}</p> : null}
			<TextLink tone="muted" href="/">
				Back home
			</TextLink>
		</section>
	)
}

const pageProps = css(stackedPageCss, {
	'--max-width': '32rem',
	'--margin': '0 auto',
})

const headerCss = pageHeaderCss
const eyebrowCss = pageEyebrowCss
const detailCardProps = css(cardCss, {
	'--margin': 0,
	'--white-space': 'pre-wrap',
})
