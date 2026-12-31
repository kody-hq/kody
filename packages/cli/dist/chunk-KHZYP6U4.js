import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/structured-error.ts
var StructuredCliError = class extends Error {
  code;
  target;
  where;
  fix;
  details;
  constructor(body) {
    super(formatStructuredErrorMessage(body));
    this.name = "StructuredCliError";
    this.code = body.code;
    this.target = body.target;
    this.where = body.where;
    this.fix = body.fix;
    this.details = body.details;
  }
  toJSON() {
    return {
      code: this.code,
      message: stripStructuredPrefix(this.message),
      ...this.target !== void 0 ? { target: this.target } : {},
      ...this.where !== void 0 ? { where: this.where } : {},
      ...this.fix !== void 0 ? { fix: this.fix } : {},
      ...this.details !== void 0 ? { details: this.details } : {}
    };
  }
};
function formatStructuredErrorMessage(body) {
  const lines = [`[${body.code}] ${body.message}`];
  if (body.target) lines.push(`target: ${body.target}`);
  if (body.where) lines.push(`where: ${body.where}`);
  if (body.fix) lines.push(`fix: ${body.fix}`);
  return lines.join("\n");
}
function stripStructuredPrefix(message) {
  const match = /^\[([^\]]+)\]\s*/.exec(message);
  if (!match) return message;
  return message.slice(match[0].length).split("\n")[0] ?? message;
}
function notImplementedInMock(input) {
  return new StructuredCliError({
    code: "not_implemented_in_mock",
    message: `The CLI mock does not implement ${input.operation}.`,
    target: "mock",
    fix: input.fix ?? `Use \`--target prod\` for this operation, or extend the mock. The mock refuses anything it does not implement rather than faking success.`,
    details: { operation: input.operation }
  });
}

export {
  StructuredCliError,
  notImplementedInMock
};
