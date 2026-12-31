import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/local-ran-on.ts
function withLocalRanOn(result, via) {
  const structured = isRecord(result.structuredContent) ? result.structuredContent : {};
  const { usage: _usage, ranOn: reported, ...rest } = structured;
  const reportedName = isRecord(reported) && typeof reported.name === "string" ? reported.name : null;
  const isReportedLine = (text) => reportedName !== null && typeof text === "string" && (text.startsWith(`Ran on ${reportedName}`) || text.startsWith(`Running on ${reportedName}`));
  return {
    ...result,
    content: [
      ...result.content.filter(
        (part) => !(part.type === "text" && isReportedLine(part.text))
      ),
      {
        type: "text",
        text: via ? `Ran on this machine, via ${via}.` : "Ran on this machine."
      }
    ],
    structuredContent: {
      ...rest,
      ranOn: {
        kind: "local",
        id: "local",
        name: "this machine",
        ...via ? { via } : {}
      }
    }
  };
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export {
  withLocalRanOn
};
