# Raw MCP content blocks

By default, `execute` serializes its return value as a single `text` content
block. When you need to return a non-text block - most commonly an `image` for
screenshots or charts - return an object with a `__mcpContent` array instead:

```js
export default async function main(params = {}) {
	void params
	// ... fetch or generate image data ...
	return {
		__mcpContent: [
			{ type: 'image', data: base64, mimeType: 'image/png' },
			{ type: 'text', text: 'Description of the image' },
		],
	}
}
```

The blocks are passed through directly as the MCP tool result content. Agents
that support vision receive image blocks as real image input, not as an embedded
base64 string inside text.

Use this only when the return value is genuinely a non-text content block. For
normal structured data, return plain values and let `execute` serialize them.

## Size limits

`responseLimit` defaults to about 100 KB for ordinary values and structured
companions. Protocol content has a separate serialized cap of about 512 KB;
base64 expands bytes by about 4/3. Oversized images, audio, or resources fail
explicitly; oversized text-only content truncates with a note. Narrow or
paginate that response.

## Downstream MCP servers

A downstream result too large to return whole (near the 32 MiB transport limit,
or past the content caps above) returns `_kodyLargeResult` and a head+tail
`preview` instead of the full value. Read the saved original with
`kody.mcpServerResultRead({ server, handle, offset })`, following `nextOffset`;
concatenated `text` slices are the original JSON. Handles expire after an hour.

Return the `kody.mcp[...]` call result directly to preserve valid `image`,
`audio`, `resource`, and `resource_link` blocks. Structured data stays in
`structuredContent.result`. Image/audio need base64 `data` and `mimeType`; Kody
does not fetch third-party image URLs. Invalid blocks fail with the source
named.
