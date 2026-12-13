import { config } from "./config.ts";

/**
 * `kody dev --clock`: shifts `Date` by a fixed offset inside the package app
 * isolate. Workerd already freezes the clock between I/O like Cloudflare; this
 * only moves "now" so time-dependent code can be exercised. Mirrors
 * `kodyDevClockShimSource`.
 */
const offsetMs = config.clockOffsetMs;
if (offsetMs) {
  const RealDate = globalThis.Date;
  class KodyDevDate extends RealDate {
    constructor(...args: Array<unknown>) {
      if (args.length === 0) super(RealDate.now() + offsetMs);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offsetMs;
    }
  }
  globalThis.Date = KodyDevDate as DateConstructor;
}
