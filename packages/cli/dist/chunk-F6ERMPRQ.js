import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  unsupportedNodeMessage
} from "./chunk-ASXBMH4Z.js";
import {
  clearPackageGraphCache
} from "./chunk-QN7XUILZ.js";
import {
  apiTokenFileStorePath
} from "./chunk-TYQE62CS.js";
import {
  localPolicyPath,
  normalizeServiceEnv,
  readLocalPolicy,
  reservedServiceEnvKeys,
  setLocalAutoUpdateEnabled,
  validateServiceEnvKey,
  writeLocalPolicy
} from "./chunk-SACM57UX.js";
import {
  KeychainTimeoutError,
  cliConfigDir,
  createAsyncKeyringEntry,
  killProcessTree,
  windowsCommandLine
} from "./chunk-XC3KBVEO.js";
import {
  __commonJS,
  __toESM
} from "./chunk-XNDQ27F5.js";

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/constants.js
var require_constants = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/constants.js"(exports, module) {
    "use strict";
    var SEMVER_SPEC_VERSION = "2.0.0";
    var MAX_LENGTH = 256;
    var MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER || /* istanbul ignore next */
    9007199254740991;
    var MAX_SAFE_COMPONENT_LENGTH = 16;
    var MAX_SAFE_BUILD_LENGTH = MAX_LENGTH - 6;
    var WHITESPACE_CHARACTERS = [
      "	",
      "\n",
      "\v",
      "\f",
      "\r",
      " ",
      "\xA0",
      "\u1680",
      "\u2000",
      "\u2001",
      "\u2002",
      "\u2003",
      "\u2004",
      "\u2005",
      "\u2006",
      "\u2007",
      "\u2008",
      "\u2009",
      "\u200A",
      "\u2028",
      "\u2029",
      "\u202F",
      "\u205F",
      "\u3000",
      "\uFEFF"
    ];
    var RELEASE_TYPES = [
      "major",
      "premajor",
      "minor",
      "preminor",
      "patch",
      "prepatch",
      "prerelease"
    ];
    module.exports = {
      MAX_LENGTH,
      MAX_SAFE_COMPONENT_LENGTH,
      MAX_SAFE_BUILD_LENGTH,
      MAX_SAFE_INTEGER,
      WHITESPACE_CHARACTERS,
      RELEASE_TYPES,
      SEMVER_SPEC_VERSION,
      FLAG_INCLUDE_PRERELEASE: 1,
      FLAG_LOOSE: 2
    };
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/debug.js
var require_debug = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/debug.js"(exports, module) {
    "use strict";
    var debug = typeof process === "object" && process.env && process.env.NODE_DEBUG && /\bsemver\b/i.test(process.env.NODE_DEBUG) ? (...args) => console.error("SEMVER", ...args) : () => {
    };
    module.exports = debug;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/re.js
var require_re = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/re.js"(exports, module) {
    "use strict";
    var {
      MAX_SAFE_COMPONENT_LENGTH,
      MAX_SAFE_BUILD_LENGTH,
      MAX_LENGTH
    } = require_constants();
    var debug = require_debug();
    exports = module.exports = {};
    var re = exports.re = [];
    var safeRe = exports.safeRe = [];
    var src = exports.src = [];
    var safeSrc = exports.safeSrc = [];
    var t = exports.t = {};
    var R = 0;
    var LETTERDASHNUMBER = "[a-zA-Z0-9-]";
    var safeRegexReplacements = [
      ["\\s", 1],
      ["\\d", MAX_LENGTH],
      [LETTERDASHNUMBER, MAX_SAFE_BUILD_LENGTH]
    ];
    var makeSafeRegex = (value) => {
      for (const [token, max] of safeRegexReplacements) {
        value = value.split(`${token}*`).join(`${token}{0,${max}}`).split(`${token}+`).join(`${token}{1,${max}}`);
      }
      return value;
    };
    var createToken = (name, value, isGlobal) => {
      const safe = makeSafeRegex(value);
      const index = R++;
      debug(name, index, value);
      t[name] = index;
      src[index] = value;
      safeSrc[index] = safe;
      re[index] = new RegExp(value, isGlobal ? "g" : void 0);
      safeRe[index] = new RegExp(safe, isGlobal ? "g" : void 0);
    };
    createToken("NUMERICIDENTIFIER", "0|[1-9]\\d*");
    createToken("NUMERICIDENTIFIERLOOSE", "\\d+");
    createToken("NONNUMERICIDENTIFIER", `\\d*[a-zA-Z-]${LETTERDASHNUMBER}*`);
    createToken("MAINVERSION", `(${src[t.NUMERICIDENTIFIER]})\\.(${src[t.NUMERICIDENTIFIER]})\\.(${src[t.NUMERICIDENTIFIER]})`);
    createToken("MAINVERSIONLOOSE", `(${src[t.NUMERICIDENTIFIERLOOSE]})\\.(${src[t.NUMERICIDENTIFIERLOOSE]})\\.(${src[t.NUMERICIDENTIFIERLOOSE]})`);
    createToken("PRERELEASEIDENTIFIER", `(?:${src[t.NONNUMERICIDENTIFIER]}|${src[t.NUMERICIDENTIFIER]})`);
    createToken("PRERELEASEIDENTIFIERLOOSE", `(?:${src[t.NONNUMERICIDENTIFIER]}|${src[t.NUMERICIDENTIFIERLOOSE]})`);
    createToken("PRERELEASE", `(?:-(${src[t.PRERELEASEIDENTIFIER]}(?:\\.${src[t.PRERELEASEIDENTIFIER]})*))`);
    createToken("PRERELEASELOOSE", `(?:-?(${src[t.PRERELEASEIDENTIFIERLOOSE]}(?:\\.${src[t.PRERELEASEIDENTIFIERLOOSE]})*))`);
    createToken("BUILDIDENTIFIER", `${LETTERDASHNUMBER}+`);
    createToken("BUILD", `(?:\\+(${src[t.BUILDIDENTIFIER]}(?:\\.${src[t.BUILDIDENTIFIER]})*))`);
    createToken("FULLPLAIN", `v?${src[t.MAINVERSION]}${src[t.PRERELEASE]}?${src[t.BUILD]}?`);
    createToken("FULL", `^${src[t.FULLPLAIN]}$`);
    createToken("LOOSEPLAIN", `[v=\\s]*${src[t.MAINVERSIONLOOSE]}${src[t.PRERELEASELOOSE]}?${src[t.BUILD]}?`);
    createToken("LOOSE", `^${src[t.LOOSEPLAIN]}$`);
    createToken("GTLT", "((?:<|>)?=?)");
    createToken("XRANGEIDENTIFIERLOOSE", `${src[t.NUMERICIDENTIFIERLOOSE]}|x|X|\\*`);
    createToken("XRANGEIDENTIFIER", `${src[t.NUMERICIDENTIFIER]}|x|X|\\*`);
    createToken("XRANGEPLAIN", `[v=\\s]*(${src[t.XRANGEIDENTIFIER]})(?:\\.(${src[t.XRANGEIDENTIFIER]})(?:\\.(${src[t.XRANGEIDENTIFIER]})(?:${src[t.PRERELEASE]})?${src[t.BUILD]}?)?)?`);
    createToken("XRANGEPLAINLOOSE", `[v=\\s]*(${src[t.XRANGEIDENTIFIERLOOSE]})(?:\\.(${src[t.XRANGEIDENTIFIERLOOSE]})(?:\\.(${src[t.XRANGEIDENTIFIERLOOSE]})(?:${src[t.PRERELEASELOOSE]})?${src[t.BUILD]}?)?)?`);
    createToken("XRANGE", `^${src[t.GTLT]}\\s*${src[t.XRANGEPLAIN]}$`);
    createToken("XRANGELOOSE", `^${src[t.GTLT]}\\s*${src[t.XRANGEPLAINLOOSE]}$`);
    createToken("COERCEPLAIN", `${"(^|[^\\d])(\\d{1,"}${MAX_SAFE_COMPONENT_LENGTH}})(?:\\.(\\d{1,${MAX_SAFE_COMPONENT_LENGTH}}))?(?:\\.(\\d{1,${MAX_SAFE_COMPONENT_LENGTH}}))?`);
    createToken("COERCE", `${src[t.COERCEPLAIN]}(?:$|[^\\d])`);
    createToken("COERCEFULL", src[t.COERCEPLAIN] + `(?:${src[t.PRERELEASE]})?(?:${src[t.BUILD]})?(?:$|[^\\d])`);
    createToken("COERCERTL", src[t.COERCE], true);
    createToken("COERCERTLFULL", src[t.COERCEFULL], true);
    createToken("LONETILDE", "(?:~>?)");
    createToken("TILDETRIM", `(\\s*)${src[t.LONETILDE]}\\s+`, true);
    exports.tildeTrimReplace = "$1~";
    createToken("TILDE", `^${src[t.LONETILDE]}${src[t.XRANGEPLAIN]}$`);
    createToken("TILDELOOSE", `^${src[t.LONETILDE]}${src[t.XRANGEPLAINLOOSE]}$`);
    createToken("LONECARET", "(?:\\^)");
    createToken("CARETTRIM", `(\\s*)${src[t.LONECARET]}\\s+`, true);
    exports.caretTrimReplace = "$1^";
    createToken("CARET", `^${src[t.LONECARET]}${src[t.XRANGEPLAIN]}$`);
    createToken("CARETLOOSE", `^${src[t.LONECARET]}${src[t.XRANGEPLAINLOOSE]}$`);
    createToken("COMPARATORLOOSE", `^${src[t.GTLT]}\\s*(${src[t.LOOSEPLAIN]})$|^$`);
    createToken("COMPARATOR", `^${src[t.GTLT]}\\s*(${src[t.FULLPLAIN]})$|^$`);
    createToken("COMPARATORTRIM", `(\\s*)${src[t.GTLT]}\\s*(${src[t.LOOSEPLAIN]}|${src[t.XRANGEPLAIN]})`, true);
    exports.comparatorTrimReplace = "$1$2$3";
    createToken("HYPHENRANGE", `^\\s*(${src[t.XRANGEPLAIN]})\\s+-\\s+(${src[t.XRANGEPLAIN]})\\s*$`);
    createToken("HYPHENRANGELOOSE", `^\\s*(${src[t.XRANGEPLAINLOOSE]})\\s+-\\s+(${src[t.XRANGEPLAINLOOSE]})\\s*$`);
    createToken("STAR", "(<|>)?=?\\s*\\*");
    createToken("GTE0", "^\\s*>=\\s*0\\.0\\.0\\s*$");
    createToken("GTE0PRE", "^\\s*>=\\s*0\\.0\\.0-0\\s*$");
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/parse-options.js
var require_parse_options = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/parse-options.js"(exports, module) {
    "use strict";
    var looseOption = Object.freeze({ loose: true });
    var emptyOpts = Object.freeze({});
    var parseOptions = (options) => {
      if (!options) {
        return emptyOpts;
      }
      if (typeof options !== "object") {
        return looseOption;
      }
      return options;
    };
    module.exports = parseOptions;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/identifiers.js
var require_identifiers = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/identifiers.js"(exports, module) {
    "use strict";
    var numeric = /^[0-9]+$/;
    var compareIdentifiers = (a, b) => {
      if (typeof a === "number" && typeof b === "number") {
        return a === b ? 0 : a < b ? -1 : 1;
      }
      const anum = numeric.test(a);
      const bnum = numeric.test(b);
      if (anum && bnum) {
        a = +a;
        b = +b;
      }
      return a === b ? 0 : anum && !bnum ? -1 : bnum && !anum ? 1 : a < b ? -1 : 1;
    };
    var rcompareIdentifiers = (a, b) => compareIdentifiers(b, a);
    module.exports = {
      compareIdentifiers,
      rcompareIdentifiers
    };
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/classes/semver.js
var require_semver = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/classes/semver.js"(exports, module) {
    "use strict";
    var debug = require_debug();
    var { MAX_LENGTH, MAX_SAFE_INTEGER } = require_constants();
    var { safeRe: re, t } = require_re();
    var parseOptions = require_parse_options();
    var { compareIdentifiers } = require_identifiers();
    var isPrereleaseIdentifier = (prerelease, identifier) => {
      const identifiers = identifier.split(".");
      if (identifiers.length > prerelease.length) {
        return false;
      }
      for (let i = 0; i < identifiers.length; i++) {
        if (compareIdentifiers(prerelease[i], identifiers[i]) !== 0) {
          return false;
        }
      }
      return true;
    };
    var SemVer = class _SemVer {
      constructor(version, options) {
        options = parseOptions(options);
        if (version instanceof _SemVer) {
          if (version.loose === !!options.loose && version.includePrerelease === !!options.includePrerelease) {
            return version;
          } else {
            version = version.version;
          }
        } else if (typeof version !== "string") {
          throw new TypeError(`Invalid version. Must be a string. Got type "${typeof version}".`);
        }
        if (version.length > MAX_LENGTH) {
          throw new TypeError(
            `version is longer than ${MAX_LENGTH} characters`
          );
        }
        debug("SemVer", version, options);
        this.options = options;
        this.loose = !!options.loose;
        this.includePrerelease = !!options.includePrerelease;
        const m = version.trim().match(options.loose ? re[t.LOOSE] : re[t.FULL]);
        if (!m) {
          throw new TypeError(`Invalid Version: ${version}`);
        }
        this.raw = version;
        this.major = +m[1];
        this.minor = +m[2];
        this.patch = +m[3];
        if (this.major > MAX_SAFE_INTEGER || this.major < 0) {
          throw new TypeError("Invalid major version");
        }
        if (this.minor > MAX_SAFE_INTEGER || this.minor < 0) {
          throw new TypeError("Invalid minor version");
        }
        if (this.patch > MAX_SAFE_INTEGER || this.patch < 0) {
          throw new TypeError("Invalid patch version");
        }
        if (!m[4]) {
          this.prerelease = [];
        } else {
          this.prerelease = m[4].split(".").map((id) => {
            if (/^[0-9]+$/.test(id)) {
              const num = +id;
              if (num >= 0 && num < MAX_SAFE_INTEGER) {
                return num;
              }
            }
            return id;
          });
        }
        this.build = m[5] ? m[5].split(".") : [];
        this.format();
      }
      format() {
        this.version = `${this.major}.${this.minor}.${this.patch}`;
        if (this.prerelease.length) {
          this.version += `-${this.prerelease.join(".")}`;
        }
        return this.version;
      }
      toString() {
        return this.version;
      }
      compare(other) {
        debug("SemVer.compare", this.version, this.options, other);
        if (!(other instanceof _SemVer)) {
          if (typeof other === "string" && other === this.version) {
            return 0;
          }
          other = new _SemVer(other, this.options);
        }
        if (other.version === this.version) {
          return 0;
        }
        return this.compareMain(other) || this.comparePre(other);
      }
      compareMain(other) {
        if (!(other instanceof _SemVer)) {
          other = new _SemVer(other, this.options);
        }
        if (this.major < other.major) {
          return -1;
        }
        if (this.major > other.major) {
          return 1;
        }
        if (this.minor < other.minor) {
          return -1;
        }
        if (this.minor > other.minor) {
          return 1;
        }
        if (this.patch < other.patch) {
          return -1;
        }
        if (this.patch > other.patch) {
          return 1;
        }
        return 0;
      }
      comparePre(other) {
        if (!(other instanceof _SemVer)) {
          other = new _SemVer(other, this.options);
        }
        if (this.prerelease.length && !other.prerelease.length) {
          return -1;
        } else if (!this.prerelease.length && other.prerelease.length) {
          return 1;
        } else if (!this.prerelease.length && !other.prerelease.length) {
          return 0;
        }
        let i = 0;
        do {
          const a = this.prerelease[i];
          const b = other.prerelease[i];
          debug("prerelease compare", i, a, b);
          if (a === void 0 && b === void 0) {
            return 0;
          } else if (b === void 0) {
            return 1;
          } else if (a === void 0) {
            return -1;
          } else if (a === b) {
            continue;
          } else {
            return compareIdentifiers(a, b);
          }
        } while (++i);
      }
      compareBuild(other) {
        if (!(other instanceof _SemVer)) {
          other = new _SemVer(other, this.options);
        }
        let i = 0;
        do {
          const a = this.build[i];
          const b = other.build[i];
          debug("build compare", i, a, b);
          if (a === void 0 && b === void 0) {
            return 0;
          } else if (b === void 0) {
            return 1;
          } else if (a === void 0) {
            return -1;
          } else if (a === b) {
            continue;
          } else {
            return compareIdentifiers(a, b);
          }
        } while (++i);
      }
      // preminor will bump the version up to the next minor release, and immediately
      // down to pre-release. premajor and prepatch work the same way.
      inc(release, identifier, identifierBase) {
        if (release.startsWith("pre")) {
          if (!identifier && identifierBase === false) {
            throw new Error("invalid increment argument: identifier is empty");
          }
          if (identifier) {
            const match = `-${identifier}`.match(this.options.loose ? re[t.PRERELEASELOOSE] : re[t.PRERELEASE]);
            if (!match || match[1] !== identifier) {
              throw new Error(`invalid identifier: ${identifier}`);
            }
          }
        }
        switch (release) {
          case "premajor":
            this.prerelease.length = 0;
            this.patch = 0;
            this.minor = 0;
            this.major++;
            this.inc("pre", identifier, identifierBase);
            break;
          case "preminor":
            this.prerelease.length = 0;
            this.patch = 0;
            this.minor++;
            this.inc("pre", identifier, identifierBase);
            break;
          case "prepatch":
            this.prerelease.length = 0;
            this.inc("patch", identifier, identifierBase);
            this.inc("pre", identifier, identifierBase);
            break;
          // If the input is a non-prerelease version, this acts the same as
          // prepatch.
          case "prerelease":
            if (this.prerelease.length === 0) {
              this.inc("patch", identifier, identifierBase);
            }
            this.inc("pre", identifier, identifierBase);
            break;
          case "release":
            if (this.prerelease.length === 0) {
              throw new Error(`version ${this.raw} is not a prerelease`);
            }
            this.prerelease.length = 0;
            break;
          case "major":
            if (this.minor !== 0 || this.patch !== 0 || this.prerelease.length === 0) {
              this.major++;
            }
            this.minor = 0;
            this.patch = 0;
            this.prerelease = [];
            break;
          case "minor":
            if (this.patch !== 0 || this.prerelease.length === 0) {
              this.minor++;
            }
            this.patch = 0;
            this.prerelease = [];
            break;
          case "patch":
            if (this.prerelease.length === 0) {
              this.patch++;
            }
            this.prerelease = [];
            break;
          // This probably shouldn't be used publicly.
          // 1.0.0 'pre' would become 1.0.0-0 which is the wrong direction.
          case "pre": {
            const base = Number(identifierBase) ? 1 : 0;
            if (this.prerelease.length === 0) {
              this.prerelease = [base];
            } else {
              let i = this.prerelease.length;
              while (--i >= 0) {
                if (typeof this.prerelease[i] === "number") {
                  this.prerelease[i]++;
                  i = -2;
                }
              }
              if (i === -1) {
                if (identifier === this.prerelease.join(".") && identifierBase === false) {
                  throw new Error("invalid increment argument: identifier already exists");
                }
                this.prerelease.push(base);
              }
            }
            if (identifier) {
              let prerelease = [identifier, base];
              if (identifierBase === false) {
                prerelease = [identifier];
              }
              if (isPrereleaseIdentifier(this.prerelease, identifier)) {
                const prereleaseBase = this.prerelease[identifier.split(".").length];
                if (isNaN(prereleaseBase)) {
                  this.prerelease = prerelease;
                }
              } else {
                this.prerelease = prerelease;
              }
            }
            break;
          }
          default:
            throw new Error(`invalid increment argument: ${release}`);
        }
        this.raw = this.format();
        if (this.build.length) {
          this.raw += `+${this.build.join(".")}`;
        }
        return this;
      }
    };
    module.exports = SemVer;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/parse.js
var require_parse = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/parse.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var parse = (version, options, throwErrors = false) => {
      if (version instanceof SemVer) {
        return version;
      }
      try {
        return new SemVer(version, options);
      } catch (er) {
        if (!throwErrors) {
          return null;
        }
        throw er;
      }
    };
    module.exports = parse;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/valid.js
var require_valid = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/valid.js"(exports, module) {
    "use strict";
    var parse = require_parse();
    var valid = (version, options) => {
      const v = parse(version, options);
      return v ? v.version : null;
    };
    module.exports = valid;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/clean.js
var require_clean = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/clean.js"(exports, module) {
    "use strict";
    var parse = require_parse();
    var clean = (version, options) => {
      const s = parse(version.trim().replace(/^[=v]+/, ""), options);
      return s ? s.version : null;
    };
    module.exports = clean;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/inc.js
var require_inc = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/inc.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var inc = (version, release, options, identifier, identifierBase) => {
      if (typeof options === "string") {
        identifierBase = identifier;
        identifier = options;
        options = void 0;
      }
      try {
        return new SemVer(
          version instanceof SemVer ? version.version : version,
          options
        ).inc(release, identifier, identifierBase).version;
      } catch (er) {
        return null;
      }
    };
    module.exports = inc;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/diff.js
var require_diff = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/diff.js"(exports, module) {
    "use strict";
    var parse = require_parse();
    var diff = (version1, version2) => {
      const v1 = parse(version1, null, true);
      const v2 = parse(version2, null, true);
      const comparison = v1.compare(v2);
      if (comparison === 0) {
        return null;
      }
      const v1Higher = comparison > 0;
      const highVersion = v1Higher ? v1 : v2;
      const lowVersion = v1Higher ? v2 : v1;
      const highHasPre = !!highVersion.prerelease.length;
      const lowHasPre = !!lowVersion.prerelease.length;
      if (lowHasPre && !highHasPre) {
        if (!lowVersion.patch && !lowVersion.minor) {
          return "major";
        }
        if (lowVersion.compareMain(highVersion) === 0) {
          if (lowVersion.minor && !lowVersion.patch) {
            return "minor";
          }
          return "patch";
        }
      }
      const prefix = highHasPre ? "pre" : "";
      if (v1.major !== v2.major) {
        return prefix + "major";
      }
      if (v1.minor !== v2.minor) {
        return prefix + "minor";
      }
      if (v1.patch !== v2.patch) {
        return prefix + "patch";
      }
      return "prerelease";
    };
    module.exports = diff;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/major.js
var require_major = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/major.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var major = (a, loose) => new SemVer(a, loose).major;
    module.exports = major;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/minor.js
var require_minor = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/minor.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var minor = (a, loose) => new SemVer(a, loose).minor;
    module.exports = minor;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/patch.js
var require_patch = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/patch.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var patch = (a, loose) => new SemVer(a, loose).patch;
    module.exports = patch;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/prerelease.js
var require_prerelease = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/prerelease.js"(exports, module) {
    "use strict";
    var parse = require_parse();
    var prerelease = (version, options) => {
      const parsed = parse(version, options);
      return parsed && parsed.prerelease.length ? parsed.prerelease : null;
    };
    module.exports = prerelease;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/compare.js
var require_compare = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/compare.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var compare = (a, b, loose) => new SemVer(a, loose).compare(new SemVer(b, loose));
    module.exports = compare;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/rcompare.js
var require_rcompare = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/rcompare.js"(exports, module) {
    "use strict";
    var compare = require_compare();
    var rcompare = (a, b, loose) => compare(b, a, loose);
    module.exports = rcompare;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/compare-loose.js
var require_compare_loose = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/compare-loose.js"(exports, module) {
    "use strict";
    var compare = require_compare();
    var compareLoose = (a, b) => compare(a, b, true);
    module.exports = compareLoose;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/compare-build.js
var require_compare_build = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/compare-build.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var compareBuild = (a, b, loose) => {
      const versionA = new SemVer(a, loose);
      const versionB = new SemVer(b, loose);
      return versionA.compare(versionB) || versionA.compareBuild(versionB);
    };
    module.exports = compareBuild;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/sort.js
var require_sort = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/sort.js"(exports, module) {
    "use strict";
    var compareBuild = require_compare_build();
    var sort = (list, loose) => list.sort((a, b) => compareBuild(a, b, loose));
    module.exports = sort;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/rsort.js
var require_rsort = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/rsort.js"(exports, module) {
    "use strict";
    var compareBuild = require_compare_build();
    var rsort = (list, loose) => list.sort((a, b) => compareBuild(b, a, loose));
    module.exports = rsort;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/gt.js
var require_gt = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/gt.js"(exports, module) {
    "use strict";
    var compare = require_compare();
    var gt = (a, b, loose) => compare(a, b, loose) > 0;
    module.exports = gt;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/lt.js
var require_lt = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/lt.js"(exports, module) {
    "use strict";
    var compare = require_compare();
    var lt = (a, b, loose) => compare(a, b, loose) < 0;
    module.exports = lt;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/eq.js
var require_eq = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/eq.js"(exports, module) {
    "use strict";
    var compare = require_compare();
    var eq = (a, b, loose) => compare(a, b, loose) === 0;
    module.exports = eq;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/neq.js
var require_neq = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/neq.js"(exports, module) {
    "use strict";
    var compare = require_compare();
    var neq = (a, b, loose) => compare(a, b, loose) !== 0;
    module.exports = neq;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/gte.js
var require_gte = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/gte.js"(exports, module) {
    "use strict";
    var compare = require_compare();
    var gte = (a, b, loose) => compare(a, b, loose) >= 0;
    module.exports = gte;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/lte.js
var require_lte = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/lte.js"(exports, module) {
    "use strict";
    var compare = require_compare();
    var lte = (a, b, loose) => compare(a, b, loose) <= 0;
    module.exports = lte;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/cmp.js
var require_cmp = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/cmp.js"(exports, module) {
    "use strict";
    var eq = require_eq();
    var neq = require_neq();
    var gt = require_gt();
    var gte = require_gte();
    var lt = require_lt();
    var lte = require_lte();
    var cmp = (a, op, b, loose) => {
      switch (op) {
        case "===":
          if (typeof a === "object") {
            a = a.version;
          }
          if (typeof b === "object") {
            b = b.version;
          }
          return a === b;
        case "!==":
          if (typeof a === "object") {
            a = a.version;
          }
          if (typeof b === "object") {
            b = b.version;
          }
          return a !== b;
        case "":
        case "=":
        case "==":
          return eq(a, b, loose);
        case "!=":
          return neq(a, b, loose);
        case ">":
          return gt(a, b, loose);
        case ">=":
          return gte(a, b, loose);
        case "<":
          return lt(a, b, loose);
        case "<=":
          return lte(a, b, loose);
        default:
          throw new TypeError(`Invalid operator: ${op}`);
      }
    };
    module.exports = cmp;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/coerce.js
var require_coerce = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/coerce.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var parse = require_parse();
    var { safeRe: re, t } = require_re();
    var coerce = (version, options) => {
      if (version instanceof SemVer) {
        return version;
      }
      if (typeof version === "number") {
        version = String(version);
      }
      if (typeof version !== "string") {
        return null;
      }
      options = options || {};
      let match = null;
      if (!options.rtl) {
        match = version.match(options.includePrerelease ? re[t.COERCEFULL] : re[t.COERCE]);
      } else {
        const coerceRtlRegex = options.includePrerelease ? re[t.COERCERTLFULL] : re[t.COERCERTL];
        let next;
        while ((next = coerceRtlRegex.exec(version)) && (!match || match.index + match[0].length !== version.length)) {
          if (!match || next.index + next[0].length !== match.index + match[0].length) {
            match = next;
          }
          coerceRtlRegex.lastIndex = next.index + next[1].length + next[2].length;
        }
        coerceRtlRegex.lastIndex = -1;
      }
      if (match === null) {
        return null;
      }
      const major = match[2];
      const minor = match[3] || "0";
      const patch = match[4] || "0";
      const prerelease = options.includePrerelease && match[5] ? `-${match[5]}` : "";
      const build = options.includePrerelease && match[6] ? `+${match[6]}` : "";
      return parse(`${major}.${minor}.${patch}${prerelease}${build}`, options);
    };
    module.exports = coerce;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/truncate.js
var require_truncate = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/truncate.js"(exports, module) {
    "use strict";
    var parse = require_parse();
    var constants = require_constants();
    var SemVer = require_semver();
    var truncate = (version, truncation, options) => {
      if (!constants.RELEASE_TYPES.includes(truncation)) {
        return null;
      }
      const clonedVersion = cloneInputVersion(version, options);
      return clonedVersion && doTruncation(clonedVersion, truncation);
    };
    var cloneInputVersion = (version, options) => {
      const versionStringToParse = version instanceof SemVer ? version.version : version;
      return parse(versionStringToParse, options);
    };
    var doTruncation = (version, truncation) => {
      if (isPrerelease(truncation)) {
        return version.version;
      }
      version.prerelease = [];
      switch (truncation) {
        case "major":
          version.minor = 0;
          version.patch = 0;
          break;
        case "minor":
          version.patch = 0;
          break;
      }
      return version.format();
    };
    var isPrerelease = (type) => {
      return type.startsWith("pre");
    };
    module.exports = truncate;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/lrucache.js
var require_lrucache = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/lrucache.js"(exports, module) {
    "use strict";
    var LRUCache = class {
      constructor() {
        this.max = 1e3;
        this.map = /* @__PURE__ */ new Map();
      }
      get(key) {
        const value = this.map.get(key);
        if (value === void 0) {
          return void 0;
        } else {
          this.map.delete(key);
          this.map.set(key, value);
          return value;
        }
      }
      delete(key) {
        return this.map.delete(key);
      }
      set(key, value) {
        const deleted = this.delete(key);
        if (!deleted && value !== void 0) {
          if (this.map.size >= this.max) {
            const firstKey = this.map.keys().next().value;
            this.delete(firstKey);
          }
          this.map.set(key, value);
        }
        return this;
      }
    };
    module.exports = LRUCache;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/trim-comparator-whitespace.js
var require_trim_comparator_whitespace = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/internal/trim-comparator-whitespace.js"(exports, module) {
    "use strict";
    var {
      MAX_LENGTH,
      MAX_SAFE_BUILD_LENGTH,
      WHITESPACE_CHARACTERS
    } = require_constants();
    var whitespace = new Uint8Array(65536);
    for (const char of WHITESPACE_CHARACTERS) {
      whitespace[char.charCodeAt(0)] = 1;
    }
    var isWhitespace = (char) => char !== void 0 && whitespace[char.charCodeAt(0)] === 1;
    var isVersionPrefix = (char) => char === "v" || char === "=" || isWhitespace(char);
    var isDigit = (char) => char !== void 0 && char >= "0" && char <= "9";
    var isLetter = (char) => char !== void 0 && (char >= "a" && char <= "z" || char >= "A" && char <= "Z");
    var isIdentifierCharacter = (char) => isDigit(char) || isLetter(char) || char === "-";
    var isVersionStart = (char) => isDigit(char) || char === "x" || char === "X" || char === "*";
    var findDigitsEndIndex = (range, start, limit, digitRuns) => {
      if (!isDigit(range[start])) {
        return start;
      }
      if (start >= digitRuns.start && start < digitRuns.end) {
        return Math.min(start + limit, digitRuns.end);
      }
      if (start >= digitRuns.previousStart && start < digitRuns.previousEnd) {
        return Math.min(start + limit, digitRuns.previousEnd);
      }
      let end = start + 1;
      while (isDigit(range[end])) {
        end++;
      }
      digitRuns.previousStart = digitRuns.start;
      digitRuns.previousEnd = digitRuns.end;
      digitRuns.start = start;
      digitRuns.end = end;
      return Math.min(start + limit, end);
    };
    var findVersionNumberEndIndex = (range, start, loose, digitRuns) => {
      if (!loose && range[start] === "0") {
        return start + 1;
      }
      return findDigitsEndIndex(range, start, loose ? MAX_LENGTH : MAX_LENGTH + 1, digitRuns);
    };
    var findPrereleaseIdentifierEndIndex = (range, start, loose, digitRuns) => {
      const digitsEnd = findDigitsEndIndex(range, start, MAX_LENGTH, digitRuns);
      if (isLetter(range[digitsEnd]) || range[digitsEnd] === "-") {
        let end = digitsEnd + 1;
        const limit = end + MAX_SAFE_BUILD_LENGTH;
        while (end < limit && isIdentifierCharacter(range[end])) {
          end++;
        }
        return end;
      }
      return findVersionNumberEndIndex(range, start, loose, digitRuns);
    };
    var findPrereleaseEndIndex = (range, start, loose, digitRuns) => {
      const hyphen = range[start] === "-";
      if (!loose && !hyphen) {
        return start;
      }
      const identifierStart = start + (hyphen ? 1 : 0);
      let end = findPrereleaseIdentifierEndIndex(range, identifierStart, loose, digitRuns);
      if (end === identifierStart) {
        if (!loose || !hyphen) {
          return start;
        }
        end = findPrereleaseIdentifierEndIndex(range, start, loose, digitRuns);
      }
      while (range[end] === ".") {
        const next = findPrereleaseIdentifierEndIndex(range, end + 1, loose, digitRuns);
        if (next === end + 1) {
          break;
        }
        end = next;
      }
      return end;
    };
    var findBuildIdentifierEndIndex = (range, start) => {
      let end = start;
      while (end - start < MAX_SAFE_BUILD_LENGTH && isIdentifierCharacter(range[end])) {
        end++;
      }
      return end;
    };
    var findBuildEndIndex = (range, start) => {
      if (range[start] !== "+") {
        return start;
      }
      let end = findBuildIdentifierEndIndex(range, start + 1);
      if (end === start + 1) {
        return start;
      }
      while (range[end] === ".") {
        const next = findBuildIdentifierEndIndex(range, end + 1);
        if (next === end + 1) {
          break;
        }
        end = next;
      }
      return end;
    };
    var findLooseFullVersionEndIndex = (range, start, digitRuns) => {
      let end = start;
      for (let component = 0; component < 3; component++) {
        const next = findVersionNumberEndIndex(range, end, true, digitRuns);
        if (next === end) {
          return start;
        }
        end = next;
        if (component < 2) {
          if (range[end] !== ".") {
            return start;
          }
          end++;
        }
      }
      const prereleaseEnd = findPrereleaseEndIndex(range, end, true, digitRuns);
      return findBuildEndIndex(range, prereleaseEnd);
    };
    var findPartialVersionComponentEndIndex = (range, start, digitRuns) => {
      if (isDigit(range[start])) {
        return findVersionNumberEndIndex(range, start, false, digitRuns);
      }
      return isVersionStart(range[start]) ? start + 1 : start;
    };
    var findPartialVersionEndIndex = (range, start, digitRuns) => {
      let end = findPartialVersionComponentEndIndex(range, start, digitRuns);
      for (let component = 0; component < 2; component++) {
        if (range[end] !== ".") {
          return end;
        }
        const next = findPartialVersionComponentEndIndex(range, end + 1, digitRuns);
        if (next === end + 1) {
          return end;
        }
        end = next;
      }
      const prereleaseEnd = findPrereleaseEndIndex(range, end, false, digitRuns);
      return findBuildEndIndex(range, prereleaseEnd);
    };
    var findVersionEndIndex = (range, start, digitRuns) => {
      const fullVersionEnd = findLooseFullVersionEndIndex(range, start, digitRuns);
      return fullVersionEnd !== start ? fullVersionEnd : findPartialVersionEndIndex(range, start, digitRuns);
    };
    var findRemovableWhitespaceIndex = (range, matchStart) => {
      let position = matchStart;
      if (isWhitespace(range[position])) {
        position++;
      }
      if (range[position] === "<" || range[position] === ">") {
        position++;
      }
      if (range[position] === "=") {
        position++;
      }
      return isWhitespace(range[position]) ? position : -1;
    };
    var trimComparatorWhitespace = (range) => {
      let result = "";
      let copyFrom = 0;
      let cursor = 0;
      const digitRuns = { start: -1, end: -1, previousStart: -1, previousEnd: -1 };
      while (cursor < range.length) {
        const matchStart = cursor;
        if (range[cursor] === "<" || range[cursor] === ">") {
          cursor++;
        } else if (!isVersionPrefix(range[cursor]) && !isVersionStart(range[cursor])) {
          cursor++;
          continue;
        }
        while (cursor < range.length && isVersionPrefix(range[cursor])) {
          cursor++;
        }
        if (!isVersionStart(range[cursor])) {
          continue;
        }
        const whitespacePosition = findRemovableWhitespaceIndex(range, matchStart);
        if (whitespacePosition !== -1) {
          result += range.slice(copyFrom, whitespacePosition);
          copyFrom = whitespacePosition + 1;
        }
        cursor = findVersionEndIndex(range, cursor, digitRuns);
      }
      return result + range.slice(copyFrom);
    };
    module.exports = trimComparatorWhitespace;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/classes/range.js
var require_range = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/classes/range.js"(exports, module) {
    "use strict";
    var SPACE_CHARACTERS = /\s+/g;
    var Range = class _Range {
      constructor(range, options) {
        options = parseOptions(options);
        if (range instanceof _Range) {
          if (range.loose === !!options.loose && range.includePrerelease === !!options.includePrerelease) {
            return range;
          } else {
            return new _Range(range.raw, options);
          }
        }
        if (range instanceof Comparator) {
          this.raw = range.value;
          this.set = [[range]];
          this.formatted = void 0;
          return this;
        }
        this.options = options;
        this.loose = !!options.loose;
        this.includePrerelease = !!options.includePrerelease;
        this.raw = range.trim().replace(SPACE_CHARACTERS, " ");
        this.set = this.raw.split("||").map((r) => this.parseRange(r.trim())).filter((c) => c.length);
        if (!this.set.length) {
          throw new TypeError(`Invalid SemVer Range: ${this.raw}`);
        }
        if (this.set.length > 1) {
          const first = this.set[0];
          this.set = this.set.filter((c) => !isNullSet(c[0]));
          if (this.set.length === 0) {
            this.set = [first];
          } else if (this.set.length > 1) {
            for (const c of this.set) {
              if (c.length === 1 && isAny(c[0])) {
                this.set = [c];
                break;
              }
            }
          }
        }
        this.formatted = void 0;
      }
      get range() {
        if (this.formatted === void 0) {
          this.formatted = "";
          for (let i = 0; i < this.set.length; i++) {
            if (i > 0) {
              this.formatted += "||";
            }
            const comps = this.set[i];
            for (let k = 0; k < comps.length; k++) {
              if (k > 0) {
                this.formatted += " ";
              }
              this.formatted += comps[k].toString().trim();
            }
          }
        }
        return this.formatted;
      }
      format() {
        return this.range;
      }
      toString() {
        return this.range;
      }
      parseRange(range) {
        range = range.replace(BUILDSTRIPRE, "");
        const memoOpts = (this.options.includePrerelease && FLAG_INCLUDE_PRERELEASE) | (this.options.loose && FLAG_LOOSE);
        const memoKey = memoOpts + ":" + range;
        const cached = cache.get(memoKey);
        if (cached) {
          return cached;
        }
        const loose = this.options.loose;
        const hr = loose ? re[t.HYPHENRANGELOOSE] : re[t.HYPHENRANGE];
        range = range.replace(hr, hyphenReplace(this.options.includePrerelease));
        debug("hyphen replace", range);
        range = trimComparatorWhitespace(range);
        debug("comparator trim", range);
        range = range.replace(re[t.TILDETRIM], tildeTrimReplace);
        debug("tilde trim", range);
        range = range.replace(re[t.CARETTRIM], caretTrimReplace);
        debug("caret trim", range);
        let rangeList = range.split(" ").map((comp) => parseComparator(comp, this.options)).join(" ").split(/\s+/).map((comp) => replaceGTE0(comp, this.options));
        if (loose) {
          rangeList = rangeList.filter((comp) => {
            debug("loose invalid filter", comp, this.options);
            return !!comp.match(re[t.COMPARATORLOOSE]);
          });
        }
        debug("range list", rangeList);
        const rangeMap = /* @__PURE__ */ new Map();
        const comparators = rangeList.map((comp) => new Comparator(comp, this.options));
        for (const comp of comparators) {
          if (isNullSet(comp)) {
            return [comp];
          }
          rangeMap.set(comp.value, comp);
        }
        if (rangeMap.size > 1 && rangeMap.has("")) {
          rangeMap.delete("");
        }
        const result = [...rangeMap.values()];
        cache.set(memoKey, result);
        return result;
      }
      intersects(range, options) {
        if (!(range instanceof _Range)) {
          throw new TypeError("a Range is required");
        }
        return this.set.some((thisComparators) => {
          return isSatisfiable(thisComparators, options) && range.set.some((rangeComparators) => {
            return isSatisfiable(rangeComparators, options) && thisComparators.every((thisComparator) => {
              return rangeComparators.every((rangeComparator) => {
                return thisComparator.intersects(rangeComparator, options);
              });
            });
          });
        });
      }
      // if ANY of the sets match ALL of its comparators, then pass
      test(version) {
        if (!version) {
          return false;
        }
        if (typeof version === "string") {
          try {
            version = new SemVer(version, this.options);
          } catch (er) {
            return false;
          }
        }
        for (let i = 0; i < this.set.length; i++) {
          if (testSet(this.set[i], version, this.options)) {
            return true;
          }
        }
        return false;
      }
    };
    module.exports = Range;
    var LRU = require_lrucache();
    var cache = new LRU();
    var parseOptions = require_parse_options();
    var Comparator = require_comparator();
    var debug = require_debug();
    var SemVer = require_semver();
    var trimComparatorWhitespace = require_trim_comparator_whitespace();
    var {
      safeRe: re,
      src,
      t,
      tildeTrimReplace,
      caretTrimReplace
    } = require_re();
    var { FLAG_INCLUDE_PRERELEASE, FLAG_LOOSE } = require_constants();
    var BUILDSTRIPRE = new RegExp(src[t.BUILD], "g");
    var isNullSet = (c) => c.value === "<0.0.0-0";
    var isAny = (c) => c.value === "";
    var isSatisfiable = (comparators, options) => {
      let result = true;
      const remainingComparators = comparators.slice();
      let testComparator = remainingComparators.pop();
      while (result && remainingComparators.length) {
        result = remainingComparators.every((otherComparator) => {
          return testComparator.intersects(otherComparator, options);
        });
        testComparator = remainingComparators.pop();
      }
      return result;
    };
    var parseComparator = (comp, options) => {
      comp = comp.replace(re[t.BUILD], "");
      debug("comp", comp, options);
      comp = replaceCarets(comp, options);
      debug("caret", comp);
      comp = replaceTildes(comp, options);
      debug("tildes", comp);
      comp = replaceXRanges(comp, options);
      debug("xrange", comp);
      comp = replaceStars(comp, options);
      debug("stars", comp);
      return comp;
    };
    var isX = (id) => !id || id.toLowerCase() === "x" || id === "*";
    var invalidXRangeOrder = (M, m, p) => isX(M) && !isX(m) || isX(m) && p && !isX(p);
    var replaceTildes = (comp, options) => {
      return comp.trim().split(/\s+/).map((c) => replaceTilde(c, options)).join(" ");
    };
    var replaceTilde = (comp, options) => {
      const r = options.loose ? re[t.TILDELOOSE] : re[t.TILDE];
      const z = options.includePrerelease ? "-0" : "";
      return comp.replace(r, (_, M, m, p, pr) => {
        debug("tilde", comp, _, M, m, p, pr);
        let ret;
        if (isX(M)) {
          ret = "";
        } else if (isX(m)) {
          ret = `>=${M}.0.0${z} <${+M + 1}.0.0-0`;
        } else if (isX(p)) {
          ret = `>=${M}.${m}.0${z} <${M}.${+m + 1}.0-0`;
        } else if (pr) {
          debug("replaceTilde pr", pr);
          ret = `>=${M}.${m}.${p}-${pr} <${M}.${+m + 1}.0-0`;
        } else {
          ret = `>=${M}.${m}.${p} <${M}.${+m + 1}.0-0`;
        }
        debug("tilde return", ret);
        return ret;
      });
    };
    var replaceCarets = (comp, options) => {
      return comp.trim().split(/\s+/).map((c) => replaceCaret(c, options)).join(" ");
    };
    var replaceCaret = (comp, options) => {
      debug("caret", comp, options);
      const r = options.loose ? re[t.CARETLOOSE] : re[t.CARET];
      const z = options.includePrerelease ? "-0" : "";
      return comp.replace(r, (_, M, m, p, pr) => {
        debug("caret", comp, _, M, m, p, pr);
        let ret;
        if (isX(M)) {
          ret = "";
        } else if (isX(m)) {
          ret = `>=${M}.0.0${z} <${+M + 1}.0.0-0`;
        } else if (isX(p)) {
          if (M === "0") {
            ret = `>=${M}.${m}.0${z} <${M}.${+m + 1}.0-0`;
          } else {
            ret = `>=${M}.${m}.0${z} <${+M + 1}.0.0-0`;
          }
        } else if (pr) {
          debug("replaceCaret pr", pr);
          if (M === "0") {
            if (m === "0") {
              ret = `>=${M}.${m}.${p}-${pr} <${M}.${m}.${+p + 1}-0`;
            } else {
              ret = `>=${M}.${m}.${p}-${pr} <${M}.${+m + 1}.0-0`;
            }
          } else {
            ret = `>=${M}.${m}.${p}-${pr} <${+M + 1}.0.0-0`;
          }
        } else {
          debug("no pr");
          if (M === "0") {
            if (m === "0") {
              ret = `>=${M}.${m}.${p} <${M}.${m}.${+p + 1}-0`;
            } else {
              ret = `>=${M}.${m}.${p} <${M}.${+m + 1}.0-0`;
            }
          } else {
            ret = `>=${M}.${m}.${p} <${+M + 1}.0.0-0`;
          }
        }
        debug("caret return", ret);
        return ret;
      });
    };
    var replaceXRanges = (comp, options) => {
      debug("replaceXRanges", comp, options);
      return comp.split(/\s+/).map((c) => replaceXRange(c, options)).join(" ");
    };
    var replaceXRange = (comp, options) => {
      comp = comp.trim();
      const r = options.loose ? re[t.XRANGELOOSE] : re[t.XRANGE];
      return comp.replace(r, (ret, gtlt, M, m, p, pr) => {
        debug("xRange", comp, ret, gtlt, M, m, p, pr);
        if (invalidXRangeOrder(M, m, p)) {
          return comp;
        }
        const xM = isX(M);
        const xm = xM || isX(m);
        const xp = xm || isX(p);
        const anyX = xp;
        if (gtlt === "=" && anyX) {
          gtlt = "";
        }
        pr = options.includePrerelease ? "-0" : "";
        if (xM) {
          if (gtlt === ">" || gtlt === "<") {
            ret = "<0.0.0-0";
          } else {
            ret = "*";
          }
        } else if (gtlt && anyX) {
          if (xm) {
            m = 0;
          }
          p = 0;
          if (gtlt === ">") {
            gtlt = ">=";
            if (xm) {
              M = +M + 1;
              m = 0;
              p = 0;
            } else {
              m = +m + 1;
              p = 0;
            }
          } else if (gtlt === "<=") {
            gtlt = "<";
            if (xm) {
              M = +M + 1;
            } else {
              m = +m + 1;
            }
          }
          if (gtlt === "<") {
            pr = "-0";
          }
          ret = `${gtlt + M}.${m}.${p}${pr}`;
        } else if (xm) {
          ret = `>=${M}.0.0${pr} <${+M + 1}.0.0-0`;
        } else if (xp) {
          ret = `>=${M}.${m}.0${pr} <${M}.${+m + 1}.0-0`;
        }
        debug("xRange return", ret);
        return ret;
      });
    };
    var replaceStars = (comp, options) => {
      debug("replaceStars", comp, options);
      return comp.trim().replace(re[t.STAR], "");
    };
    var replaceGTE0 = (comp, options) => {
      debug("replaceGTE0", comp, options);
      return comp.trim().replace(re[options.includePrerelease ? t.GTE0PRE : t.GTE0], "");
    };
    var hyphenReplace = (incPr) => ($0, from, fM, fm, fp, fpr, fb, to, tM, tm, tp, tpr) => {
      if (isX(fM)) {
        from = "";
      } else if (isX(fm)) {
        from = `>=${fM}.0.0${incPr ? "-0" : ""}`;
      } else if (isX(fp)) {
        from = `>=${fM}.${fm}.0${incPr ? "-0" : ""}`;
      } else if (fpr) {
        from = `>=${from}`;
      } else {
        from = `>=${from}${incPr ? "-0" : ""}`;
      }
      if (isX(tM)) {
        to = "";
      } else if (isX(tm)) {
        to = `<${+tM + 1}.0.0-0`;
      } else if (isX(tp)) {
        to = `<${tM}.${+tm + 1}.0-0`;
      } else if (tpr) {
        to = `<=${tM}.${tm}.${tp}-${tpr}`;
      } else if (incPr) {
        to = `<${tM}.${tm}.${+tp + 1}-0`;
      } else {
        to = `<=${to}`;
      }
      return `${from} ${to}`.trim();
    };
    var testSet = (set, version, options) => {
      for (let i = 0; i < set.length; i++) {
        if (!set[i].test(version)) {
          return false;
        }
      }
      if (version.prerelease.length && !options.includePrerelease) {
        for (let i = 0; i < set.length; i++) {
          debug(set[i].semver);
          if (set[i].semver === Comparator.ANY) {
            continue;
          }
          if (set[i].semver.prerelease.length > 0) {
            const allowed = set[i].semver;
            if (allowed.major === version.major && allowed.minor === version.minor && allowed.patch === version.patch) {
              return true;
            }
          }
        }
        return false;
      }
      return true;
    };
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/classes/comparator.js
var require_comparator = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/classes/comparator.js"(exports, module) {
    "use strict";
    var ANY = /* @__PURE__ */ Symbol("SemVer ANY");
    var Comparator = class _Comparator {
      static get ANY() {
        return ANY;
      }
      constructor(comp, options) {
        options = parseOptions(options);
        if (comp instanceof _Comparator) {
          if (comp.loose === !!options.loose) {
            return comp;
          } else {
            comp = comp.value;
          }
        }
        comp = comp.trim().split(/\s+/).join(" ");
        debug("comparator", comp, options);
        this.options = options;
        this.loose = !!options.loose;
        this.parse(comp);
        if (this.semver === ANY) {
          this.value = "";
        } else {
          this.value = this.operator + this.semver.version;
        }
        debug("comp", this);
      }
      parse(comp) {
        const r = this.options.loose ? re[t.COMPARATORLOOSE] : re[t.COMPARATOR];
        const m = comp.match(r);
        if (!m) {
          throw new TypeError(`Invalid comparator: ${comp}`);
        }
        this.operator = m[1] !== void 0 ? m[1] : "";
        if (this.operator === "=") {
          this.operator = "";
        }
        if (!m[2]) {
          this.semver = ANY;
        } else {
          this.semver = new SemVer(m[2], this.options.loose);
        }
      }
      toString() {
        return this.value;
      }
      test(version) {
        debug("Comparator.test", version, this.options.loose);
        if (this.semver === ANY || version === ANY) {
          return true;
        }
        if (typeof version === "string") {
          try {
            version = new SemVer(version, this.options);
          } catch (er) {
            return false;
          }
        }
        return cmp(version, this.operator, this.semver, this.options);
      }
      intersects(comp, options) {
        if (!(comp instanceof _Comparator)) {
          throw new TypeError("a Comparator is required");
        }
        if (this.operator === "") {
          if (this.value === "") {
            return true;
          }
          return new Range(comp.value, options).test(this.value);
        } else if (comp.operator === "") {
          if (comp.value === "") {
            return true;
          }
          return new Range(this.value, options).test(comp.semver);
        }
        options = parseOptions(options);
        if (options.includePrerelease && (this.value === "<0.0.0-0" || comp.value === "<0.0.0-0")) {
          return false;
        }
        if (!options.includePrerelease && (this.value.startsWith("<0.0.0") || comp.value.startsWith("<0.0.0"))) {
          return false;
        }
        if (this.operator.startsWith(">") && comp.operator.startsWith(">")) {
          return true;
        }
        if (this.operator.startsWith("<") && comp.operator.startsWith("<")) {
          return true;
        }
        if (this.semver.version === comp.semver.version && this.operator.includes("=") && comp.operator.includes("=")) {
          return true;
        }
        if (cmp(this.semver, "<", comp.semver, options) && this.operator.startsWith(">") && comp.operator.startsWith("<")) {
          return true;
        }
        if (cmp(this.semver, ">", comp.semver, options) && this.operator.startsWith("<") && comp.operator.startsWith(">")) {
          return true;
        }
        return false;
      }
    };
    module.exports = Comparator;
    var parseOptions = require_parse_options();
    var { safeRe: re, t } = require_re();
    var cmp = require_cmp();
    var debug = require_debug();
    var SemVer = require_semver();
    var Range = require_range();
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/satisfies.js
var require_satisfies = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/functions/satisfies.js"(exports, module) {
    "use strict";
    var Range = require_range();
    var satisfies2 = (version, range, options) => {
      try {
        range = new Range(range, options);
      } catch (er) {
        return false;
      }
      return range.test(version);
    };
    module.exports = satisfies2;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/to-comparators.js
var require_to_comparators = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/to-comparators.js"(exports, module) {
    "use strict";
    var Range = require_range();
    var toComparators = (range, options) => new Range(range, options).set.map((comp) => comp.map((c) => c.value).join(" ").trim().split(" "));
    module.exports = toComparators;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/max-satisfying.js
var require_max_satisfying = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/max-satisfying.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var Range = require_range();
    var maxSatisfying = (versions, range, options) => {
      let max = null;
      let maxSV = null;
      let rangeObj = null;
      try {
        rangeObj = new Range(range, options);
      } catch (er) {
        return null;
      }
      versions.forEach((v) => {
        if (rangeObj.test(v)) {
          if (!max || maxSV.compare(v) === -1) {
            max = v;
            maxSV = new SemVer(max, options);
          }
        }
      });
      return max;
    };
    module.exports = maxSatisfying;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/min-satisfying.js
var require_min_satisfying = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/min-satisfying.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var Range = require_range();
    var minSatisfying = (versions, range, options) => {
      let min = null;
      let minSV = null;
      let rangeObj = null;
      try {
        rangeObj = new Range(range, options);
      } catch (er) {
        return null;
      }
      versions.forEach((v) => {
        if (rangeObj.test(v)) {
          if (!min || minSV.compare(v) === 1) {
            min = v;
            minSV = new SemVer(min, options);
          }
        }
      });
      return min;
    };
    module.exports = minSatisfying;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/min-version.js
var require_min_version = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/min-version.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var Range = require_range();
    var gt = require_gt();
    var minVersion = (range, loose) => {
      range = new Range(range, loose);
      let minver = new SemVer("0.0.0");
      if (range.test(minver)) {
        return minver;
      }
      minver = new SemVer("0.0.0-0");
      if (range.test(minver)) {
        return minver;
      }
      minver = null;
      for (let i = 0; i < range.set.length; ++i) {
        const comparators = range.set[i];
        let setMin = null;
        comparators.forEach((comparator) => {
          const compver = new SemVer(comparator.semver.version);
          switch (comparator.operator) {
            case ">":
              if (compver.prerelease.length === 0) {
                compver.patch++;
              } else {
                compver.prerelease.push(0);
              }
              compver.raw = compver.format();
            /* fallthrough */
            case "":
            case ">=":
              if (!setMin || gt(compver, setMin)) {
                setMin = compver;
              }
              break;
            case "<":
            case "<=":
              break;
            /* istanbul ignore next */
            default:
              throw new Error(`Unexpected operation: ${comparator.operator}`);
          }
        });
        if (setMin && (!minver || gt(minver, setMin))) {
          minver = setMin;
        }
      }
      if (minver && range.test(minver)) {
        return minver;
      }
      return null;
    };
    module.exports = minVersion;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/valid.js
var require_valid2 = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/valid.js"(exports, module) {
    "use strict";
    var Range = require_range();
    var validRange = (range, options) => {
      try {
        return new Range(range, options).range || "*";
      } catch (er) {
        return null;
      }
    };
    module.exports = validRange;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/outside.js
var require_outside = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/outside.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var Comparator = require_comparator();
    var { ANY } = Comparator;
    var Range = require_range();
    var satisfies2 = require_satisfies();
    var gt = require_gt();
    var lt = require_lt();
    var lte = require_lte();
    var gte = require_gte();
    var outside = (version, range, hilo, options) => {
      version = new SemVer(version, options);
      range = new Range(range, options);
      let gtfn, ltefn, ltfn, comp, ecomp;
      switch (hilo) {
        case ">":
          gtfn = gt;
          ltefn = lte;
          ltfn = lt;
          comp = ">";
          ecomp = ">=";
          break;
        case "<":
          gtfn = lt;
          ltefn = gte;
          ltfn = gt;
          comp = "<";
          ecomp = "<=";
          break;
        default:
          throw new TypeError('Must provide a hilo val of "<" or ">"');
      }
      if (satisfies2(version, range, options)) {
        return false;
      }
      for (let i = 0; i < range.set.length; ++i) {
        const comparators = range.set[i];
        let high = null;
        let low = null;
        comparators.forEach((comparator) => {
          if (comparator.semver === ANY) {
            comparator = new Comparator(">=0.0.0");
          }
          high = high || comparator;
          low = low || comparator;
          if (gtfn(comparator.semver, high.semver, options)) {
            high = comparator;
          } else if (ltfn(comparator.semver, low.semver, options)) {
            low = comparator;
          }
        });
        if (high.operator === comp || high.operator === ecomp) {
          return false;
        }
        if ((!low.operator || low.operator === comp) && ltefn(version, low.semver)) {
          return false;
        } else if (low.operator === ecomp && ltfn(version, low.semver)) {
          return false;
        }
      }
      return true;
    };
    module.exports = outside;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/gtr.js
var require_gtr = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/gtr.js"(exports, module) {
    "use strict";
    var outside = require_outside();
    var gtr = (version, range, options) => outside(version, range, ">", options);
    module.exports = gtr;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/ltr.js
var require_ltr = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/ltr.js"(exports, module) {
    "use strict";
    var outside = require_outside();
    var ltr = (version, range, options) => outside(version, range, "<", options);
    module.exports = ltr;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/intersects.js
var require_intersects = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/intersects.js"(exports, module) {
    "use strict";
    var Range = require_range();
    var intersects = (r1, r2, options) => {
      r1 = new Range(r1, options);
      r2 = new Range(r2, options);
      return r1.intersects(r2, options);
    };
    module.exports = intersects;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/simplify.js
var require_simplify = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/simplify.js"(exports, module) {
    "use strict";
    var satisfies2 = require_satisfies();
    var compare = require_compare();
    module.exports = (versions, range, options) => {
      const set = [];
      let first = null;
      let prev = null;
      const v = versions.sort((a, b) => compare(a, b, options));
      for (const version of v) {
        const included = satisfies2(version, range, options);
        if (included) {
          prev = version;
          if (!first) {
            first = version;
          }
        } else {
          if (prev) {
            set.push([first, prev]);
          }
          prev = null;
          first = null;
        }
      }
      if (first) {
        set.push([first, null]);
      }
      const ranges = [];
      for (const [min, max] of set) {
        if (min === max) {
          ranges.push(min);
        } else if (!max && min === v[0]) {
          ranges.push("*");
        } else if (!max) {
          ranges.push(`>=${min}`);
        } else if (min === v[0]) {
          ranges.push(`<=${max}`);
        } else {
          ranges.push(`${min} - ${max}`);
        }
      }
      const simplified = ranges.join(" || ");
      const original = typeof range.raw === "string" ? range.raw : String(range);
      return simplified.length < original.length ? simplified : range;
    };
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/subset.js
var require_subset = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/ranges/subset.js"(exports, module) {
    "use strict";
    var Range = require_range();
    var Comparator = require_comparator();
    var { ANY } = Comparator;
    var satisfies2 = require_satisfies();
    var compare = require_compare();
    var subset = (sub, dom, options = {}) => {
      if (sub === dom) {
        return true;
      }
      sub = new Range(sub, options);
      dom = new Range(dom, options);
      let sawNonNull = false;
      OUTER: for (const simpleSub of sub.set) {
        for (const simpleDom of dom.set) {
          const isSub = simpleSubset(simpleSub, simpleDom, options);
          sawNonNull = sawNonNull || isSub !== null;
          if (isSub) {
            continue OUTER;
          }
        }
        if (sawNonNull) {
          return false;
        }
      }
      return true;
    };
    var minimumVersionWithPreRelease = [new Comparator(">=0.0.0-0")];
    var minimumVersion = [new Comparator(">=0.0.0")];
    var simpleSubset = (sub, dom, options) => {
      if (sub === dom) {
        return true;
      }
      if (sub.length === 1 && sub[0].semver === ANY) {
        if (dom.length === 1 && dom[0].semver === ANY) {
          return true;
        } else if (options.includePrerelease) {
          sub = minimumVersionWithPreRelease;
        } else {
          sub = minimumVersion;
        }
      }
      if (dom.length === 1 && dom[0].semver === ANY) {
        if (options.includePrerelease) {
          return true;
        } else {
          dom = minimumVersion;
        }
      }
      const eqSet = /* @__PURE__ */ new Set();
      let gt, lt;
      for (const c of sub) {
        if (c.operator === ">" || c.operator === ">=") {
          gt = higherGT(gt, c, options);
        } else if (c.operator === "<" || c.operator === "<=") {
          lt = lowerLT(lt, c, options);
        } else {
          eqSet.add(c.semver);
        }
      }
      if (eqSet.size > 1) {
        return null;
      }
      let gtltComp;
      if (gt && lt) {
        gtltComp = compare(gt.semver, lt.semver, options);
        if (gtltComp > 0) {
          return null;
        } else if (gtltComp === 0 && (gt.operator !== ">=" || lt.operator !== "<=")) {
          return null;
        }
      }
      for (const eq of eqSet) {
        if (gt && !satisfies2(eq, String(gt), options)) {
          return null;
        }
        if (lt && !satisfies2(eq, String(lt), options)) {
          return null;
        }
        for (const c of dom) {
          if (!satisfies2(eq, String(c), options)) {
            return false;
          }
        }
        return true;
      }
      let higher, lower;
      let hasDomLT, hasDomGT;
      let needDomLTPre = lt && !options.includePrerelease && lt.semver.prerelease.length ? lt.semver : false;
      let needDomGTPre = gt && !options.includePrerelease && gt.semver.prerelease.length ? gt.semver : false;
      if (needDomLTPre && needDomLTPre.prerelease.length === 1 && lt.operator === "<" && needDomLTPre.prerelease[0] === 0) {
        needDomLTPre = false;
      }
      for (const c of dom) {
        hasDomGT = hasDomGT || c.operator === ">" || c.operator === ">=";
        hasDomLT = hasDomLT || c.operator === "<" || c.operator === "<=";
        if (gt) {
          if (needDomGTPre) {
            if (c.semver.prerelease && c.semver.prerelease.length && c.semver.major === needDomGTPre.major && c.semver.minor === needDomGTPre.minor && c.semver.patch === needDomGTPre.patch) {
              needDomGTPre = false;
            }
          }
          if (c.operator === ">" || c.operator === ">=") {
            higher = higherGT(gt, c, options);
            if (higher === c && higher !== gt) {
              return false;
            }
          } else if (gt.operator === ">=" && !c.test(gt.semver)) {
            return false;
          }
        }
        if (lt) {
          if (needDomLTPre) {
            if (c.semver.prerelease && c.semver.prerelease.length && c.semver.major === needDomLTPre.major && c.semver.minor === needDomLTPre.minor && c.semver.patch === needDomLTPre.patch) {
              needDomLTPre = false;
            }
          }
          if (c.operator === "<" || c.operator === "<=") {
            lower = lowerLT(lt, c, options);
            if (lower === c && lower !== lt) {
              return false;
            }
          } else if (lt.operator === "<=" && !c.test(lt.semver)) {
            return false;
          }
        }
        if (!c.operator && (lt || gt) && gtltComp !== 0) {
          return false;
        }
      }
      if (gt && hasDomLT && !lt && gtltComp !== 0) {
        return false;
      }
      if (lt && hasDomGT && !gt && gtltComp !== 0) {
        return false;
      }
      if (needDomGTPre || needDomLTPre) {
        return false;
      }
      return true;
    };
    var higherGT = (a, b, options) => {
      if (!a) {
        return b;
      }
      const comp = compare(a.semver, b.semver, options);
      return comp > 0 ? a : comp < 0 ? b : b.operator === ">" && a.operator === ">=" ? b : a;
    };
    var lowerLT = (a, b, options) => {
      if (!a) {
        return b;
      }
      const comp = compare(a.semver, b.semver, options);
      return comp < 0 ? a : comp > 0 ? b : b.operator === "<" && a.operator === "<=" ? b : a;
    };
    module.exports = subset;
  }
});

// ../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/index.js
var require_semver2 = __commonJS({
  "../../node_modules/.pnpm/semver@7.8.6/node_modules/semver/index.js"(exports, module) {
    "use strict";
    var internalRe = require_re();
    var constants = require_constants();
    var SemVer = require_semver();
    var identifiers = require_identifiers();
    var parse = require_parse();
    var valid = require_valid();
    var clean = require_clean();
    var inc = require_inc();
    var diff = require_diff();
    var major = require_major();
    var minor = require_minor();
    var patch = require_patch();
    var prerelease = require_prerelease();
    var compare = require_compare();
    var rcompare = require_rcompare();
    var compareLoose = require_compare_loose();
    var compareBuild = require_compare_build();
    var sort = require_sort();
    var rsort = require_rsort();
    var gt = require_gt();
    var lt = require_lt();
    var eq = require_eq();
    var neq = require_neq();
    var gte = require_gte();
    var lte = require_lte();
    var cmp = require_cmp();
    var coerce = require_coerce();
    var truncate = require_truncate();
    var Comparator = require_comparator();
    var Range = require_range();
    var satisfies2 = require_satisfies();
    var toComparators = require_to_comparators();
    var maxSatisfying = require_max_satisfying();
    var minSatisfying = require_min_satisfying();
    var minVersion = require_min_version();
    var validRange = require_valid2();
    var outside = require_outside();
    var gtr = require_gtr();
    var ltr = require_ltr();
    var intersects = require_intersects();
    var simplifyRange = require_simplify();
    var subset = require_subset();
    module.exports = {
      parse,
      valid,
      clean,
      inc,
      diff,
      major,
      minor,
      patch,
      prerelease,
      compare,
      rcompare,
      compareLoose,
      compareBuild,
      sort,
      rsort,
      gt,
      lt,
      eq,
      neq,
      gte,
      lte,
      cmp,
      coerce,
      truncate,
      Comparator,
      Range,
      satisfies: satisfies2,
      toComparators,
      maxSatisfying,
      minSatisfying,
      minVersion,
      validRange,
      outside,
      gtr,
      ltr,
      intersects,
      simplifyRange,
      subset,
      SemVer,
      re: internalRe.re,
      src: internalRe.src,
      tokens: internalRe.t,
      SEMVER_SPEC_VERSION: constants.SEMVER_SPEC_VERSION,
      RELEASE_TYPES: constants.RELEASE_TYPES,
      compareIdentifiers: identifiers.compareIdentifiers,
      rcompareIdentifiers: identifiers.rcompareIdentifiers
    };
  }
});

// src/execution-context/auto-update.ts
var import_semver = __toESM(require_semver2(), 1);
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync as existsSync2,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

// src/execution-context/node-path.ts
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { posix, win32 } from "node:path";
import { promisify } from "node:util";
function realpathOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
function stableNodeAliases(nodePath) {
  const brew = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/(node)$/.exec(nodePath);
  if (brew) {
    return [
      `${brew[1]}/opt/${brew[2]}/bin/${brew[3]}`,
      `${brew[1]}/bin/${brew[3]}`
    ];
  }
  const fnm = /^(.*)\/node-versions\/[^/]+\/installation\/bin\/node$/.exec(
    nodePath
  );
  if (fnm) return [`${fnm[1]}/aliases/default/bin/node`];
  const mise = /^(.*\/installs\/node)\/(\d+)\.\d+\.\d+\/bin\/node$/.exec(
    nodePath
  );
  if (mise) return [`${mise[1]}/${mise[2]}/bin/node`];
  return [];
}
function usualNodePaths(platform) {
  return platform === "win32" ? [] : ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
}
function pathNodes(options) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const path = platform === "win32" ? win32 : posix;
  const bin = platform === "win32" ? "node.exe" : "node";
  return (env.PATH ?? env.Path ?? "").split(path.delimiter).filter((dir) => dir && path.isAbsolute(dir)).map((dir) => path.join(dir, bin));
}
function stableNodePath(nodePath, options = {}) {
  const exists = options.exists ?? existsSync;
  const realpath = options.realpath ?? realpathOrNull;
  const real = realpath(nodePath);
  if (!real) return nodePath;
  const candidates = [
    ...stableNodeAliases(nodePath),
    ...real === nodePath ? [] : stableNodeAliases(real),
    ...usualNodePaths(options.platform ?? process.platform)
  ];
  for (const candidate of candidates) {
    if (exists(candidate) && realpath(candidate) === real) return candidate;
  }
  return nodePath.split(/[\\/]/).includes("fnm_multishells") ? real : nodePath;
}
function workingNodePath(nodePath = process.execPath, options = {}) {
  const exists = options.exists ?? existsSync;
  const candidates = [
    nodePath,
    ...stableNodeAliases(nodePath),
    ...pathNodes(options),
    ...usualNodePaths(options.platform ?? process.platform)
  ];
  return candidates.find((candidate) => exists(candidate)) ?? null;
}
async function nodeVersionOf(nodePath) {
  try {
    const { stdout } = await promisify(execFile)(nodePath, ["--version"], {
      timeout: 15e3,
      windowsHide: true
    });
    return /^v?(\d+\.\d+\.\d+\S*)/.exec(stdout.trim())?.[1] ?? null;
  } catch {
    return null;
  }
}
var nodeUpgradeHint = "a Node.js upgrade removes the old version folder";

// src/execution-context/auto-update.ts
var packageName = "@kodycodes/cli";
var registryUrl = "https://registry.npmjs.org";
var relaunchExitCode = 75;
var startupRefusedExitCode = 76;
var supervisedEnvVar = "KODY_DAEMON_SUPERVISED";
var autoUpdateEnvVar = "KODY_DAEMON_AUTO_UPDATE";
var checkIntervalMs = 4 * 60 * 6e4;
var checkJitterMs = 30 * 6e4;
var maxIdleWaitMs = 24 * 60 * 6e4;
var maxTarballBytes = 64 * 1024 * 1024;
var healthyAfterMs = 6e4;
function compareVersions(a, b) {
  return import_semver.default.valid(a) && import_semver.default.valid(b) ? import_semver.default.compare(a, b) : 0;
}
var isNewer = (candidate, than) => compareVersions(candidate, than) > 0;
function satisfies(version, range) {
  return import_semver.default.valid(version) !== null && import_semver.default.satisfies(version, range);
}
function cliStoreDir(env = process.env, home = homedir()) {
  if (env.KODY_CLI_STORE_DIR) return env.KODY_CLI_STORE_DIR;
  if (process.platform === "linux") {
    return join(
      env.XDG_DATA_HOME || join(home, ".local", "share"),
      "kody",
      "cli"
    );
  }
  return join(cliConfigDir(home), "cli");
}
function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 448 });
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}
`, { mode: 384 });
  renameSync(temp, path);
}
function readCurrent(store = cliStoreDir()) {
  const current = readJsonFile(join(store, "current.json"));
  if (!current || typeof current.version !== "string" || typeof current.entry !== "string" || !import_semver.default.valid(current.version) || !isAbsolute(current.entry) || !isWithinDir(current.entry, join(store, "versions"))) {
    return null;
  }
  return current;
}
function readUpdateState(store = cliStoreDir()) {
  return readJsonFile(join(store, "update-state.json")) ?? {};
}
function updateState(store, change) {
  const next = change(readUpdateState(store));
  writeJsonAtomic(join(store, "update-state.json"), next);
  return next;
}
function autoUpdateProblem(state, selfVersion) {
  const latest = state.lastLatest;
  const failure = latest && isNewer(latest, selfVersion) ? state.failures?.[latest] : null;
  if (failure) {
    const next = state.bad?.includes(latest) ? "it is skipped until a newer release" : `next try after ${failure.nextAttemptAt}`;
    return {
      code: "auto-update-failed",
      message: `Auto-update could not move to kody ${latest} (${failure.count} attempt(s), ${next}): ${failure.error}`,
      fix: "kody update"
    };
  }
  if (!state.lastError) return null;
  return {
    code: "auto-update-failed",
    message: `The last auto-update check${state.lastCheckAt ? ` (${state.lastCheckAt})` : ""} failed: ${state.lastError}`,
    fix: "kody update"
  };
}
function autoUpdateSnapshot(state) {
  return {
    lastCheckAt: state.lastCheckAt ?? null,
    latestVersion: state.lastLatest ?? null,
    lastError: state.lastError ?? null,
    lastAttempt: state.history?.at(-1) ?? null
  };
}
function recordEvent(store, event) {
  updateState(store, (state) => ({
    ...state,
    history: [...state.history ?? [], event].slice(-20)
  }));
}
function recordFailedStart(store, version, from, detail, now = Date.now()) {
  return updateState(store, (state) => {
    const count = (state.failures?.[version]?.count ?? 0) + 1;
    const bad = count >= 3;
    return {
      ...state,
      failures: {
        ...state.failures,
        [version]: {
          count,
          nextAttemptAt: new Date(now + backoffMs(count)).toISOString(),
          error: detail
        }
      },
      ...bad ? { bad: [.../* @__PURE__ */ new Set([...state.bad ?? [], version])].slice(-20) } : {},
      history: [
        ...state.history ?? [],
        {
          at: new Date(now).toISOString(),
          from,
          to: version,
          outcome: bad ? "bad" : "failed",
          detail
        }
      ].slice(-20)
    };
  });
}
function isWithinDir(child, parent) {
  const normalized = normalize(child);
  return normalized.startsWith(normalize(parent) + sep);
}
function newerInstalledVersion(input) {
  const store = input.store ?? cliStoreDir();
  const current = readCurrent(store);
  if (!current || !isNewer(current.version, input.selfVersion)) return null;
  const state = readUpdateState(store);
  if (state.bad?.includes(current.version)) return null;
  const failure = state.failures?.[current.version];
  if (failure && Date.parse(failure.nextAttemptAt) > (input.now ?? Date.now())) {
    return null;
  }
  if (!existsSync2(current.entry)) return null;
  return current;
}
var cliDir = dirname(fileURLToPath(import.meta.url));
function inGitCheckout(dir) {
  for (let current = dir; ; current = dirname(current)) {
    if (existsSync2(join(current, ".git"))) return true;
    if (dirname(current) === current) return false;
  }
}
function isSourceBuild(version, dir = cliDir) {
  const parsed = import_semver.default.parse(version);
  const placeholder = parsed === null || parsed.major === 0 && parsed.minor === 0 && parsed.patch === 0;
  return placeholder && inGitCheckout(dir);
}
function sourceBuildLine(version) {
  return `Source build of kody (${version}): this daemon keeps running its own code, with no handoff to an installed release and no auto-update.`;
}
function autoUpdateSetting(input) {
  const { policy, env = process.env } = input;
  if (input.sourceBuild) {
    return { enabled: false, source: "source-build" };
  }
  const forced = env[autoUpdateEnvVar]?.trim().toLowerCase();
  if (forced && ["0", "off", "false", "no"].includes(forced)) {
    return { enabled: false, source: "env" };
  }
  if (policy?.autoUpdate) {
    return {
      enabled: policy.autoUpdate.enabled,
      source: "policy",
      ...policy.autoUpdate.changedAt ? { changedAt: policy.autoUpdate.changedAt } : {}
    };
  }
  return { enabled: true, source: "default" };
}
async function fetchLatestVersion(input) {
  const registry = (input.registry ?? registryUrl).replace(/\/$/, "");
  const response = await (input.fetchFn ?? fetch)(
    `${registry}/${packageName.replace("/", "%2F")}/latest`,
    {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(input.timeoutMs ?? 3e4)
    }
  );
  if (!response.ok) throw new Error(`npm registry answered ${response.status}`);
  const body = await response.json();
  if (body.name !== packageName) throw new Error("npm returned another package");
  if (typeof body.version !== "string" || !import_semver.default.valid(body.version)) {
    throw new Error("npm returned no valid version");
  }
  const integrity = body.dist?.integrity;
  const tarball = body.dist?.tarball;
  if (typeof integrity !== "string" || !integrity.startsWith("sha512-")) {
    throw new Error(`npm lists no sha512 integrity for ${body.version}`);
  }
  if (typeof tarball !== "string" || new URL(tarball).origin !== new URL(registry).origin) {
    throw new Error(`npm lists an unexpected tarball URL for ${body.version}`);
  }
  return { version: body.version, tarball, integrity };
}
async function downloadVerified(input) {
  const response = await (input.fetchFn ?? fetch)(input.published.tarball, {
    signal: AbortSignal.timeout(5 * 6e4)
  });
  if (!response.ok)
    throw new Error(`tarball download answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > maxTarballBytes)
    throw new Error("tarball is too large");
  const actual = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (actual !== input.published.integrity) {
    throw new Error(
      `integrity mismatch for ${input.published.version}: npm lists ${input.published.integrity}, the download is ${actual}`
    );
  }
  return bytes;
}
function extractPackage(gzipped, dest) {
  const tar = gunzipSync(gzipped);
  let offset = 0;
  let longName = null;
  let paxPath = null;
  const text = (start, length) => {
    const raw = tar.subarray(start, start + length);
    const end = raw.indexOf(0);
    return raw.subarray(0, end === -1 ? raw.length : end).toString("utf8");
  };
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = Number.parseInt(text(offset + 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156]);
    const prefix = text(offset + 345, 155);
    const name = text(offset, 100);
    const mode = Number.parseInt(text(offset + 100, 8).trim() || "644", 8);
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (type === "x") {
      const match = /\d+ path=([^\n]*)\n/.exec(data.toString("utf8"));
      paxPath = match ? match[1] : null;
      continue;
    }
    if (type === "g") continue;
    const path = paxPath ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = null;
    longName = null;
    const relative = path.replace(/^package\//, "");
    if (relative === path && path !== "package") continue;
    const parts = relative.split("/").filter(Boolean);
    if (parts.some((part) => part === ".." || part === ".") || isAbsolute(relative)) {
      throw new Error(`tarball has an unsafe path: ${path}`);
    }
    if (parts.length === 0) continue;
    const target = join(dest, ...parts);
    if (type === "5") {
      mkdirSync(target, { recursive: true });
    } else if (type === "0" || type === "\0" || type === "7") {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data, { mode: mode & 73 ? 493 : 420 });
    }
  }
}
function packageRootOf(entry) {
  let dir = dirname(entry);
  while (dir !== dirname(dir)) {
    const pkg = readJsonFile(join(dir, "package.json"));
    if (pkg?.name === packageName) return dir;
    dir = dirname(dir);
  }
  return null;
}
function linkDependenciesFrom(input) {
  const copied = /* @__PURE__ */ new Map();
  const visit = (name, range, fromDir, optional) => {
    let pkgPath;
    try {
      pkgPath = createRequire(join(fromDir, "package.json")).resolve(
        `${name}/package.json`
      );
    } catch {
      if (optional) return;
      throw new Error(`dependency ${name} is not installed next to this CLI`);
    }
    const pkg = readJsonFile(pkgPath);
    const version = pkg?.version ?? "";
    if (!satisfies(version, range)) {
      if (optional) return;
      throw new Error(`dependency ${name}@${version} does not satisfy ${range}`);
    }
    const already = copied.get(name);
    if (already !== void 0) {
      if (already !== version)
        throw new Error(`two versions of ${name} are needed`);
      return;
    }
    copied.set(name, version);
    const source = dirname(pkgPath);
    cpSync(source, join(input.nodeModules, name), {
      recursive: true,
      dereference: true,
      filter: (path) => !path.slice(source.length).split(/[\\/]/).includes("node_modules")
    });
    for (const [dep, depRange] of Object.entries(pkg?.dependencies ?? {})) {
      visit(dep, depRange, source, false);
    }
    for (const [dep, depRange] of Object.entries(
      pkg?.optionalDependencies ?? {}
    )) {
      visit(dep, depRange, source, true);
    }
  };
  for (const [name, range] of Object.entries(
    input.newPackage.dependencies ?? {}
  )) {
    visit(name, range, input.runningPackageRoot, false);
  }
}
function findNpm(env = process.env) {
  const bin = process.platform === "win32" ? "npm.cmd" : "npm";
  const node = process.versions.electron ? null : workingNodePath();
  const dirs = [
    ...node ? [dirname(node)] : [],
    ...(env.PATH ?? "").split(delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin"
  ].filter(Boolean);
  for (const dir of dirs) {
    const candidate = join(dir, bin);
    if (existsSync2(candidate)) return candidate;
  }
  return null;
}
function runStep(command, args, options) {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const finish = (code, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output: `${output}${extra}` });
    };
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      ...options.env ? { env: options.env } : {},
      ...options.shell ? { shell: true } : {}
    });
    const append = (chunk) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-8e3);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null, `
timed out after ${Math.round(options.timeoutMs / 1e3)}s`);
    }, options.timeoutMs);
    timer.unref?.();
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => finish(code));
  });
}
async function findWorkingNode() {
  const path = workingNodePath();
  return path ? { path, version: await nodeVersionOf(path) } : null;
}
function noWorkingNodeMessage(version) {
  return `no Node.js to run kody ${version} with: ${process.execPath} no longer exists (${nodeUpgradeHint}) and no node was found on PATH or in the usual install folders. Install Node.js, then run: kody daemon install`;
}
async function defaultSmokeTest(entry, node) {
  const result = await runStep(node, [entry, "version"], {
    timeoutMs: 6e4,
    env: {
      ...process.env,
      KODY_SKIP_SKILL_REFRESH: "1",
      KODY_SKIP_GIT_HELPER_REFRESH: "1"
    }
  });
  return { ok: result.code === 0, output: result.output };
}
async function defaultNpmInstall(input) {
  const npm = findNpm();
  if (!npm) {
    return {
      ok: false,
      output: "npm was not found to install its dependencies"
    };
  }
  const result = await runStep(
    npm,
    [
      "install",
      "--prefix",
      input.prefix,
      "--no-save",
      "--no-package-lock",
      "--no-audit",
      "--no-fund",
      "--omit=dev",
      input.tarballPath
    ],
    { timeoutMs: 10 * 6e4, shell: process.platform === "win32" }
  );
  return { ok: result.code === 0, output: result.output.slice(-2e3) };
}
async function installVersion(input) {
  const { store, published } = input;
  const versionsDir = join(store, "versions");
  const final = join(versionsDir, published.version);
  const entryIn = (root) => join(root, "node_modules", ...packageName.split("/"), "dist", "bin.js");
  const smoke = input.deps?.smokeTest ?? defaultSmokeTest;
  const proven = async (root) => {
    const node = await (input.deps?.node ?? findWorkingNode)();
    if (!node) throw new Error(noWorkingNodeMessage(published.version));
    const range = readJsonFile(
      join(root, "node_modules", ...packageName.split("/"), "package.json")
    )?.engines?.node;
    if (node.version && range && !satisfies(node.version, range)) {
      throw new Error(
        `kody ${published.version} needs Node.js ${range}, but ${node.path} is v${node.version}. Install a supported Node.js, then run: kody daemon install`
      );
    }
    const result = await smoke(entryIn(root), node.path);
    if (!result.ok || result.output.trim().split("\n").pop()?.trim() !== published.version) {
      throw new Error(
        `kody ${published.version} did not start (kody version printed: ${result.output.trim().slice(-300) || "nothing"})`
      );
    }
  };
  if (readJsonFile(
    join(final, "node_modules", ...packageName.split("/"), "package.json")
  )?.version === published.version) {
    await proven(final);
  } else {
    mkdirSync(versionsDir, { recursive: true, mode: 448 });
    const staging = join(
      versionsDir,
      `.staging-${published.version}-${randomBytes(4).toString("hex")}`
    );
    try {
      const pkgDir = join(staging, "node_modules", ...packageName.split("/"));
      mkdirSync(pkgDir, { recursive: true });
      extractPackage(input.tarball, pkgDir);
      const pkg = readJsonFile(join(pkgDir, "package.json"));
      if (pkg?.name !== packageName || pkg.version !== published.version) {
        throw new Error(
          `the tarball holds ${pkg?.name ?? "?"}@${pkg?.version ?? "?"}, not ${published.version}`
        );
      }
      const runningRoot = packageRootOf(
        input.deps?.runningEntry ?? process.argv[1] ?? ""
      );
      let linked = false;
      let why = "the running CLI install was not found";
      if (runningRoot) {
        try {
          linkDependenciesFrom({
            runningPackageRoot: runningRoot,
            newPackage: pkg,
            nodeModules: join(staging, "node_modules")
          });
          linked = true;
        } catch (error) {
          why = error instanceof Error ? error.message : String(error);
        }
      }
      if (!linked) {
        const tarballPath = join(staging, "package.tgz");
        writeFileSync(tarballPath, input.tarball);
        rmSync(join(staging, "node_modules"), { recursive: true, force: true });
        const installed = await (input.deps?.npmInstall ?? defaultNpmInstall)({
          prefix: staging,
          tarballPath
        });
        rmSync(tarballPath, { force: true });
        if (!installed.ok) {
          throw new Error(
            `could not install its dependencies (${why}; npm: ${installed.output.trim() || "failed"})`
          );
        }
      }
      await proven(staging);
      rmSync(final, { recursive: true, force: true });
      renameSync(staging, final);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  const current = {
    version: published.version,
    entry: entryIn(final),
    integrity: published.integrity,
    installedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const existing = readCurrent(store);
  if (!existing || !isNewer(existing.version, current.version)) {
    writeJsonAtomic(join(store, "current.json"), current);
  }
  pruneVersions(
    store,
    [current.version, existing?.version].filter(Boolean)
  );
  return readCurrent(store) ?? current;
}
function pruneVersions(store, keep) {
  const versionsDir = join(store, "versions");
  let names;
  try {
    names = readdirSync(versionsDir);
  } catch {
    return;
  }
  const versions = names.filter((name) => import_semver.default.valid(name)).sort((a, b) => compareVersions(b, a));
  for (const name of versions.slice(3)) {
    if (keep.includes(name)) continue;
    rmSync(join(versionsDir, name), { recursive: true, force: true });
  }
  for (const name of names) {
    if (!name.startsWith(".staging-")) continue;
    try {
      if (Date.now() - statSync(join(versionsDir, name)).mtimeMs > 60 * 6e4) {
        rmSync(join(versionsDir, name), { recursive: true, force: true });
      }
    } catch {
    }
  }
}
function withStoreLock(store, run) {
  const lock = join(store, ".update.lock");
  mkdirSync(store, { recursive: true, mode: 448 });
  try {
    mkdirSync(lock);
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs < 15 * 6e4) return null;
      rmSync(lock, { recursive: true, force: true });
      mkdirSync(lock);
    } catch {
      return null;
    }
  }
  return run().finally(() => rmSync(lock, { recursive: true, force: true }));
}
function backoffMs(failures) {
  return Math.min(
    24 * 60 * 6e4,
    60 * 6e4 * 2 ** Math.max(0, failures - 1)
  );
}
async function checkForUpdate(input) {
  if (!input.enabled) return { kind: "disabled" };
  const store = input.store ?? cliStoreDir();
  const now = input.now ?? Date.now;
  const installed = newerInstalledVersion({
    selfVersion: input.selfVersion,
    store
  });
  if (installed) return { kind: "ready", current: installed };
  let published;
  try {
    published = await fetchLatestVersion({
      ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
      ...input.registry ? { registry: input.registry } : {}
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateState(store, (state2) => ({
      ...state2,
      lastCheckAt: new Date(now()).toISOString(),
      lastError: message
    }));
    return { kind: "failed", version: "latest", error: message };
  }
  updateState(store, (state2) => ({
    ...state2,
    lastCheckAt: new Date(now()).toISOString(),
    lastLatest: published.version,
    lastError: null
  }));
  if (!isNewer(published.version, input.selfVersion)) {
    return { kind: "up-to-date", latest: published.version };
  }
  const state = readUpdateState(store);
  if (state.bad?.includes(published.version)) {
    return { kind: "up-to-date", latest: published.version, skippedBad: true };
  }
  const failure = state.failures?.[published.version];
  if (failure && Date.parse(failure.nextAttemptAt) > now()) {
    return {
      kind: "backoff",
      version: published.version,
      until: failure.nextAttemptAt
    };
  }
  const result = await withStoreLock(store, async () => {
    try {
      const tarball = await downloadVerified({
        published,
        ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
      });
      const current = await installVersion({
        store,
        published,
        tarball,
        ...input.deps ? { deps: input.deps } : {}
      });
      updateState(store, (s) => {
        const { [published.version]: _, ...failures } = s.failures ?? {};
        return { ...s, failures };
      });
      recordEvent(store, {
        at: new Date(now()).toISOString(),
        from: input.selfVersion,
        to: published.version,
        outcome: "installed"
      });
      return { kind: "ready", current };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const count = (failure?.count ?? 0) + 1;
      updateState(store, (s) => ({
        ...s,
        lastError: message,
        failures: {
          ...s.failures,
          [published.version]: {
            count,
            nextAttemptAt: new Date(now() + backoffMs(count)).toISOString(),
            error: message
          }
        }
      }));
      recordEvent(store, {
        at: new Date(now()).toISOString(),
        from: input.selfVersion,
        to: published.version,
        outcome: "failed",
        detail: message.slice(0, 500)
      });
      return { kind: "failed", version: published.version, error: message };
    }
  });
  return result ?? { kind: "busy" };
}
function nextCheckDelay(first, random = Math.random) {
  if (first) return 3e4 + Math.floor(random() * 9e4);
  return checkIntervalMs + Math.floor((random() * 2 - 1) * checkJitterMs);
}
async function superviseNewerVersion(input) {
  const store = input.store ?? cliStoreDir();
  let target = input.first;
  let previous = input.selfVersion;
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (; ; ) {
    const node = (input.node ?? workingNodePath)();
    if (!node) {
      input.log(
        `Auto-update: could not start kody ${target.version}: ${noWorkingNodeMessage(target.version)}`
      );
      return { kind: "fallback" };
    }
    input.log(
      `Auto-update: running kody ${target.version} (from ${previous})${node === process.execPath ? "" : ` with ${node}, since ${process.execPath} no longer exists`}.`
    );
    const startedAt = Date.now();
    const child = (input.spawnFn ?? spawn)(
      node,
      [target.entry, ...input.args],
      {
        stdio: "inherit",
        env: { ...input.env ?? process.env, [supervisedEnvVar]: "1" }
      }
    );
    const forward = (signal) => () => {
      try {
        if (process.platform !== "win32") child.kill(signal);
        else if (signal !== "SIGINT" && child.pid) killProcessTree(child.pid);
      } catch {
      }
    };
    const handlers = signals.map((signal) => [signal, forward(signal)]);
    for (const [signal, handler] of handlers) process.on(signal, handler);
    const code = await new Promise((resolve) => {
      child.once("error", (error) => {
        input.log(
          `Auto-update: could not start kody ${target.version}: ${error.message}`
        );
        resolve(1);
      });
      child.once(
        "exit",
        (exitCode, signal) => resolve(exitCode ?? (signal ? 128 + 15 : 1))
      );
    });
    for (const [signal, handler] of handlers) process.off(signal, handler);
    recordEvent(store, {
      at: (/* @__PURE__ */ new Date()).toISOString(),
      from: previous,
      to: target.version,
      outcome: "relaunched",
      detail: `exited ${code}`
    });
    if (code === relaunchExitCode) {
      const next = newerInstalledVersion({ selfVersion: target.version, store });
      if (next) {
        previous = target.version;
        target = next;
      }
      continue;
    }
    if (code === startupRefusedExitCode) return { kind: "exit", code: 1 };
    if (code !== 0 && Date.now() - startedAt < healthyAfterMs) {
      const seconds2 = Math.round((Date.now() - startedAt) / 1e3);
      recordFailedStart(
        store,
        target.version,
        previous,
        `exited ${code} after ${seconds2}s`
      );
      input.log(
        `Auto-update: kody ${target.version} exited (${code}) ${seconds2}s after starting. Staying on ${input.selfVersion} and retrying it later.`
      );
      return { kind: "fallback" };
    }
    return { kind: "exit", code };
  }
}
function startDaemonUpdater(input) {
  let stopped = false;
  let timer;
  let running = null;
  let lastEnabled = null;
  let reported = "";
  const schedule = (delay) => {
    if (stopped) return;
    timer = setTimeout(() => void tick(), delay);
    timer.unref?.();
  };
  const waitForIdle = async (current) => {
    const deadline = Date.now() + (input.maxIdleWaitMs ?? maxIdleWaitMs);
    let said = false;
    let forced = false;
    while (!stopped) {
      const busy = input.busy();
      if (busy.background === 0) break;
      if (Date.now() >= deadline) {
        input.log(
          `Auto-update: still busy after ${Math.round((input.maxIdleWaitMs ?? maxIdleWaitMs) / 36e5)}h; updating now. Runs in flight finish first; background commands stop.`
        );
        forced = true;
        break;
      }
      if (!said) {
        said = true;
        input.log(
          `Auto-update: kody ${current.version} is ready. Waiting for ${busy.background} background command(s) to finish first.`
        );
      }
      await new Promise((resolve) => {
        const wait = setTimeout(resolve, input.idlePollMs ?? 15e3);
        wait.unref?.();
      });
    }
    if (stopped) return;
    stopped = true;
    input.log(
      `Auto-update: updating kody ${input.selfVersion} to ${current.version}. New runs go to the next context in the chain until it is back.`
    );
    input.onReady(current, forced);
  };
  const check = async () => {
    const setting = await input.setting().catch(() => ({ enabled: true, source: "default" }));
    if (setting.enabled !== lastEnabled) {
      lastEnabled = setting.enabled;
      if (setting.source !== "source-build")
        input.log(
          setting.enabled ? `Auto-update is on (kody ${input.selfVersion}; checks every ~4h). Turn it off with: kody daemon auto-update off` : `Auto-update is off${setting.source === "env" ? ` (${autoUpdateEnvVar})` : ""}. Turn it on with: kody daemon auto-update on`
        );
    }
    const result = await checkForUpdate({
      selfVersion: input.selfVersion,
      enabled: setting.enabled,
      ...input.store ? { store: input.store } : {},
      ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
      ...input.deps ? { deps: input.deps } : {}
    });
    const line = result.kind === "failed" ? `Auto-update: could not update to ${result.version}: ${result.error}. Staying on ${input.selfVersion}; retrying later.` : result.kind === "backoff" ? `Auto-update: ${result.version} failed before; next try after ${result.until}.` : result.kind === "busy" ? `Auto-update: another kody process is installing an update. Checking again later.` : result.kind === "up-to-date" && result.skippedBad ? `Auto-update: kody ${result.latest} failed to start on this machine before, so it is skipped. Staying on ${input.selfVersion} until a newer release.` : result.kind === "up-to-date" ? `Auto-update: checked npm; kody ${input.selfVersion} is current (latest is ${result.latest}).` : "";
    if (line && line !== reported) input.log(line);
    reported = line;
    return result;
  };
  const tick = async () => {
    if (stopped) return;
    running ??= check().finally(() => {
      running = null;
    });
    let result;
    try {
      result = await running;
    } catch (error) {
      input.log(
        `Auto-update: check failed: ${error instanceof Error ? error.message : String(error)}. Staying on ${input.selfVersion}; retrying later.`
      );
      schedule(input.intervalMs ?? nextCheckDelay(false));
      return;
    }
    if (result.kind === "ready" && !stopped) {
      await waitForIdle(result.current);
      return;
    }
    schedule(input.intervalMs ?? nextCheckDelay(false));
  };
  schedule(input.firstDelayMs ?? nextCheckDelay(true));
  return {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
    checkNow: async () => {
      running ??= check().finally(() => {
        running = null;
      });
      return await running;
    }
  };
}

// src/execution-context/runner-lock.ts
import { execFileSync } from "node:child_process";
import { randomBytes as randomBytes2 } from "node:crypto";
import {
  linkSync,
  mkdirSync as mkdirSync2,
  readFileSync as readFileSync2,
  renameSync as renameSync2,
  rmSync as rmSync2,
  statSync as statSync2,
  writeFileSync as writeFileSync2
} from "node:fs";
import { uptime } from "node:os";
import { dirname as dirname2 } from "node:path";
import psList from "ps-list";
var launcherEnvVar = "KODY_DAEMON_LAUNCHER";
var unreadableGraceMs = 1e4;
function lockPathFor(statePath) {
  return statePath.replace(/daemon\.json$/, "daemon.lock");
}
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function commandOf(pid) {
  if (process.platform === "win32") return windowsCommandLine(pid);
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2e3
    }).trim();
  } catch {
    return null;
  }
}
function isLiveHolder(holder, check = {}) {
  if (!(check.isAlive ?? isAlive)(holder.pid)) return false;
  if (holder.pid === process.pid) return true;
  const startedAt = Date.parse(holder.startedAt);
  const bootTimeMs = check.bootTimeMs ?? Date.now() - uptime() * 1e3;
  if (Number.isFinite(startedAt) && startedAt < bootTimeMs - 6e4) {
    return false;
  }
  const command = (check.commandOf ?? commandOf)(holder.pid);
  return command === null || /\bdaemon\b/.test(command);
}
function readLock(path) {
  let text;
  try {
    text = readFileSync2(path, "utf8");
  } catch (error) {
    return error.code === "ENOENT" ? "missing" : "unreadable";
  }
  try {
    const holder = JSON.parse(text);
    return typeof holder?.pid === "number" ? holder : "malformed";
  } catch {
    return "malformed";
  }
}
function readHolder(path) {
  const read = readLock(path);
  return typeof read === "object" ? read : null;
}
function sameHolder(a, b) {
  return a.pid === b.pid && a.startedAt === b.startedAt;
}
function runnerLockHolder(path, check = {}) {
  const holder = readHolder(path);
  return holder && isLiveHolder(holder, check) ? holder : null;
}
function acquireRunnerLock(path, info, check = {}) {
  const mine = { ...info, pid: info.pid ?? process.pid };
  mkdirSync2(dirname2(path), { recursive: true, mode: 448 });
  const unique = () => `${process.pid}-${randomBytes2(4).toString("hex")}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const temp = `${path}.${unique()}.tmp`;
    writeFileSync2(temp, `${JSON.stringify(mine)}
`, { mode: 384 });
    try {
      linkSync(temp, path);
      return {
        ok: true,
        release: () => {
          const holder3 = readHolder(path);
          if (holder3 && sameHolder(holder3, mine)) rmSync2(path, { force: true });
        }
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      rmSync2(temp, { force: true });
    }
    const read = readLock(path);
    if (read === "missing") continue;
    const holder2 = typeof read === "object" ? read : null;
    if (read === "unreadable") {
      return {
        ok: false,
        holder: {
          pid: 0,
          version: "unknown",
          launcher: "terminal",
          startedAt: "unreadable"
        }
      };
    }
    if (!holder2) {
      let ageMs = Infinity;
      try {
        ageMs = Date.now() - statSync2(path).mtimeMs;
      } catch {
        continue;
      }
      if (ageMs < unreadableGraceMs) {
        return {
          ok: false,
          holder: {
            pid: 0,
            version: "unknown",
            launcher: "terminal",
            startedAt: new Date(Date.now() - ageMs).toISOString()
          }
        };
      }
    } else if (holder2.pid !== mine.pid && isLiveHolder(holder2, check)) {
      return { ok: false, holder: holder2 };
    }
    const aside = `${path}.${unique()}.stale`;
    try {
      renameSync2(path, aside);
    } catch {
      continue;
    }
    const moved = readHolder(aside);
    if (moved && (!holder2 || !sameHolder(moved, holder2)) && moved.pid !== mine.pid && isLiveHolder(moved, check)) {
      try {
        linkSync(aside, path);
      } catch {
      }
      rmSync2(aside, { force: true });
      return { ok: false, holder: moved };
    }
    rmSync2(aside, { force: true });
  }
  const holder = readHolder(path);
  if (holder) return { ok: false, holder };
  throw new Error(`Could not take the runner lock ${path}.`);
}
function describeLauncher(launcher) {
  if (launcher === "systemd") return "the systemd service";
  if (launcher === "launchd") return "the launchd service";
  if (launcher === "taskscheduler") return "the Task Scheduler task";
  if (launcher === "desktop") return "the Kody desktop app";
  return "a terminal";
}
function describeHolder(holder) {
  if (holder.pid === 0 && holder.startedAt === "unreadable") {
    return "a daemon of another user holds the lock (this user cannot read it)";
  }
  if (holder.pid === 0) {
    return `another daemon is taking the lock right now (since ${holder.startedAt})`;
  }
  return `pid ${holder.pid}, kody ${holder.version}, started by ${describeLauncher(holder.launcher)} at ${holder.startedAt}`;
}
async function otherLocalDaemons(input) {
  let processes;
  try {
    processes = await (input.listProcesses ?? psList)();
  } catch {
    return [];
  }
  const skip = /* @__PURE__ */ new Set([process.pid, process.ppid, ...input.exclude ?? []]);
  return processes.filter(
    (entry) => !skip.has(entry.pid) && typeof entry.cmd === "string" && /\bdaemon\b/.test(entry.cmd) && entry.cmd.includes(input.ecid) && /kody|@kodycodes/.test(entry.cmd)
  );
}

// src/execution-context/health.ts
import { Worker } from "node:worker_threads";
var healthWriteMs = 3e4;
var staleStateMs = 3 * healthWriteMs;
var defaultMaxHeartbeatAgeMs = 12e4;
function connectionState(connection, now = Date.now()) {
  return {
    connected: connection.connected,
    since: new Date(connection.since).toISOString(),
    lastHeardAt: connection.lastHeardAt === null ? null : new Date(connection.lastHeardAt).toISOString(),
    updatedAt: new Date(now).toISOString()
  };
}
var seconds = (ms) => Math.max(0, Math.round(ms / 1e3));
function daemonHealth(input) {
  const now = input.now ?? Date.now();
  const maxAgeMs = input.maxHeartbeatAgeMs ?? defaultMaxHeartbeatAgeMs;
  const { state } = input;
  const connection = state?.connection;
  const heardMs = connection?.lastHeardAt ? now - Date.parse(connection.lastHeardAt) : null;
  const base = {
    pid: state?.pid ?? null,
    version: state?.version ?? null,
    connected: connection?.connected ?? false,
    lastHeartbeatAt: connection?.lastHeardAt ?? null,
    lastHeartbeatAgeSeconds: heardMs === null ? null : seconds(heardMs),
    maxHeartbeatAgeSeconds: seconds(maxAgeMs)
  };
  const bad = (reason, message) => ({
    ...base,
    healthy: false,
    reason,
    message
  });
  if (!state || !input.alive(state.pid)) {
    return bad("not-running", "No kody daemon is running for this context.");
  }
  if (!connection) {
    return bad(
      "no-health-data",
      `The running daemon (kody ${state.version}) does not report its connection. Update it with: kody update`
    );
  }
  const stateAgeMs = now - Date.parse(connection.updatedAt);
  if (stateAgeMs > staleStateMs) {
    return bad(
      "stalled",
      `The daemon process (pid ${state.pid}) has not reported for ${seconds(stateAgeMs)}s: it is frozen or stuck. Restart it.`
    );
  }
  const quietMs = heardMs ?? now - Date.parse(state.startedAt);
  if (quietMs > maxAgeMs) {
    return connection.connected ? bad(
      "heartbeat-stale",
      `Connected, but Kody was last heard ${seconds(quietMs)}s ago.`
    ) : bad(
      "disconnected",
      `Not connected to Kody for ${seconds(quietMs)}s (reconnecting).`
    );
  }
  return {
    ...base,
    healthy: true,
    reason: "ok",
    message: connection.connected ? `Connected. Kody was last heard ${seconds(quietMs)}s ago.` : `Reconnecting. Kody was last heard ${seconds(quietMs)}s ago.`
  };
}
var watchdogSource = `
const { workerData } = require('node:worker_threads')
const beats = new Int32Array(workerData.beats)
let seen = Atomics.load(beats, 0)
let missed = 0
const timer = setInterval(() => {
	const now = Atomics.load(beats, 0)
	if (now !== seen) {
		seen = now
		missed = 0
		return
	}
	missed += 1
	if (missed < workerData.ticks) return
	try {
		require('node:fs').writeSync(2, workerData.message)
	} catch {}
	clearInterval(timer)
	try {
		process.kill(process.pid, 'SIGKILL')
	} catch {}
}, workerData.tickMs)
`;
function startLoopWatchdog(input = {}) {
  const tickMs = input.tickMs ?? 5e3;
  const stallMs = input.stallMs ?? 5 * 6e4;
  const shared = new SharedArrayBuffer(4);
  const beats = new Int32Array(shared);
  const worker = new Worker(watchdogSource, {
    eval: true,
    // No inherited loaders or flags: the watchdog must not depend on the main thread.
    execArgv: [],
    workerData: {
      beats: shared,
      tickMs,
      ticks: Math.max(1, Math.ceil(stallMs / tickMs)),
      message: `kody daemon: the event loop has been stuck for ${Math.round(stallMs / 1e3)}s. Exiting so the service manager or container restarts kody.
`
    }
  });
  worker.unref();
  worker.on("error", () => {
  });
  const beat = setInterval(() => Atomics.add(beats, 0, 1), tickMs);
  beat.unref();
  return () => {
    clearInterval(beat);
    void worker.terminate();
  };
}

// src/execution-context/service-commands.ts
import { spawn as spawn2, spawnSync } from "node:child_process";
import {
  existsSync as existsSync5,
  readFileSync as readFileSync6,
  readdirSync as readdirSync2,
  rmSync as rmSync4,
  writeFileSync as writeFileSync5
} from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as sleep2 } from "node:timers/promises";

// src/execution-context/keystore.ts
import {
  createCipheriv,
  createDecipheriv,
  randomBytes as randomBytes3,
  scryptSync
} from "node:crypto";
import {
  chmodSync,
  existsSync as existsSync3,
  mkdirSync as mkdirSync3,
  readFileSync as readFileSync3,
  renameSync as renameSync3,
  writeFileSync as writeFileSync3
} from "node:fs";
import { dirname as dirname3, join as join2 } from "node:path";
var contextKeyPassphraseEnvVar = "KODY_CONTEXT_KEY_PASSPHRASE";
function contextsDir(apiUrl) {
  return join2(dirname3(apiTokenFileStorePath(apiUrl)), "contexts");
}
function contextDir(apiUrl, ecid) {
  if (!/^ec_[A-Za-z0-9_-]+$/.test(ecid)) {
    throw new Error(`Not an execution context id: ${ecid}`);
  }
  return join2(contextsDir(apiUrl), ecid);
}
function contextWorkersDir(apiUrl, ecid) {
  return join2(contextDir(apiUrl, ecid), "workers");
}
function resolveWrappingKey(input) {
  const env = input.env ?? process.env;
  const passphrase = env[contextKeyPassphraseEnvVar];
  if (passphrase) {
    return {
      kind: "passphrase",
      key: async (salt) => scryptSync(passphrase, salt ?? Buffer.alloc(16), 32, {
        N: 1 << 15,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024
      })
    };
  }
  const account = `execution-context:${input.ecid}`;
  let entry;
  try {
    entry = input.keyringFactory ? input.keyringFactory(account) : createAsyncKeyringEntry(account);
  } catch {
    throw noWrappingKeyError();
  }
  return {
    kind: "keyring",
    key: async () => {
      let stored = null;
      try {
        stored = await entry.getPassword();
      } catch (error) {
        if (error instanceof KeychainTimeoutError) throw error;
        stored = null;
      }
      if (stored) return Buffer.from(stored, "base64url");
      if (!input.create) {
        throw new Error(
          "The key for this execution context is missing from the OS keyring. Re-register the machine with `kody context register`."
        );
      }
      const fresh = randomBytes3(32);
      try {
        await entry.setPassword(fresh.toString("base64url"));
      } catch (error) {
        if (error instanceof KeychainTimeoutError) throw error;
        throw noWrappingKeyError();
      }
      return fresh;
    }
  };
}
function fileWrappingKeyPath(apiUrl, ecid) {
  return join2(contextDir(apiUrl, ecid), "wrapping-key");
}
function fileWrappingKey(input) {
  const path = fileWrappingKeyPath(input.apiUrl, input.ecid);
  return {
    kind: "file",
    key: async () => {
      if (existsSync3(path)) {
        return Buffer.from(readFileSync3(path, "utf8").trim(), "base64url");
      }
      if (!input.create) {
        throw new Error(
          `The file key for this execution context is missing (${path}). Re-register the machine with \`kody connect\`.`
        );
      }
      const fresh = randomBytes3(32);
      mkdirSync3(dirname3(path), { recursive: true, mode: 448 });
      writeFileSync3(path, `${fresh.toString("base64url")}
`, { mode: 384 });
      chmodSync(path, 384);
      return fresh;
    }
  };
}
function storedKeyWrap(apiUrl, ecid) {
  try {
    const file = JSON.parse(
      readFileSync3(join2(contextDir(apiUrl, ecid), "key.enc"), "utf8")
    );
    return file.wrap;
  } catch {
    return null;
  }
}
function wrappingKeyForStoredContext(input) {
  return storedKeyWrap(input.apiUrl, input.ecid) === "file" ? fileWrappingKey({ ...input, create: false }) : resolveWrappingKey({
    ecid: input.ecid,
    create: false,
    ...input.env ? { env: input.env } : {}
  });
}
async function rewrapContextKey(input) {
  const dir = contextDir(input.apiUrl, input.ecid);
  const keyPath = join2(dir, "key.enc");
  const file = JSON.parse(readFileSync3(keyPath, "utf8"));
  const privateJwk = await decryptPrivateKey(file, input.from);
  const next = `${keyPath}.next`;
  writeFileSync3(
    next,
    JSON.stringify(await encryptPrivateKey(privateJwk, input.to)),
    { mode: 384 }
  );
  chmodSync(next, 384);
  renameSync3(next, keyPath);
}
function noWrappingKeyError() {
  return new Error(
    `No OS keyring is available to protect this machine's execution context key. Set ${contextKeyPassphraseEnvVar} to a strong passphrase and retry.`
  );
}
async function encryptPrivateKey(privateJwk, wrapping) {
  const salt = wrapping.kind === "passphrase" ? randomBytes3(16) : null;
  const key = await wrapping.key(salt);
  const iv = randomBytes3(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(privateJwk), "utf8"),
    cipher.final()
  ]);
  return {
    version: 1,
    wrap: wrapping.kind,
    ...salt ? { salt: salt.toString("base64url") } : {},
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    data: data.toString("base64url")
  };
}
async function decryptPrivateKey(file, wrapping) {
  if (file.wrap !== wrapping.kind) {
    throw new Error(
      file.wrap === "passphrase" ? `This context key is protected by a passphrase. Set ${contextKeyPassphraseEnvVar}.` : file.wrap === "file" ? "This context key is protected by a file key." : `This context key is protected by the OS keyring. Unset ${contextKeyPassphraseEnvVar}.`
    );
  }
  const key = await wrapping.key(
    file.salt ? Buffer.from(file.salt, "base64url") : null
  );
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(file.iv, "base64url")
  );
  decipher.setAuthTag(Buffer.from(file.tag, "base64url"));
  try {
    const plain = Buffer.concat([
      decipher.update(Buffer.from(file.data, "base64url")),
      decipher.final()
    ]);
    return JSON.parse(plain.toString("utf8"));
  } catch {
    throw new Error(
      "Could not decrypt the execution context key. The passphrase, keyring entry, or file key does not match."
    );
  }
}
async function saveContext(input) {
  const dir = contextDir(input.context.apiUrl, input.context.ecid);
  mkdirSync3(dir, { recursive: true, mode: 448 });
  const keyPath = join2(dir, "key.enc");
  writeFileSync3(
    keyPath,
    JSON.stringify(await encryptPrivateKey(input.privateJwk, input.wrapping)),
    { mode: 384 }
  );
  chmodSync(keyPath, 384);
  writeFileSync3(
    join2(dir, "context.json"),
    `${JSON.stringify(input.context, null, 2)}
`,
    { mode: 384 }
  );
}
function renameStoredContext(apiUrl, ecid, name) {
  const stored = readStoredContext(apiUrl, ecid);
  if (!stored || stored.name === name) return;
  const path = join2(contextDir(apiUrl, ecid), "context.json");
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync3(temp, `${JSON.stringify({ ...stored, name }, null, 2)}
`, {
    mode: 384
  });
  renameSync3(temp, path);
}
function readStoredContext(apiUrl, ecid) {
  try {
    return JSON.parse(
      readFileSync3(join2(contextDir(apiUrl, ecid), "context.json"), "utf8")
    );
  } catch {
    return null;
  }
}
async function loadContext(input) {
  const dir = contextDir(input.apiUrl, input.ecid);
  const context = JSON.parse(
    readFileSync3(join2(dir, "context.json"), "utf8")
  );
  const file = JSON.parse(readFileSync3(join2(dir, "key.enc"), "utf8"));
  return { context, privateJwk: await decryptPrivateKey(file, input.wrapping) };
}

// src/execution-context/service.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import {
  existsSync as existsSync4,
  mkdirSync as mkdirSync4,
  readFileSync as readFileSync5,
  realpathSync as realpathSync2,
  renameSync as renameSync4,
  rmSync as rmSync3,
  writeFileSync as writeFileSync4
} from "node:fs";
import { homedir as homedir2, tmpdir, userInfo } from "node:os";
import { dirname as dirname4, join as join3, sep as sep2 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// src/execution-context/service-env.ts
import { readFileSync as readFileSync4 } from "node:fs";
var secretLooking = /(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY)/i;
var managedMarker = "kody daemon env:";
function parseServiceEnvAssignment(text) {
  const equals = text.indexOf("=");
  if (equals <= 0) {
    throw new Error(
      `Expected KEY=VALUE, got ${JSON.stringify(text.slice(0, 64))}. Example: kody daemon env set NODE_OPTIONS=--use-system-ca`
    );
  }
  const key = text.slice(0, equals);
  const value = text.slice(equals + 1);
  validateServiceEnvKey(key);
  if (/[\0\r\n]/.test(value)) {
    throw new Error(`The value for ${key} cannot contain line breaks.`);
  }
  return { key, value };
}
function looksSecret(key) {
  return secretLooking.test(key);
}
function readServiceEnvSync(path = localPolicyPath()) {
  try {
    const parsed = JSON.parse(readFileSync4(path, "utf8"));
    return normalizeServiceEnv(parsed.serviceEnv) ?? {};
  } catch {
    return {};
  }
}
async function saveServiceEnvAssignments(args, policyPath) {
  const set = Object.fromEntries(
    args.map((arg) => {
      const { key, value } = parseServiceEnvAssignment(arg);
      return [key, value];
    })
  );
  await updateServiceEnv({ set, ...policyPath ? { policyPath } : {} });
  return Object.keys(set);
}
async function updateServiceEnv(input) {
  const policyPath = input.policyPath ?? localPolicyPath();
  const current = await readLocalPolicy(policyPath);
  const next = { ...current.serviceEnv, ...input.set };
  for (const key of input.unset ?? []) delete next[key];
  const policy = { ...current };
  if (Object.keys(next).length > 0) policy.serviceEnv = next;
  else delete policy.serviceEnv;
  await writeLocalPolicy(policyPath, policy);
  return policy;
}
function unxml(value) {
  return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function envInUnit(text) {
  if (!text) return {};
  const env = {};
  const plist = text.match(
    /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/
  );
  if (plist) {
    for (const match of plist[1].matchAll(
      /<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g
    )) {
      env[unxml(match[1])] = unxml(match[2]);
    }
    return env;
  }
  for (const line of text.split(/\r?\n/)) {
    const systemd = line.match(/^Environment=(.*)$/);
    if (systemd) {
      const raw = systemd[1].trim();
      const assignments = raw.startsWith('"') ? [
        raw.slice(1, raw.endsWith('"') ? -1 : void 0).replace(/%%/g, "%").replace(/\\(["\\])/g, "$1")
      ] : raw.split(/\s+/);
      for (const assignment of assignments) {
        const equals = assignment.indexOf("=");
        if (equals > 0)
          env[assignment.slice(0, equals)] = assignment.slice(equals + 1);
      }
      continue;
    }
    const powershell2 = line.match(
      /^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*'(.*)'\s*$/
    );
    if (powershell2) env[powershell2[1]] = powershell2[2].replace(/''/g, "'");
  }
  return env;
}
function managedEnvComment(keys) {
  return keys.length > 0 ? `${managedMarker} ${keys.join(",")}` : null;
}
function managedKeysInUnit(text) {
  const match = text?.match(/kody daemon env: ([A-Za-z0-9_,]*)/);
  return match ? match[1].split(",").filter(Boolean) : [];
}
function serviceEnvPlan(input) {
  const inFile = envInUnit(input.existing);
  const managedBefore = managedKeysInUnit(input.existing);
  const handAdded = Object.keys(inFile).filter(
    (key) => !reservedServiceEnvKeys.includes(key) && !(key in input.configured) && !managedBefore.includes(key)
  );
  const extraEnv = { ...input.configured };
  for (const key of handAdded) extraEnv[key] = inFile[key];
  return {
    extraEnv,
    managedKeys: Object.keys(input.configured),
    handAdded,
    ignoreKeys: [
      .../* @__PURE__ */ new Set([
        ...Object.keys(input.configured),
        ...managedBefore,
        ...handAdded
      ])
    ]
  };
}
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function unitWithoutEnv(text, keys) {
  let result = text.replace(/^.*kody daemon env: [A-Za-z0-9_,]*.*\r?\n/m, "");
  for (const key of keys) {
    const name = escapeRegExp(key);
    result = result.replace(new RegExp(`^Environment="?${name}=.*\\r?\\n`, "gm"), "").replace(
      new RegExp(
        `^\\s*<key>${name}</key>\\s*<string>[^<]*</string>\\r?\\n`,
        "gm"
      ),
      ""
    ).replace(new RegExp(`^\\$env:${name}\\s*=.*\\r?\\n`, "gm"), "");
  }
  return result;
}
function handAddedWarning(keys) {
  return `Kept ${keys.join(", ")} in the service file: added by hand, not by kody. Move ${keys.length === 1 ? "it" : "them"} to \`kody daemon env set KEY=VALUE\` so kody manages ${keys.length === 1 ? "it" : "them"}.`;
}

// src/execution-context/service.ts
var serviceEnvVar = "KODY_DAEMON_SERVICE";
var stayStoppedExitCode = 0;
function serviceManagerFor(platform = process.platform) {
  if (platform === "linux") return "systemd";
  if (platform === "darwin") return "launchd";
  if (platform === "win32") return "taskscheduler";
  return null;
}
function isServiceManager(value) {
  return value === "systemd" || value === "launchd" || value === "taskscheduler";
}
var unsupportedPlatformMessage = "Running kody daemon as a background service is supported on Linux (systemd), macOS (launchd), and Windows (Task Scheduler). Keep `kody daemon` running in a terminal on this machine instead.";
function serviceName(ecid) {
  return `kody-daemon-${ecid}`;
}
function launchdLabel(ecid) {
  return `codes.kody.daemon.${ecid}`;
}
function scheduledTaskName(ecid) {
  return `\\Kody\\${serviceName(ecid)}`;
}
function contextStoppedPath(apiUrl, ecid) {
  return join3(contextDir(apiUrl, ecid), "stopped.json");
}
function markContextGoneForGood(apiUrl, ecid, reason) {
  writeJson(contextStoppedPath(apiUrl, ecid), {
    reason: reason === "revoked" ? "Kody revoked this context" : "Kody no longer knows this context (deleted)",
    at: (/* @__PURE__ */ new Date()).toISOString()
  });
}
function isContextGoneForGood(apiUrl, ecid) {
  return existsSync4(contextStoppedPath(apiUrl, ecid));
}
function servicePaths(input) {
  const home = input.home ?? homedir2();
  const env = input.env ?? process.env;
  const dir = contextDir(input.apiUrl, input.ecid);
  return {
    manager: input.manager,
    unitPath: input.manager === "taskscheduler" ? join3(dir, "daemon-task.ps1") : input.manager === "systemd" ? join3(
      env.XDG_CONFIG_HOME || join3(home, ".config"),
      "systemd",
      "user",
      `${serviceName(input.ecid)}.service`
    ) : join3(
      home,
      "Library",
      "LaunchAgents",
      `${launchdLabel(input.ecid)}.plist`
    ),
    logPath: join3(dir, "daemon.log"),
    statePath: join3(dir, "daemon.json"),
    stoppedPath: contextStoppedPath(input.apiUrl, input.ecid),
    stopRequestedPath: join3(dir, "stop-requested.json"),
    workingDir: dir
  };
}
function ephemeralRuntimeReason(entryPath, tmp = tmpdir()) {
  const parts = entryPath.split(/[\\/]+/);
  if (parts.includes("_npx")) return "npx";
  if (parts.some((part) => part === "dlx" || part.startsWith("dlx-"))) {
    return "pnpm dlx";
  }
  if (parts.some((part) => part.startsWith("bunx-"))) return "bunx";
  if (tmp && entryPath.startsWith(tmp + sep2)) return "a temporary directory";
  return null;
}
var npxRefusal = (how) => `This kody CLI is running from ${how}, which is deleted after the command ends, so a background service could not start it again. Install the CLI globally first:
  npm install -g @kodycodes/cli
then run:
  kody daemon install`;
function currentProgram(version) {
  const entry = process.argv[1] ?? "";
  let resolved = entry;
  try {
    resolved = realpathSync2(entry);
  } catch {
  }
  return { node: stableNodePath(process.execPath), entry: resolved, version };
}
function daemonArgs(input) {
  return [
    input.program.entry,
    "daemon",
    "--context",
    input.ecid,
    "--api-url",
    input.apiUrl
  ];
}
function servicePath(input) {
  const platform = input.platform ?? process.platform;
  const dirs = [
    dirname4(input.node),
    ...platform === "darwin" ? ["/opt/homebrew/bin"] : [],
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin"
  ];
  return [...new Set(dirs)].join(platform === "win32" ? ";" : ":");
}
function serviceEnvironment(input) {
  const base = kodyServiceEnvironment(input);
  const extra = Object.entries(input.extraEnv ?? {}).filter(
    ([key]) => !(key in base)
  );
  return { ...base, ...Object.fromEntries(extra) };
}
function kodyServiceEnvironment(input) {
  const env = input.env ?? process.env;
  if (input.paths.manager === "taskscheduler") {
    return {
      [serviceEnvVar]: input.paths.manager,
      ...env.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME } : {}
    };
  }
  return {
    PATH: servicePath({
      node: input.program.node,
      ...input.platform ? { platform: input.platform } : {}
    }),
    [serviceEnvVar]: input.paths.manager,
    ...env.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME } : {}
  };
}
function systemdQuote(value) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
}
function systemdPath(value) {
  return value.replace(/[\n\r]/g, "").replace(/%/g, "%%");
}
function envCommentLines(input, before, after = "") {
  const comment = managedEnvComment(input.managedEnvKeys ?? []);
  return comment ? [`${before}${comment}${after}`] : [];
}
function systemdUnit(input) {
  const env = serviceEnvironment(input);
  return [
    "# Written by `kody daemon install`. Re-run it to repair; remove with `kody daemon uninstall`.",
    ...envCommentLines(input, "# "),
    "[Unit]",
    `Description=Kody execution context ${input.contextName.replace(/[\n\r]/g, " ")} (${input.ecid})`,
    "Documentation=https://kody.codes/docs/execution-contexts",
    "StartLimitIntervalSec=300",
    "StartLimitBurst=5",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${[input.program.node, ...daemonArgs(input)].map(systemdQuote).join(" ")}`,
    `WorkingDirectory=${systemdPath(input.paths.workingDir)}`,
    ...Object.entries(env).map(
      ([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`
    ),
    "Restart=always",
    "RestartSec=10",
    `RestartPreventExitStatus=${stayStoppedExitCode}`,
    "TimeoutStopSec=90",
    `StandardOutput=append:${systemdPath(input.paths.logPath)}`,
    `StandardError=append:${systemdPath(input.paths.logPath)}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    ""
  ].join("\n");
}
function xml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function launchdPlist(input) {
  const env = serviceEnvironment(input);
  const strings = (values) => values.map((value) => `		<string>${xml(value)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by \`kody daemon install\`. Re-run it to repair; remove with \`kody daemon uninstall\`. -->
${envCommentLines(input, "<!-- ", " -->").map((line) => `${line}
`).join("")}<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${xml(launchdLabel(input.ecid))}</string>
	<key>ProgramArguments</key>
	<array>
${strings([input.program.node, ...daemonArgs(input)])}
	</array>
	<key>EnvironmentVariables</key>
	<dict>
${Object.entries(env).map(
    ([key, value]) => `		<key>${xml(key)}</key>
		<string>${xml(value)}</string>`
  ).join("\n")}
	</dict>
	<key>WorkingDirectory</key>
	<string>${xml(input.paths.workingDir)}</string>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ThrottleInterval</key>
	<integer>10</integer>
	<key>ExitTimeOut</key>
	<integer>90</integer>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>StandardOutPath</key>
	<string>${xml(input.paths.logPath)}</string>
	<key>StandardErrorPath</key>
	<string>${xml(input.paths.logPath)}</string>
</dict>
</plist>
`;
}
function powershellQuote(value) {
  return `'${value.replace(/[\n\r]/g, "").replace(/'/g, "''")}'`;
}
function taskSchedulerScript(input) {
  const env = serviceEnvironment(input);
  return [
    "\uFEFF# Written by `kody daemon install`. Re-run it to repair; remove with `kody daemon uninstall`.",
    `# Kody execution context ${input.contextName.replace(/[\n\r]/g, " ")} (${input.ecid})`,
    ...envCommentLines(input, "# "),
    ...Object.entries(env).map(
      ([key, value]) => `$env:${key} = ${powershellQuote(value)}`
    ),
    `Set-Location -LiteralPath ${powershellQuote(input.paths.workingDir)}`,
    "while ($true) {",
    `	& ${[input.program.node, ...daemonArgs(input)].map(powershellQuote).join(" ")}`,
    `	if ($LASTEXITCODE -eq ${stayStoppedExitCode}) { break }`,
    "	Start-Sleep -Seconds 10",
    "}",
    ""
  ].join("\r\n");
}
function windowsUser(env = process.env) {
  const name = env.USERNAME || userInfo().username;
  return env.USERDOMAIN ? `${env.USERDOMAIN}\\${name}` : name;
}
function scheduledTaskXml(input) {
  const user = xml(input.user ?? windowsUser());
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
	<RegistrationInfo>
		<Description>Kody execution context ${xml(input.ecid)}. Written by kody daemon install; remove with kody daemon uninstall.</Description>
		<URI>${xml(scheduledTaskName(input.ecid))}</URI>
	</RegistrationInfo>
	<Triggers>
		<LogonTrigger>
			<Enabled>true</Enabled>
			<UserId>${user}</UserId>
		</LogonTrigger>
	</Triggers>
	<Principals>
		<Principal id="Author">
			<UserId>${user}</UserId>
			<LogonType>InteractiveToken</LogonType>
			<RunLevel>LeastPrivilege</RunLevel>
		</Principal>
	</Principals>
	<Settings>
		<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
		<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
		<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
		<AllowHardTerminate>true</AllowHardTerminate>
		<StartWhenAvailable>true</StartWhenAvailable>
		<RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
		<IdleSettings>
			<StopOnIdleEnd>false</StopOnIdleEnd>
			<RestartOnIdle>false</RestartOnIdle>
		</IdleSettings>
		<AllowStartOnDemand>true</AllowStartOnDemand>
		<Enabled>true</Enabled>
		<Hidden>false</Hidden>
		<RunOnlyIfIdle>false</RunOnlyIfIdle>
		<WakeToRun>false</WakeToRun>
		<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
		<Priority>7</Priority>
		<RestartOnFailure>
			<Interval>PT1M</Interval>
			<Count>3</Count>
		</RestartOnFailure>
	</Settings>
	<Actions Context="Author">
		<Exec>
			<Command>powershell.exe</Command>
			<Arguments>-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File &quot;${xml(input.scriptPath)}&quot;</Arguments>
			<WorkingDirectory>${xml(input.workingDir)}</WorkingDirectory>
		</Exec>
	</Actions>
</Task>
`;
}
function unitFor(input) {
  if (input.paths.manager === "taskscheduler") return taskSchedulerScript(input);
  return input.paths.manager === "systemd" ? systemdUnit(input) : launchdPlist(input);
}
function programInUnit(text, manager) {
  if (manager === "taskscheduler") {
    const line = text.split(/\r?\n/).find((l) => /^\s*& '/.test(l));
    const quoted = [...(line ?? "").matchAll(/'((?:[^']|'')*)'/g)].map(
      (match) => match[1].replace(/''/g, "'")
    );
    return { node: quoted[0] ?? null, entry: quoted[1] ?? null };
  }
  if (manager === "systemd") {
    const line = text.split("\n").find((l) => l.startsWith("ExecStart="));
    const quoted = [...(line ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(
      (match) => match[1].replace(/\\(.)/g, "$1").replace(/%%/g, "%")
    );
    return { node: quoted[0] ?? null, entry: quoted[1] ?? null };
  }
  const args = text.match(
    /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/
  );
  const values = [
    ...(args?.[1] ?? "").matchAll(/<string>([^<]*)<\/string>/g)
  ].map(
    (match) => match[1].replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&")
  );
  return { node: values[0] ?? null, entry: values[1] ?? null };
}
function missingProgram(unitText, manager, exists = existsSync4) {
  const program2 = programInUnit(unitText, manager);
  const missing = [program2.node, program2.entry].filter(
    (path) => !path || !exists(path)
  );
  if (missing.length === 0) return null;
  return {
    code: "program-missing",
    message: `The service starts a program that no longer exists (${missing.join(", ") || "unreadable unit"}), for example because ${nodeUpgradeHint}. It cannot start again until the service file is rewritten.`,
    fix: "kody daemon install"
  };
}
function launchdLoadedNode(printed) {
  const args = /\barguments = \{\s*\n\s*([^\n]+)/.exec(printed)?.[1]?.trim();
  return args || /\bprogram = ([^\n]+)/.exec(printed)?.[1]?.trim() || null;
}
var runCommand = (command, args) => {
  try {
    const stdout = execFileSync2(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 3e4,
      windowsHide: true
    });
    return { ok: true, stdout, stderr: "" };
  } catch (error) {
    const failed = error;
    return {
      ok: false,
      stdout: String(failed.stdout ?? ""),
      stderr: String(failed.stderr ?? failed.message ?? "")
    };
  }
};
function uid() {
  return process.getuid?.() ?? userInfo().uid;
}
function launchdTarget(ecid) {
  return `gui/${uid()}/${launchdLabel(ecid)}`;
}
function readJson(path) {
  try {
    return JSON.parse(readFileSync5(path, "utf8"));
  } catch {
    return null;
  }
}
function writeJson(path, value) {
  mkdirSync4(dirname4(path), { recursive: true, mode: 448 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync4(temp, `${JSON.stringify(value, null, 2)}
`, { mode: 384 });
  try {
    renameSync4(temp, path);
  } catch {
    rmSync3(temp, { force: true });
    writeFileSync4(path, `${JSON.stringify(value, null, 2)}
`, { mode: 384 });
  }
}
function lingerCommand(user = userInfo().username) {
  return `sudo loginctl enable-linger ${user}`;
}
function powershell(run, script) {
  return run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script
  ]);
}
function scheduledTaskState(ecid, run) {
  const name = serviceName(ecid);
  const shown = powershell(
    run,
    `$task = Get-ScheduledTask -TaskPath '\\Kody\\' -TaskName '${name}' -ErrorAction SilentlyContinue; if ($task) { $task.State.ToString() } else { 'Missing' }`
  );
  const state = shown.stdout.trim();
  return { reachable: shown.ok, state: state === "Missing" ? null : state };
}
function endScheduledTask(ecid, statePath, run) {
  run("schtasks.exe", ["/End", "/TN", scheduledTaskName(ecid)]);
  const runtime = readJson(statePath);
  if (!runtime?.pid || runtime.service !== "taskscheduler") return;
  const commandLine = windowsCommandLine(runtime.pid);
  if (commandLine?.includes("daemon") && commandLine.includes(ecid))
    killProcessTree(runtime.pid, "win32");
}
function managerState(input) {
  if (input.manager === "taskscheduler") {
    const { reachable: reachable2, state } = scheduledTaskState(input.ecid, input.run);
    return {
      reachable: reachable2,
      enabled: state !== null && state !== "Disabled",
      running: state === "Running",
      pid: null
    };
  }
  if (input.manager === "systemd") {
    const unit = `${serviceName(input.ecid)}.service`;
    const shown = input.run("systemctl", [
      "--user",
      "show",
      unit,
      "--property=ActiveState,UnitFileState,MainPID"
    ]);
    const props = Object.fromEntries(
      shown.stdout.split("\n").filter(Boolean).map((line) => [
        line.slice(0, line.indexOf("=")),
        line.slice(line.indexOf("=") + 1)
      ])
    );
    const pid2 = Number(props.MainPID);
    return {
      reachable: shown.ok,
      enabled: props.UnitFileState === "enabled",
      running: props.ActiveState === "active" || props.ActiveState === "activating",
      pid: Number.isInteger(pid2) && pid2 > 0 ? pid2 : null
    };
  }
  const printed = input.run("launchctl", ["print", launchdTarget(input.ecid)]);
  const disabled = input.run("launchctl", ["print-disabled", `gui/${uid()}`]);
  const reachable = printed.ok || disabled.ok;
  const pid = Number(printed.stdout.match(/\bpid = (\d+)/)?.[1]);
  const isDisabled = new RegExp(
    `"${launchdLabel(input.ecid).replace(/\./g, "\\.")}" => (true|disabled)`
  ).test(disabled.stdout);
  return {
    reachable,
    loaded: printed.ok,
    enabled: disabled.ok ? !isDisabled : printed.ok ? true : null,
    running: printed.ok && /\bstate = running\b/.test(printed.stdout),
    pid: printed.ok && Number.isInteger(pid) && pid > 0 ? pid : null,
    loadedNode: printed.ok ? launchdLoadedNode(printed.stdout) : null
  };
}
function serviceStatus(input) {
  const run = input.run ?? runCommand;
  const exists = input.fileExists ?? existsSync4;
  const readText2 = input.readText ?? ((path) => {
    try {
      return readFileSync5(path, "utf8");
    } catch {
      return null;
    }
  });
  const manager = serviceManagerFor(input.platform);
  const base = {
    supported: manager !== null,
    manager,
    ecid: input.ecid,
    installed: false,
    enabled: null,
    running: false,
    pid: null,
    runningVersion: null,
    cliVersion: input.cliVersion,
    unitPath: null,
    logPath: null,
    stopped: null,
    stopRequested: null,
    problems: []
  };
  if (!manager) {
    base.problems.push({
      code: "unsupported-platform",
      message: unsupportedPlatformMessage,
      fix: "kody daemon"
    });
    return base;
  }
  if (input.isRoot ?? uid() === 0) {
    base.problems.push({
      code: "running-as-root",
      message: "You are running kody as root. Install the service as the user whose account should run the code, not root.",
      fix: null
    });
  }
  if (!input.ecid) {
    base.problems.push({
      code: "context-missing",
      message: "This machine has no registered execution context.",
      fix: "kody connect --name <name>"
    });
    return base;
  }
  const paths = servicePaths({
    apiUrl: input.apiUrl,
    ecid: input.ecid,
    manager
  });
  base.unitPath = paths.unitPath;
  base.logPath = paths.logPath;
  base.stopped = readJson(paths.stoppedPath);
  const unitText = readText2(paths.unitPath);
  base.installed = unitText !== null;
  if (base.stopped) {
    base.problems.push({
      code: "context-stopped",
      message: `The daemon stopped for good: ${base.stopped.reason} (${base.stopped.at}). Kody will not accept this machine key again.`,
      fix: "kody daemon uninstall, then kody connect --name <name>"
    });
  }
  if (input.keyWrap === "passphrase") {
    base.problems.push({
      code: "key-needs-passphrase",
      message: "This context key is protected by a passphrase, which a background service cannot type. Switch it to a file key (600 permissions) for the service.",
      fix: "kody daemon install --key-storage file"
    });
  }
  if (!base.installed) {
    base.problems.push({
      code: "not-installed",
      message: "The background service is not installed, so the daemon stops with your terminal and does not start after a reboot.",
      fix: "kody daemon install"
    });
    return base;
  }
  const program2 = programInUnit(unitText, manager);
  const missing = missingProgram(unitText, manager, exists);
  if (missing) base.problems.push(missing);
  const ephemeral2 = program2.entry ? ephemeralRuntimeReason(program2.entry, input.tmpDir) : null;
  if (ephemeral2) {
    base.problems.push({
      code: "ephemeral-program",
      message: `The service starts kody from ${ephemeral2}, which does not survive.`,
      fix: "npm install -g @kodycodes/cli && kody daemon install"
    });
  }
  const ignoreEnvKeys = input.ignoreEnvKeys ?? [];
  if (input.expectedUnit && (unitText === null || unitWithoutEnv(input.expectedUnit, ignoreEnvKeys) !== unitWithoutEnv(unitText, ignoreEnvKeys))) {
    base.problems.push({
      code: "unit-outdated",
      message: `The service file differs from what this kody ${input.cliVersion} writes.`,
      fix: "kody daemon install"
    });
  }
  const state = managerState({ manager, ecid: input.ecid, run });
  if ("loadedNode" in state && state.loadedNode && program2.node && state.loadedNode !== program2.node) {
    base.problems.push({
      code: "unit-reload-pending",
      message: `launchd still has the old service definition loaded (it starts ${state.loadedNode}), so a crash or restart starts that until the next login.`,
      fix: "kody daemon install"
    });
  }
  if (manager === "taskscheduler" && !state.reachable) {
    base.problems.push({
      code: "user-manager-unavailable",
      message: "Could not read the scheduled task (Get-ScheduledTask failed in Windows PowerShell).",
      fix: `schtasks /Query /TN ${scheduledTaskName(input.ecid)}`
    });
  }
  if (manager === "systemd") {
    if (!state.reachable) {
      base.problems.push({
        code: "user-manager-unavailable",
        message: "systemctl --user is not reachable. The service needs a systemd user manager (log in once as this user, or enable lingering).",
        fix: lingerCommand()
      });
    }
    const linger = run("loginctl", [
      "show-user",
      userInfo().username,
      "--property=Linger",
      "--value"
    ]);
    const value = linger.stdout.trim();
    if (value === "no") {
      base.problems.push({
        code: "linger-disabled",
        message: "Lingering is off: the daemon stops when you log out and does not start at boot until you log in. An administrator can turn it on (do not run kody itself with sudo).",
        fix: lingerCommand()
      });
    } else if (value !== "yes") {
      base.problems.push({
        code: "linger-unknown",
        message: "Could not read whether lingering is on (loginctl failed).",
        fix: `loginctl show-user ${userInfo().username} --property=Linger`
      });
    }
  }
  if (manager === "launchd" && !state.reachable) {
    base.problems.push({
      code: "user-manager-unavailable",
      message: "launchd GUI session is not reachable (for example over SSH with nobody logged in at the Mac). The service starts at the next login.",
      fix: "kody daemon install (from a logged-in Mac session)"
    });
  }
  base.enabled = state.enabled;
  base.running = state.running;
  base.pid = state.pid;
  if (state.enabled === false && !base.stopped) {
    base.problems.push({
      code: "not-enabled",
      message: "The service is installed but not enabled, so it will not start at boot or login.",
      fix: "kody daemon install"
    });
  }
  if ("loaded" in state && state.reachable && !state.loaded && state.enabled === true && !base.stopped) {
    base.problems.push({
      code: "not-loaded",
      message: "The service is installed but not loaded in launchd.",
      fix: "kody daemon restart (or kody daemon install)"
    });
  }
  if (!state.running && !base.stopped) {
    base.stopRequested = readJson(paths.stopRequestedPath);
  }
  if (!state.running && !base.stopped && !base.stopRequested && !(manager === "launchd" && !state.reachable)) {
    base.problems.push({
      code: "not-running",
      message: "The service is not running.",
      fix: "kody daemon restart (and kody daemon logs to see why it stopped)"
    });
  }
  const runtime = readJson(paths.statePath);
  if (state.running && runtime && (state.pid === null || runtime.pid === state.pid)) {
    base.runningVersion = runtime.version;
    if (compareVersions(runtime.version, input.cliVersion) < 0) {
      base.problems.push({
        code: "restart-pending",
        message: `The service runs kody ${runtime.version}; this CLI is ${input.cliVersion}.`,
        fix: "kody daemon install"
      });
    }
  }
  return base;
}
function formatServiceStatus(status, contextName) {
  const lines = [
    `Kody daemon service${contextName ? ` for ${contextName}` : ""}${status.ecid ? ` (${status.ecid})` : ""}`
  ];
  if (status.supported) {
    lines.push(
      `  Status: ${!status.installed ? "not installed" : status.running ? `running${status.pid ? ` (pid ${status.pid})` : ""}${status.runningVersion ? `, kody ${status.runningVersion}` : ""}` : status.stopped ? "stopped for good" : status.stopRequested ? `stopped (kody daemon stop, ${status.stopRequested.at}); start it with: kody daemon start` : status.problems.some((p) => p.code === "not-loaded") ? "not loaded in launchd" : "not running (crashed or failed to start)"}`
    );
    if (status.installed) {
      lines.push(
        `  Manager: ${status.manager}${status.enabled ? ", starts at boot/login" : ""}`
      );
    }
    if (status.unitPath && status.installed)
      lines.push(`  Unit: ${status.unitPath}`);
    if (status.logPath && status.installed)
      lines.push(`  Logs: ${status.logPath} (kody daemon logs)`);
  }
  if (status.problems.length === 0) lines.push("  No problems found.");
  for (const problem of status.problems) {
    lines.push(`  [${problem.code}] ${problem.message}`);
    if (problem.fix) lines.push(`    Fix: ${problem.fix}`);
  }
  return lines.join("\n");
}
var launchdUnloadPollMs = 200;
var launchdUnloadMaxAttempts = 150;
var launchdBootstrapRetryDelaysMs = [100, 200, 400, 800, 1e3];
function isTransientLaunchdBootstrapError(stderr) {
  return /(?:operation )?(?:already|now) in progress|\b5:\s*Input\/output error\b|\b(?:36|37):\s/i.test(
    stderr
  );
}
function isNoGuiSessionError(stderr) {
  return /domain does not support|could not find domain|no such process|\b125:/i.test(
    stderr
  );
}
async function waitForLaunchdUnload(run, target, delay) {
  for (let attempt = 0; attempt < launchdUnloadMaxAttempts; attempt++) {
    if (!run("launchctl", ["print", target]).ok) return true;
    await delay(launchdUnloadPollMs);
  }
  return !run("launchctl", ["print", target]).ok;
}
async function bootstrapLaunchd(input) {
  let result = input.run("launchctl", [
    "bootstrap",
    input.domain,
    input.unitPath
  ]);
  for (const delayMs of launchdBootstrapRetryDelaysMs) {
    if (result.ok || !isTransientLaunchdBootstrapError(result.stderr)) break;
    await input.delay(delayMs);
    result = input.run("launchctl", ["bootstrap", input.domain, input.unitPath]);
  }
  return result;
}
async function launchdKickstartOrBootstrap(input) {
  const target = launchdTarget(input.ecid);
  const kickstartArgs = input.kill ? ["kickstart", "-k", target] : ["kickstart", target];
  const kickstarted = input.run("launchctl", kickstartArgs);
  if (kickstarted.ok || !input.unitPath) return kickstarted;
  const printed = input.run("launchctl", ["print", target]);
  if (printed.ok) return kickstarted;
  input.run("launchctl", ["enable", target]);
  return await bootstrapLaunchd({
    run: input.run,
    domain: `gui/${uid()}`,
    unitPath: input.unitPath,
    delay: input.delay
  });
}
async function installService(input) {
  const run = input.run ?? runCommand;
  const delay = input.delay ?? ((ms) => sleep(ms));
  const warnings = [];
  let previous = null;
  try {
    previous = readFileSync5(input.paths.unitPath, "utf8");
  } catch {
  }
  const changed = previous !== input.unit;
  mkdirSync4(dirname4(input.paths.unitPath), { recursive: true });
  mkdirSync4(input.paths.workingDir, { recursive: true, mode: 448 });
  if (changed) writeFileSync4(input.paths.unitPath, input.unit, { mode: 420 });
  rmSync3(input.paths.stoppedPath, { force: true });
  rmSync3(input.paths.stopRequestedPath, { force: true });
  const must = (command, args, what) => {
    const result = run(command, args);
    if (!result.ok) {
      throw new Error(
        `Could not ${what}: ${command} ${args.join(" ")} failed. ${result.stderr.trim()}`
      );
    }
    return result;
  };
  if (input.paths.manager === "systemd") {
    const unit = `${serviceName(input.ecid)}.service`;
    must("systemctl", ["--user", "daemon-reload"], "reload systemd");
    must("systemctl", ["--user", "enable", unit], "enable the service");
    run("systemctl", ["--user", "reset-failed", unit]);
    const active = run("systemctl", ["--user", "is-active", unit]).stdout.trim() === "active";
    if (!active)
      must("systemctl", ["--user", "start", unit], "start the service");
    else if (changed || input.restart)
      must("systemctl", ["--user", "restart", unit], "restart the service");
    return {
      changed,
      restarted: active && (changed || input.restart),
      launched: !active || changed || input.restart,
      warnings
    };
  }
  if (input.paths.manager === "taskscheduler") {
    const name = scheduledTaskName(input.ecid);
    const definition = scheduledTaskXml({
      ecid: input.ecid,
      scriptPath: input.paths.unitPath,
      workingDir: input.paths.workingDir
    });
    const xmlPath = input.paths.unitPath.replace(/\.ps1$/, ".xml");
    writeFileSync4(xmlPath, Buffer.from(`\uFEFF${definition}`, "utf16le"));
    must(
      "schtasks.exe",
      ["/Create", "/TN", name, "/XML", xmlPath, "/F"],
      "register the scheduled task"
    );
    rmSync3(xmlPath, { force: true });
    const running = scheduledTaskState(input.ecid, run).state === "Running";
    if (running && (changed || input.restart)) {
      endScheduledTask(input.ecid, input.paths.statePath, run);
    }
    if (!running || changed || input.restart)
      must("schtasks.exe", ["/Run", "/TN", name], "start the scheduled task");
    return {
      changed,
      restarted: running && (changed || input.restart),
      launched: !running || changed || input.restart,
      warnings
    };
  }
  const target = launchdTarget(input.ecid);
  const printed = run("launchctl", ["print", target]);
  const loaded = printed.ok;
  run("launchctl", ["enable", target]);
  const loadedNode = loaded ? launchdLoadedNode(printed.stdout) : null;
  const stale = loadedNode !== null && loadedNode !== programInUnit(input.unit, "launchd").node;
  if (loaded && !changed && !stale) {
    const running = /\bstate = running\b/.test(printed.stdout);
    if (input.restart)
      must("launchctl", ["kickstart", "-k", target], "restart the service");
    else if (!running)
      must("launchctl", ["kickstart", target], "start the service");
    return {
      changed,
      restarted: running && input.restart,
      launched: !running || input.restart,
      warnings
    };
  }
  const domain = `gui/${uid()}`;
  if (loaded) {
    run("launchctl", ["bootout", target]);
    await waitForLaunchdUnload(run, target, delay);
  }
  const booted = await bootstrapLaunchd({
    run,
    domain,
    unitPath: input.paths.unitPath,
    delay
  });
  if (!booted.ok) {
    const detail = booted.stderr.trim() || "unknown error";
    const noGuiSession = !loaded && (isNoGuiSessionError(booted.stderr) || !run("launchctl", ["print", domain]).ok);
    warnings.push(
      noGuiSession ? `launchctl bootstrap failed (${detail}). Over SSH with nobody logged in at the Mac, the service starts at the next login (or run \`kody daemon install\` from a logged-in session).` : `launchctl bootstrap failed (${detail}). The service was not loaded or started. Run \`kody daemon install\` to retry.`
    );
    return {
      changed: changed || stale,
      restarted: false,
      launched: false,
      failed: true,
      warnings
    };
  }
  return {
    changed: changed || stale,
    restarted: loaded,
    launched: true,
    warnings
  };
}
async function restartService(input) {
  const run = input.run ?? runCommand;
  const delay = input.delay ?? ((ms) => sleep(ms));
  if (input.manager === "taskscheduler") {
    if (input.statePath) endScheduledTask(input.ecid, input.statePath, run);
    const started = run("schtasks.exe", [
      "/Run",
      "/TN",
      scheduledTaskName(input.ecid)
    ]);
    if (!started.ok)
      throw new Error(`Could not restart the service: ${started.stderr.trim()}`);
    return;
  }
  const result = input.manager === "systemd" ? (run("systemctl", [
    "--user",
    "reset-failed",
    `${serviceName(input.ecid)}.service`
  ]), run("systemctl", [
    "--user",
    "restart",
    `${serviceName(input.ecid)}.service`
  ])) : await launchdKickstartOrBootstrap({
    ecid: input.ecid,
    ...input.unitPath ? { unitPath: input.unitPath } : {},
    kill: true,
    run,
    delay
  });
  if (!result.ok)
    throw new Error(`Could not restart the service: ${result.stderr.trim()}`);
}
async function startService(input) {
  const run = input.run ?? runCommand;
  const delay = input.delay ?? ((ms) => sleep(ms));
  const unit = `${serviceName(input.ecid)}.service`;
  if (input.manager === "taskscheduler") {
    const name = scheduledTaskName(input.ecid);
    run("schtasks.exe", ["/Change", "/TN", name, "/ENABLE"]);
    const started = run("schtasks.exe", ["/Run", "/TN", name]);
    if (!started.ok)
      throw new Error(`Could not start the service: ${started.stderr.trim()}`);
    return;
  }
  const result = input.manager === "systemd" ? (run("systemctl", ["--user", "reset-failed", unit]), run("systemctl", ["--user", "start", unit])) : (run("launchctl", ["enable", launchdTarget(input.ecid)]), await launchdKickstartOrBootstrap({
    ecid: input.ecid,
    ...input.unitPath ? { unitPath: input.unitPath } : {},
    kill: false,
    run,
    delay
  }));
  if (!result.ok)
    throw new Error(`Could not start the service: ${result.stderr.trim()}`);
}
function stopService(input) {
  const run = input.run ?? runCommand;
  if (input.manager === "taskscheduler") {
    if (input.statePath) endScheduledTask(input.ecid, input.statePath, run);
    else run("schtasks.exe", ["/End", "/TN", scheduledTaskName(input.ecid)]);
    return;
  }
  const result = input.manager === "systemd" ? run("systemctl", [
    "--user",
    "stop",
    `${serviceName(input.ecid)}.service`
  ]) : run("launchctl", ["kill", "SIGTERM", launchdTarget(input.ecid)]);
  if (!result.ok)
    throw new Error(`Could not stop the service: ${result.stderr.trim()}`);
}
function uninstallService(input) {
  const run = input.run ?? runCommand;
  if (input.paths.manager === "systemd") {
    const unit = `${serviceName(input.ecid)}.service`;
    run("systemctl", ["--user", "disable", "--now", unit]);
    rmSync3(input.paths.unitPath, { force: true });
    run("systemctl", ["--user", "daemon-reload"]);
    run("systemctl", ["--user", "reset-failed", unit]);
  } else if (input.paths.manager === "taskscheduler") {
    endScheduledTask(input.ecid, input.paths.statePath, run);
    run("schtasks.exe", ["/Delete", "/TN", scheduledTaskName(input.ecid), "/F"]);
    rmSync3(input.paths.unitPath, { force: true });
  } else {
    run("launchctl", ["bootout", launchdTarget(input.ecid)]);
    rmSync3(input.paths.unitPath, { force: true });
  }
}
function disableOwnService(input) {
  const run = input.run ?? runCommand;
  if (input.manager === "systemd") {
    run("systemctl", [
      "--user",
      "disable",
      `${serviceName(input.ecid)}.service`
    ]);
  } else if (input.manager === "taskscheduler") {
    run("schtasks.exe", [
      "/Change",
      "/TN",
      scheduledTaskName(input.ecid),
      "/DISABLE"
    ]);
  } else {
    run("launchctl", ["disable", launchdTarget(input.ecid)]);
  }
}
function rotateLog(path, maxBytes = 10 * 1024 * 1024) {
  try {
    const text = readFileSync5(path);
    if (text.byteLength <= maxBytes) return;
    writeFileSync4(`${path}.1`, text, { mode: 384 });
    writeFileSync4(path, "", { mode: 384 });
  } catch {
  }
}

// src/execution-context/service-commands.ts
function terminalConfirm() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  return async (question, defaultYes) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout
    });
    try {
      const answer = await new Promise(
        (resolve) => rl.question(
          `${question} ${defaultYes ? "[Y/n]" : "[y/N]"} `,
          (line) => resolve(line.trim().toLowerCase())
        )
      );
      if (!answer) return defaultYes;
      return answer === "y" || answer === "yes";
    } finally {
      rl.close();
    }
  };
}
function storedContextIds(apiUrl) {
  try {
    return readdirSync2(contextsDir(apiUrl)).filter((entry) => entry.startsWith("ec_")).sort();
  } catch {
    return [];
  }
}
function liveStoredContextIds(apiUrl) {
  return storedContextIds(apiUrl).filter(
    (id) => !isContextGoneForGood(apiUrl, id)
  );
}
function localContextId(apiUrl, ref) {
  const ids = storedContextIds(apiUrl);
  const live = liveStoredContextIds(apiUrl);
  if (!ref) return live[0] ?? ids[0] ?? null;
  if (ids.includes(ref)) return ref;
  const named = (list) => {
    let match;
    for (const id of list) {
      const context = readStoredContext(apiUrl, id);
      if (context?.name !== ref) continue;
      const registeredAt = context.registeredAt ?? 0;
      if (!match || registeredAt > match.registeredAt)
        match = { id, registeredAt };
    }
    return match?.id;
  };
  return named(live) ?? named(ids) ?? null;
}
function forgetLocalContext(env, ecid) {
  const manager = serviceManagerFor(env.platform);
  if (manager) {
    const paths = servicePaths({ apiUrl: env.apiUrl, ecid, manager });
    if (existsSync5(paths.unitPath)) {
      uninstallService({ paths, ecid, ...env.run ? { run: env.run } : {} });
    }
  }
  rmSync4(contextDir(env.apiUrl, ecid), { recursive: true, force: true });
  clearPackageGraphCache();
}
function forgetGoneContextsNamed(env, input) {
  const forgotten = [];
  for (const ecid of storedContextIds(env.apiUrl)) {
    if (ecid === input.keep) continue;
    const stored = readStoredContext(env.apiUrl, ecid);
    if (!stored || !input.credentialAccount || stored.credentialAccount !== input.credentialAccount || stored.orgSlug !== input.orgSlug)
      continue;
    const marked = isContextGoneForGood(env.apiUrl, ecid);
    const liveName = input.live?.get(ecid);
    if (liveName !== void 0 && !marked) {
      renameStoredContext(env.apiUrl, ecid, liveName);
      continue;
    }
    const replaced = stored.name === input.name && (marked || input.live !== null);
    if (!replaced) continue;
    forgetLocalContext(env, ecid);
    forgotten.push(ecid);
  }
  return forgotten;
}
function program(env) {
  const current = currentProgram(env.clientVersion);
  return {
    ...current,
    ...env.entryPath ? { entry: env.entryPath } : {},
    ...env.nodePath ? { node: env.nodePath } : {}
  };
}
function ephemeral(env) {
  return ephemeralRuntimeReason(
    program(env).entry,
    ...env.tmpDir === void 0 ? [] : [env.tmpDir]
  );
}
function isRoot(env) {
  return env.isRoot ?? process.getuid?.() === 0;
}
function readText(path) {
  try {
    return readFileSync6(path, "utf8");
  } catch {
    return null;
  }
}
function expectedUnit(env, ecid, manager, programOverride) {
  const paths = servicePaths({ apiUrl: env.apiUrl, ecid, manager });
  const existing = readText(paths.unitPath);
  const context = readStoredContext(env.apiUrl, ecid);
  const envPlan = serviceEnvPlan({
    existing,
    configured: readServiceEnvSync()
  });
  return {
    paths,
    existing,
    envPlan,
    unit: unitFor({
      ...Object.keys(envPlan.extraEnv).length > 0 ? { extraEnv: envPlan.extraEnv } : {},
      ...envPlan.managedKeys.length > 0 ? { managedEnvKeys: envPlan.managedKeys } : {},
      ecid,
      contextName: context?.name ?? ecid,
      apiUrl: env.apiUrl,
      program: programOverride ?? program(env),
      paths,
      ...env.platform ? { platform: env.platform } : {}
    })
  };
}
function runtimeState(path) {
  try {
    return JSON.parse(readFileSync6(path, "utf8"));
  } catch {
    return null;
  }
}
async function ensureServiceKey(env, ecid, keyStorage) {
  const wrap = storedKeyWrap(env.apiUrl, ecid);
  if (wrap === "file") return;
  if (wrap === "passphrase" && keyStorage === "keyring") {
    throw new Error(
      "A passphrase-protected context cannot run as a service with --key-storage keyring. Re-run with --key-storage file."
    );
  }
  if (keyStorage !== void 0 && keyStorage !== "file" && keyStorage !== "keyring") {
    throw new Error("--key-storage must be keyring or file.");
  }
  let current;
  try {
    current = wrappingKeyForStoredContext({ apiUrl: env.apiUrl, ecid });
    await loadContext({ apiUrl: env.apiUrl, ecid, wrapping: current });
  } catch (error) {
    throw new Error(
      `Could not unlock this machine's execution context key: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const linux = (env.platform ?? process.platform) === "linux";
  let toFile = keyStorage === "file";
  if (!toFile && keyStorage !== "keyring" && (wrap === "passphrase" || linux)) {
    const why = wrap === "passphrase" ? "This context key is protected by a passphrase, which a background service cannot type." : "On Linux the login keyring is usually locked until you log in, so after a reboot the service could not unlock its key.";
    const question = `${why}
Store a separate file key instead (only readable by your user, 600 permissions, in the kody state directory)?`;
    toFile = env.yes ? wrap === "passphrase" : env.confirm ? await env.confirm(question, true) : wrap === "passphrase";
    if (!toFile && wrap === "passphrase") {
      throw new Error(
        `${why} Re-run with --key-storage file, or keep running \`kody daemon\` in a terminal.`
      );
    }
    if (!toFile) {
      env.write(
        "Keeping the OS keyring. If the service cannot unlock it after a reboot, run: kody daemon install --key-storage file\n"
      );
    }
  }
  if (!toFile) return;
  await rewrapContextKey({
    apiUrl: env.apiUrl,
    ecid,
    from: current,
    to: fileWrappingKey({ apiUrl: env.apiUrl, ecid, create: true })
  });
  env.write(
    "Moved the context key to a file key (600 permissions) the service can read.\n"
  );
}
async function installDaemonService(env, input) {
  const manager = serviceManagerFor(env.platform);
  if (!manager) throw new Error(unsupportedPlatformMessage);
  if (isRoot(env)) {
    throw new Error(
      "Refusing to install the kody daemon service as root. Run `kody daemon install` as the user whose account should run the code, without sudo."
    );
  }
  const how = ephemeral(env);
  if (how) throw new Error(npxRefusal(how));
  if (!readStoredContext(env.apiUrl, input.ecid)) {
    throw new Error(
      `No execution context ${input.ecid} is registered on this machine. Run \`kody connect --name <name>\`.`
    );
  }
  await ensureServiceKey(env, input.ecid, input.keyStorage);
  const { paths, unit, envPlan } = expectedUnit(env, input.ecid, manager);
  if (envPlan.handAdded.length > 0) {
    env.write(`${handAddedWarning(envPlan.handAdded)}
`);
  }
  const before = runtimeState(paths.statePath);
  const result = await installService({
    unit,
    paths,
    ecid: input.ecid,
    restart: before !== null && compareVersions(before.version, env.clientVersion) < 0,
    ...env.run ? { run: env.run } : {},
    ...env.delay ? { delay: env.delay } : {}
  });
  for (const warning of result.warnings) env.write(`${warning}
`);
  const started = result.failed ? false : await waitForStart(
    env,
    paths.statePath,
    manager,
    result.launched ? before : null
  );
  const status = serviceStatus({
    apiUrl: env.apiUrl,
    ecid: input.ecid,
    cliVersion: env.clientVersion,
    expectedUnit: unit,
    ignoreEnvKeys: envPlan.ignoreKeys,
    keyWrap: storedKeyWrap(env.apiUrl, input.ecid),
    ...env.run ? { run: env.run } : {},
    ...env.platform ? { platform: env.platform } : {},
    isRoot: false,
    ...env.tmpDir === void 0 ? {} : { tmpDir: env.tmpDir }
  });
  const name = readStoredContext(env.apiUrl, input.ecid)?.name;
  const restarted = result.restarted && status.running;
  env.write(
    `${result.changed ? "Installed" : "Checked"} the kody daemon service for ${name ?? input.ecid} (${manager}).${restarted ? " Restarted it onto this version." : ""}
`
  );
  if (!result.failed && !started) {
    env.write(
      `The service has not reported in yet. Recent log lines (${paths.logPath}):
${tail(paths.logPath, 15) || "  (empty)"}
`
    );
  }
  env.write(`${formatServiceStatus(status, name)}
`);
  return { ...status, started, ok: !result.failed && started && status.running };
}
var managerHoldsOldProgram = false;
async function repairServiceProgram(env, input) {
  const manager = serviceManagerFor(env.platform);
  if (!manager) return { kind: "ok" };
  const paths = servicePaths({ apiUrl: env.apiUrl, ecid: input.ecid, manager });
  const existing = readText(paths.unitPath);
  if (existing === null) return { kind: "ok" };
  const missing = missingProgram(existing, manager);
  if (!missing) return { kind: managerHoldsOldProgram ? "repaired" : "ok" };
  const { log } = input;
  log(`Service file: ${missing.message}`);
  const fail = (why, fix = "kody daemon install") => {
    const error = `could not rewrite ${paths.unitPath}: ${why}. Fix: ${fix}`;
    log(`Service file: ${error}`);
    return { kind: "failed", error };
  };
  const entry = programInUnit(existing, manager).entry;
  if (!entry || !existsSync5(entry)) {
    return fail(
      `the kody CLI it starts (${entry ?? "unreadable"}) is gone too`,
      "npm install -g @kodycodes/cli && kody daemon install"
    );
  }
  const working = env.nodePath ?? workingNodePath();
  if (!working) {
    return fail("no node was found on PATH or in the usual install folders");
  }
  const node = stableNodePath(working);
  const version = await nodeVersionOf(node);
  const unsupported = version ? unsupportedNodeMessage({
    version,
    nodePath: node,
    cliVersion: env.clientVersion
  }) : `${node} did not answer node --version`;
  if (unsupported) return fail(unsupported);
  try {
    const { unit } = expectedUnit(env, input.ecid, manager, {
      node,
      entry,
      version: env.clientVersion
    });
    writeFileSync5(paths.unitPath, unit, { mode: 420 });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  log(
    `Service file: rewrote ${paths.unitPath} to start ${node} (Node.js v${version}).`
  );
  if (manager === "systemd") {
    const reloaded = (env.run ?? runCommand)("systemctl", [
      "--user",
      "daemon-reload"
    ]);
    if (!reloaded.ok)
      log(
        `Service file: systemctl --user daemon-reload failed: ${reloaded.stderr.trim()}`
      );
  }
  log(
    manager === "launchd" ? "Service file: launchd keeps the old definition until the next login or `kody daemon install`, so this daemon keeps running in place." : manager === "taskscheduler" ? "Service file: the logon task runs it from the next logon, so this daemon keeps running in place." : "Service file: systemd starts it from the next restart; this daemon keeps running in place."
  );
  managerHoldsOldProgram = manager !== "systemd";
  return { kind: "repaired" };
}
async function waitForStart(env, statePath, manager, before) {
  const deadline = Date.now() + (env.startupWaitMs ?? 1e4);
  while (Date.now() < deadline) {
    const state = runtimeState(statePath);
    if (state && state.service === manager && compareVersions(state.version, env.clientVersion) >= 0 && (!before || state.pid !== before.pid || state.startedAt !== before.startedAt)) {
      return true;
    }
    await sleep2(250);
  }
  return env.startupWaitMs === 0;
}
function tail(path, lines) {
  const text = readText(path);
  if (!text) return "";
  return text.trimEnd().split("\n").slice(-lines).join("\n");
}
async function autoUpdateStatus(clientVersion) {
  const setting = autoUpdateSetting({
    policy: await readLocalPolicy().catch(() => null),
    sourceBuild: isSourceBuild(clientVersion)
  });
  const store = cliStoreDir();
  const state = readUpdateState(store);
  const current = readCurrent(store);
  return {
    enabled: setting.enabled,
    source: setting.source,
    cliVersion: clientVersion,
    installedVersion: current?.version ?? null,
    latestVersion: state.lastLatest ?? null,
    lastCheckAt: state.lastCheckAt ?? null,
    lastError: state.lastError ?? null,
    store,
    recent: (state.history ?? []).slice(-5)
  };
}
function formatAutoUpdateLine(status) {
  if (status.source === "source-build") {
    return `  Auto-update: off. ${sourceBuildLine(status.cliVersion)}`;
  }
  const lines = [
    status.enabled ? `  Auto-update: on. The daemon checks npm every ~4h and moves onto new versions after runs finish (off: kody daemon auto-update off).` : `  Auto-update: off${status.source === "env" ? " (KODY_DAEMON_AUTO_UPDATE)" : ""}. Turn it on with: kody daemon auto-update on`
  ];
  if (status.lastCheckAt) {
    lines.push(
      `    Last check: ${status.lastCheckAt}${status.latestVersion ? `, latest ${status.latestVersion}` : ""}${status.installedVersion ? `, installed ${status.installedVersion}` : ""}`
    );
  }
  if (status.lastError) lines.push(`    Last error: ${status.lastError}`);
  return lines.join("\n");
}
function runnerFor(apiUrl, ecid) {
  const statePath = servicePaths({
    apiUrl,
    ecid,
    manager: serviceManagerFor() ?? "systemd"
  }).statePath;
  return runnerLockHolder(lockPathFor(statePath));
}
function contextHealth(apiUrl, ecid, maxAgeSeconds) {
  const runner = ecid ? runnerFor(apiUrl, ecid) : null;
  return daemonHealth({
    state: ecid ? runtimeState(
      servicePaths({
        apiUrl,
        ecid,
        manager: serviceManagerFor() ?? "systemd"
      }).statePath
    ) : null,
    alive: (pid) => runner?.pid === pid,
    ...maxAgeSeconds === void 0 ? {} : { maxHeartbeatAgeMs: maxAgeSeconds * 1e3 }
  });
}
async function startOrStopRunner(env, input) {
  const installed = input.manager !== null && existsSync5(
    servicePaths({
      apiUrl: env.apiUrl,
      ecid: input.ecid,
      manager: input.manager
    }).unitPath
  );
  const runner = runnerFor(env.apiUrl, input.ecid);
  const say = (text, extra = {}) => env.write(
    env.json ? `${JSON.stringify({ ok: true, ecid: input.ecid, message: text, ...extra })}
` : `${text}
`
  );
  const stopRequestedPath = input.manager ? servicePaths({
    apiUrl: env.apiUrl,
    ecid: input.ecid,
    manager: input.manager
  }).stopRequestedPath : null;
  if (input.start) {
    if (installed && input.manager) {
      if (stopRequestedPath) rmSync4(stopRequestedPath, { force: true });
      await startService({
        manager: input.manager,
        ecid: input.ecid,
        unitPath: servicePaths({
          apiUrl: env.apiUrl,
          ecid: input.ecid,
          manager: input.manager
        }).unitPath,
        ...env.run ? { run: env.run } : {},
        ...env.delay ? { delay: env.delay } : {}
      });
      say("Started the kody daemon service.", { service: input.manager });
      return 0;
    }
    if (runner) {
      say(`Already running (${describeHolder(runner)}).`, { runner });
      return 0;
    }
    throw new Error(
      "No kody daemon service is installed for this context. Install one with `kody daemon install`, or run `kody daemon` in a terminal."
    );
  }
  if (installed && input.manager) {
    stopService({
      manager: input.manager,
      ecid: input.ecid,
      statePath: servicePaths({
        apiUrl: env.apiUrl,
        ecid: input.ecid,
        manager: input.manager
      }).statePath,
      ...env.run ? { run: env.run } : {}
    });
    if (stopRequestedPath)
      writeJson(stopRequestedPath, { at: (/* @__PURE__ */ new Date()).toISOString() });
    const other = runner && runner.pid > 0 && runner.launcher !== input.manager ? runner : null;
    if (other) stopDaemonProcess(other.pid);
    say(
      `Stopped the kody daemon service after runs in flight finish.${other ? ` Also stopping the kody daemon that held this context (${describeHolder(other)}).` : ""} It starts again at the next login or boot, or with \`kody daemon start\`.`,
      { service: input.manager, ...other ? { runner: other } : {} }
    );
    return 0;
  }
  if (!runner || runner.pid <= 0) {
    say("No kody daemon is running this context.");
    return 0;
  }
  stopDaemonProcess(runner.pid);
  say(
    `Stopping the kody daemon (${describeHolder(runner)}) after runs in flight finish.`,
    { runner }
  );
  return 0;
}
function stopDaemonProcess(pid) {
  if (process.platform === "win32") killProcessTree(pid, "win32");
  else process.kill(pid, "SIGTERM");
}
async function runDaemonEnvCommand(env, input) {
  const usage = "Usage: kody daemon env [list] | set KEY=VALUE [KEY=VALUE...] | unset KEY [KEY...] [--context <name>] [--json]";
  const action = input.action ?? "list";
  let applyFailed = false;
  if (action === "set" || action === "unset") {
    if (input.args.length === 0) throw new Error(usage);
    if (action === "set") {
      const keys = await saveServiceEnvAssignments(input.args);
      for (const key of keys.filter(looksSecret)) {
        env.write(
          `${key} looks like a secret. The service file stores it in plain text; keep secrets in Kody credentials instead.
`
        );
      }
    } else {
      for (const key of input.args) validateServiceEnvKey(key);
      await updateServiceEnv({ unset: input.args });
    }
    const applied = await applyServiceEnv(env, input.context);
    applyFailed = !applied.ok;
    if (!env.json) {
      env.write(
        `${action === "set" ? "Saved" : "Removed"} ${input.args.map((arg) => arg.split("=")[0]).join(", ")} for the kody daemon service. ${applied.message}
`
      );
    }
  } else if (action !== "list") {
    throw new Error(usage);
  }
  const configured = readServiceEnvSync();
  if (env.json) {
    env.write(
      `${JSON.stringify(
        applyFailed ? { env: configured, ok: false } : { env: configured },
        null,
        2
      )}
`
    );
    return applyFailed ? 1 : 0;
  }
  if (action === "list") {
    const keys = Object.keys(configured);
    env.write(
      keys.length === 0 ? "No service environment set. Add one with: kody daemon env set KEY=VALUE\n" : `${keys.map((key) => `${key}=${configured[key]}`).join("\n")}
`
    );
  }
  return applyFailed ? 1 : 0;
}
async function applyServiceEnv(env, context) {
  const manager = serviceManagerFor(env.platform);
  const ecid = localContextId(env.apiUrl, context);
  if (!manager || !ecid) {
    return { ok: true, message: "It applies when you run: kody daemon install" };
  }
  const { paths, unit, envPlan } = expectedUnit(env, ecid, manager);
  if (!existsSync5(paths.unitPath)) {
    return { ok: true, message: "It applies when you run: kody daemon install" };
  }
  if (envPlan.handAdded.length > 0) {
    env.write(`${handAddedWarning(envPlan.handAdded)}
`);
  }
  const result = await installService({
    unit,
    paths,
    ecid,
    restart: true,
    ...env.run ? { run: env.run } : {},
    ...env.delay ? { delay: env.delay } : {}
  });
  for (const warning of result.warnings) env.write(`${warning}
`);
  if (result.failed) {
    return {
      ok: false,
      message: "Rewrote the service file, but could not load the daemon service. Run: kody daemon install"
    };
  }
  return {
    ok: true,
    message: result.changed ? "Rewrote the service file and restarted the daemon so it uses it." : "The service file already had it."
  };
}
async function runAutoUpdateCommand(env, action) {
  if (action === "on" || action === "off") {
    await setLocalAutoUpdateEnabled({ enabled: action === "on" });
  } else if (action !== void 0 && action !== "status") {
    throw new Error(
      "Usage: kody daemon auto-update [on | off | status] [--json]"
    );
  }
  const status = await autoUpdateStatus(env.clientVersion);
  if (env.json) {
    env.write(`${JSON.stringify(status, null, 2)}
`);
    return 0;
  }
  if (action === "on" || action === "off") {
    env.write(
      action === "on" ? "Auto-update is on for every kody daemon on this machine. Running daemons pick it up at their next check.\n" : "Auto-update is off for every kody daemon on this machine. Update by hand with: kody update\n"
    );
    if (status.source === "source-build") {
      env.write(`${sourceBuildLine(status.cliVersion)}
`);
    }
    if (status.source === "env" && action === "on") {
      env.write(
        "KODY_DAEMON_AUTO_UPDATE still turns it off for daemons started with it.\n"
      );
    }
    return 0;
  }
  env.write(`${formatAutoUpdateLine(status)}
`);
  if (status.recent.length > 0) {
    env.write("  Recent updates:\n");
    for (const event of status.recent) {
      env.write(
        `    ${event.at} ${event.from} -> ${event.to}: ${event.outcome}${event.detail ? ` (${event.detail})` : ""}
`
      );
    }
  }
  return 0;
}
async function runDaemonServiceCommand(env, input) {
  const ecid = localContextId(env.apiUrl, input.context);
  const manager = serviceManagerFor(env.platform);
  if (input.sub === "health") {
    const maxAge = input.maxAge === void 0 ? void 0 : Number(input.maxAge);
    if (maxAge !== void 0 && !(Number.isFinite(maxAge) && maxAge > 0)) {
      throw new Error("--max-age needs a number of seconds above 0.");
    }
    const health = contextHealth(env.apiUrl, ecid, maxAge);
    const autoUpdate = await autoUpdateStatus(env.clientVersion);
    env.write(
      env.json ? `${JSON.stringify(
        {
          ...health,
          ecid,
          autoUpdate: {
            enabled: autoUpdate.enabled,
            latestVersion: autoUpdate.latestVersion,
            lastCheckAt: autoUpdate.lastCheckAt,
            lastError: autoUpdate.lastError
          }
        },
        null,
        2
      )}
` : `${health.healthy ? "Healthy" : "Unhealthy"}: ${health.message}
`
    );
    return health.healthy ? 0 : 1;
  }
  if (input.sub === "status") {
    const planned = ecid && manager && !ephemeral(env) ? expectedUnit(env, ecid, manager) : null;
    if (planned?.existing && planned.envPlan.handAdded.length > 0 && !env.json) {
      env.write(`${handAddedWarning(planned.envPlan.handAdded)}
`);
    }
    const status = serviceStatus({
      apiUrl: env.apiUrl,
      ecid,
      cliVersion: env.clientVersion,
      expectedUnit: planned?.unit ?? null,
      ...planned ? { ignoreEnvKeys: planned.envPlan.ignoreKeys } : {},
      keyWrap: ecid ? storedKeyWrap(env.apiUrl, ecid) : null,
      ...env.run ? { run: env.run } : {},
      ...env.platform ? { platform: env.platform } : {},
      isRoot: isRoot(env),
      ...env.tmpDir === void 0 ? {} : { tmpDir: env.tmpDir }
    });
    const name = ecid ? readStoredContext(env.apiUrl, ecid)?.name : void 0;
    const autoUpdate = await autoUpdateStatus(env.clientVersion);
    const runner = ecid ? runnerFor(env.apiUrl, ecid) : null;
    const health = runner ? contextHealth(env.apiUrl, ecid) : null;
    env.write(
      env.json ? `${JSON.stringify(
        {
          ...status,
          health,
          contextName: name ?? null,
          contexts: storedContextIds(env.apiUrl).map((id) => ({
            ecid: id,
            name: readStoredContext(env.apiUrl, id)?.name ?? null
          })),
          runner,
          autoUpdate
        },
        null,
        2
      )}
` : `${formatServiceStatus(status, name)}
${runner ? `  Runner: ${describeHolder(runner)}
` : ""}${health ? `  Connection: ${health.healthy ? "" : "unhealthy. "}${health.message}
` : ""}${formatAutoUpdateLine(autoUpdate)}
`
    );
    const lostKody = health !== null && !health.healthy && health.reason !== "no-health-data";
    return status.problems.length === 0 && !lostKody ? 0 : 1;
  }
  if (input.sub === "stop" || input.sub === "start") {
    if (!ecid)
      throw new Error("This machine has no registered execution context.");
    return await startOrStopRunner(env, {
      ecid,
      manager,
      start: input.sub === "start"
    });
  }
  if (input.sub === "uninstall" && ecid && isContextGoneForGood(env.apiUrl, ecid)) {
    forgetLocalContext(env, ecid);
    env.write(
      `Removed ${ecid}'s local key and any kody daemon service for it. Kody revoked or deleted this context, so it can never connect again.
`
    );
    return 0;
  }
  if (!manager) throw new Error(unsupportedPlatformMessage);
  if (!ecid) {
    throw new Error(
      input.context ? `No execution context ${input.context} is registered on this machine.` : "This machine has no registered execution context. Run `kody connect --name <name>`."
    );
  }
  const paths = servicePaths({ apiUrl: env.apiUrl, ecid, manager });
  if (input.sub === "install") {
    const status = await installDaemonService(env, {
      ecid,
      ...input.keyStorage ? { keyStorage: input.keyStorage } : {}
    });
    return status.ok ? 0 : 1;
  }
  if (input.sub === "logs") {
    if (!existsSync5(paths.logPath)) {
      env.write(
        `No service log yet at ${paths.logPath}. Install the service with: kody daemon install
`
      );
      return 1;
    }
    const lines = input.lines ? Number(input.lines) : 100;
    if (!Number.isInteger(lines) || lines < 1)
      throw new Error("--lines must be a positive whole number.");
    if (input.follow) {
      const child = spawn2("tail", ["-n", String(lines), "-F", paths.logPath], {
        stdio: "inherit"
      });
      return await new Promise((resolve) => {
        const stop = () => child.kill("SIGTERM");
        process.once("SIGINT", stop);
        child.on("exit", () => resolve(0));
      });
    }
    env.write(`${tail(paths.logPath, lines)}
`);
    return 0;
  }
  if (!existsSync5(paths.unitPath)) {
    throw new Error(
      "The kody daemon service is not installed. Install it with: kody daemon install"
    );
  }
  if (input.sub === "restart") {
    rmSync4(paths.stopRequestedPath, { force: true });
    const before = runtimeState(paths.statePath);
    await restartService({
      manager,
      ecid,
      statePath: paths.statePath,
      unitPath: paths.unitPath,
      ...env.run ? { run: env.run } : {},
      ...env.delay ? { delay: env.delay } : {}
    });
    env.write(
      "Restarting the kody daemon service. Runs in flight finish first.\n"
    );
    if (await waitForStart(
      { ...env, clientVersion: before?.version ?? env.clientVersion },
      paths.statePath,
      manager,
      before
    )) {
      env.write("The service is back up.\n");
    }
    return 0;
  }
  if (input.sub === "uninstall") {
    uninstallService({ paths, ecid, ...env.run ? { run: env.run } : {} });
    env.write(
      `Removed the kody daemon service for ${ecid}. The context stays registered.
`
    );
    const unregister = input.unregister ?? (env.confirm ? await env.confirm(
      `Also revoke ${ecid} in Kody so this machine can no longer run code?`,
      false
    ) : false);
    if (unregister) {
      await input.revoke(ecid);
      forgetLocalContext(env, ecid);
      env.write(
        `Revoked ${ecid} and removed its local key. Delete it for good with: kody context delete ${ecid}
`
      );
    } else {
      env.write(
        `To stop Kody from routing runs here, revoke it with: kody context revoke ${ecid}
`
      );
    }
    return 0;
  }
  throw new Error(
    "Usage: kody daemon [install | status [--json] | logs [--lines <n>] [--follow] | restart | start | stop | uninstall [--unregister] | auto-update [on | off | status]]"
  );
}
async function offerInstall(env, input) {
  const manager = serviceManagerFor(env.platform);
  if (input.install === false) return false;
  if (!manager || ephemeral(env) || isRoot(env)) {
    if (input.install) {
      if (!manager) throw new Error(unsupportedPlatformMessage);
      const how = ephemeral(env);
      if (how) throw new Error(npxRefusal(how));
      throw new Error("Refusing to install the kody daemon service as root.");
    }
    if (!manager) env.write(`${unsupportedPlatformMessage}
`);
    else if (!isRoot(env)) {
      env.write(
        "To keep it running after reboots, install the CLI globally (npm install -g @kodycodes/cli) and run: kody daemon install\n"
      );
    }
    return false;
  }
  const yes = input.install ?? (env.yes ? true : env.confirm ? await env.confirm(
    "Run it as a background service that starts at boot and restarts after crashes?",
    true
  ) : false);
  if (!yes) {
    env.write(
      "Start it with: kody daemon (or keep it running with: kody daemon install)\n"
    );
    return false;
  }
  const status = await installDaemonService(env, {
    ecid: input.ecid,
    ...input.keyStorage ? { keyStorage: input.keyStorage } : {}
  });
  return status.ok;
}
async function offerUninstallAfterRevoke(env, input) {
  const ecid = input.ecid;
  if (!ecid) return;
  const manager = serviceManagerFor(env.platform);
  const paths = manager ? servicePaths({ apiUrl: env.apiUrl, ecid, manager }) : null;
  const hasService = paths !== null && existsSync5(paths.unitPath);
  if (hasService) {
    const yes = env.yes ? true : env.confirm ? await env.confirm(
      "This machine runs it as a background service. Remove the service?",
      true
    ) : true;
    if (!yes) {
      markContextGoneForGood(env.apiUrl, ecid, input.reason);
      env.write(
        `The service will stop on its own and stay stopped. Remove it and its local key later with: kody daemon uninstall --context ${ecid}
`
      );
      return;
    }
  }
  forgetLocalContext(env, ecid);
  env.write(
    hasService ? `Removed the kody daemon service for ${ecid} and its local key.
` : `Removed the local key for ${ecid} from this machine.
`
  );
}
async function runUpdate(env) {
  const how = ephemeral(env);
  if (how) {
    env.write(
      `This kody runs from ${how}, which always fetches the latest version. For a background service, install it globally:
  npm install -g @kodycodes/cli
`
    );
    return 0;
  }
  env.write("Installing the latest @kodycodes/cli globally...\n");
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const installed = spawnSync(npm, ["install", "-g", "@kodycodes/cli@latest"], {
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (installed.status !== 0) {
    throw new Error(
      `npm install -g @kodycodes/cli@latest failed${installed.error ? ` (${installed.error.message})` : ""}. Fix the npm error above and run \`kody update\` again.`
    );
  }
  const manager = serviceManagerFor(env.platform);
  const services = manager ? liveStoredContextIds(env.apiUrl).filter(
    (ecid) => existsSync5(
      servicePaths({ apiUrl: env.apiUrl, ecid, manager }).unitPath
    )
  ) : [];
  let ready = 0;
  for (const ecid of services) {
    const repaired = spawnSync(
      process.execPath,
      [
        program(env).entry,
        "daemon",
        "install",
        "--context",
        ecid,
        "--api-url",
        env.apiUrl,
        "--yes"
      ],
      { stdio: "inherit" }
    );
    if (repaired.status === 0) ready++;
    else
      env.write(
        `The service for ${ecid} is not running this version. Check it with: kody daemon status --context ${ecid}
`
      );
  }
  const version = spawnSync(process.execPath, [program(env).entry, "version"], {
    encoding: "utf8"
  }).stdout.trim();
  env.write(
    `kody is now ${version || "up to date"}.${ready === 0 ? "" : ` ${ready} service(s) running it.`}
`
  );
  return ready === services.length ? 0 : 1;
}

export {
  relaunchExitCode,
  startupRefusedExitCode,
  supervisedEnvVar,
  readUpdateState,
  autoUpdateProblem,
  autoUpdateSnapshot,
  newerInstalledVersion,
  isSourceBuild,
  sourceBuildLine,
  autoUpdateSetting,
  checkForUpdate,
  superviseNewerVersion,
  startDaemonUpdater,
  launcherEnvVar,
  lockPathFor,
  acquireRunnerLock,
  describeHolder,
  otherLocalDaemons,
  healthWriteMs,
  connectionState,
  startLoopWatchdog,
  contextWorkersDir,
  resolveWrappingKey,
  fileWrappingKey,
  wrappingKeyForStoredContext,
  saveContext,
  readStoredContext,
  loadContext,
  saveServiceEnvAssignments,
  serviceEnvVar,
  stayStoppedExitCode,
  serviceManagerFor,
  isServiceManager,
  markContextGoneForGood,
  isContextGoneForGood,
  servicePaths,
  missingProgram,
  writeJson,
  disableOwnService,
  rotateLog,
  terminalConfirm,
  storedContextIds,
  liveStoredContextIds,
  localContextId,
  forgetGoneContextsNamed,
  installDaemonService,
  repairServiceProgram,
  autoUpdateStatus,
  runDaemonEnvCommand,
  runAutoUpdateCommand,
  runDaemonServiceCommand,
  offerInstall,
  offerUninstallAfterRevoke,
  runUpdate
};
