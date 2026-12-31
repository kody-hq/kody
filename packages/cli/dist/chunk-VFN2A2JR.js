import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/tool-result.ts
function formatToolResult(result, json) {
  if (json) {
    return `${JSON.stringify(
      {
        isError: result.isError ?? false,
        structuredContent: result.structuredContent ?? null,
        content: result.content
      },
      null,
      2
    )}
`;
  }
  const texts = result.content.filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text ?? "");
  if (texts.length > 0) return texts.join("\n\n").replace(/\n*$/, "\n");
  if (result.structuredContent != null) {
    return `${JSON.stringify(result.structuredContent, null, 2)}
`;
  }
  return `${JSON.stringify(result.content, null, 2)}
`;
}

export {
  formatToolResult
};
