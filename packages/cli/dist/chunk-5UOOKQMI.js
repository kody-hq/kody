import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/interrupt.ts
function abortOnInterrupt() {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  return {
    signal: controller.signal,
    dispose() {
      process.off("SIGINT", abort);
      process.off("SIGTERM", abort);
    }
  };
}

export {
  abortOnInterrupt
};
