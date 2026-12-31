import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/which.ts
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
function which(command, env = process.env) {
  const pathValue = env.PATH ?? env.Path;
  if (!pathValue) return void 0;
  const extensions = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";") : [""];
  for (const directory of pathValue.split(delimiter)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${command}${extension}`);
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
      }
    }
  }
  return void 0;
}

export {
  which
};
