import { tracing } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { tracePackageAppRequestPhase } from "./package-app-tracing.ts";

test("package app phases preserve the return value and record only the request ID", ({
  onTestFinished,
}) => {
  const setAttribute = vi.fn();
  const span = { isTraced: true, setAttribute } as unknown as Span;
  const enter = vi
    .spyOn(tracing, "enterSpan")
    .mockImplementation((_, run, ...args) => run(span, ...args));
  onTestFinished(() => enter.mockRestore());
  const requestId = "0d605d8e-e8d3-45fb-a74e-d11dfbdbdb07";
  const result = {};
  expect(
    tracePackageAppRequestPhase(
      "kody.app.loader.callback",
      requestId,
      () => result,
    ),
  ).toBe(result);
  expect(enter).toHaveBeenCalledExactlyOnceWith(
    "kody.app.loader.callback",
    expect.any(Function),
  );
  expect(setAttribute).toHaveBeenCalledExactlyOnceWith(
    "kody.request_id",
    requestId,
  );
});
