/**
 * Entry for `node_modules/.kody-generated/module-source-parser.mjs`. Only
 * `module-source.ts` loads it, through one memoized dynamic import, so
 * `@babel/parser` stays out of the platform and runtime startup bundles.
 */
export { parse } from '@babel/parser'
export { tokenizer as tokenizeJavaScript } from 'acorn'
export { parseCompactJavaScriptModule } from './compact-javascript-module.ts'
