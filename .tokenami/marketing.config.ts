import { createConfig } from '@tokenami/css'
import config, { marketingStyles } from './tokenami.config.ts'

export default function marketingConfig() {
	return createConfig({
		...config(),
		include: marketingStyles,
		exclude: [],
		globalStyles: {},
	})
}
