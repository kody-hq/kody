import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  localKodyStateDir
} from "./chunk-L243DQIP.js";
import {
  devEventServerError
} from "./chunk-EVL7Q5CQ.js";
import "./chunk-RWEHXNBT.js";
import {
  devStatusPath,
  findRunningDevServer,
  localKodyStateDirEnvVar
} from "./chunk-DWNQLNSV.js";
import "./chunk-WM4K5HYT.js";
import "./chunk-PTSW3DVO.js";
import "./chunk-2LOZGNNH.js";
import "./chunk-FE45LYH5.js";
import "./chunk-Z3HJEKAM.js";
import {
  ensureCachedNpmPackages
} from "./chunk-JK6F7QDF.js";
import "./chunk-RNNGFGYN.js";
import "./chunk-4YZLIOJI.js";
import "./chunk-LQLEFN7F.js";
import "./chunk-JCF2MU6I.js";
import "./chunk-4AIY5PXU.js";
import {
  loadPackageManifest
} from "./chunk-JZVYLD6I.js";
import "./chunk-AXHBQLFY.js";
import "./chunk-7PQPGAFX.js";
import {
  StructuredCliError
} from "./chunk-KHZYP6U4.js";
import "./chunk-C4P4ZZEZ.js";
import {
  readCliPackageVersion
} from "./chunk-MMKCVH7T.js";
import "./chunk-AQ2ZTVLN.js";
import "./chunk-IA54KTZS.js";
import "./chunk-AVZBNYZ7.js";
import "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import {
  userCacheDir
} from "./chunk-YONLTW2W.js";
import "./chunk-XGSAJ47H.js";
import "./chunk-DMQND47D.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/app-check/browser-analysis.ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// src/app-check/observe.js
function observeApp() {
  const {
    window,
    document,
    getComputedStyle,
    MutationObserver,
    HTMLImageElement,
    URL: URL2,
    PerformanceObserver,
    location,
    innerWidth,
    innerHeight,
    CSS,
    requestAnimationFrame,
    Element,
    performance,
    HTMLAnchorElement
  } = globalThis;
  const selector = (element) => {
    const parts = [];
    for (let current = element; current; current = current.parentElement) {
      if (current.id && document.querySelectorAll("#" + CSS.escape(current.id)).length === 1) {
        parts.unshift("#" + CSS.escape(current.id));
        break;
      }
      const index = current.parentElement ? Array.from(current.parentElement.children).indexOf(current) + 1 : 1;
      parts.unshift(current.localName + ":nth-child(" + index + ")");
    }
    return parts.join(" > ");
  };
  const background = () => {
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const color = getComputedStyle(el).backgroundColor;
      if (color !== "rgba(0, 0, 0, 0)") return color;
    }
    return "";
  };
  let firstBackground = "";
  let windowStart = -Infinity, lastShift = 0, score = 0, maximum = 0, affected = "html";
  let action = "load";
  let started = 0;
  const movement = [];
  const shifts = PerformanceObserver.supportedEntryTypes.includes("layout-shift");
  if (shifts)
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry;
        if (shift.hadRecentInput) continue;
        if (entry.startTime - lastShift >= 1e3 || entry.startTime - windowStart >= 5e3) {
          windowStart = entry.startTime;
          score = 0;
        }
        lastShift = entry.startTime;
        score += shift.value;
        if (score > maximum) {
          maximum = score;
          const node = shift.sources?.[0]?.node;
          affected = node instanceof Element ? selector(node) : "html";
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && box.top < innerHeight && box.bottom > 0 && box.left < innerWidth && box.right > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const loading = /* @__PURE__ */ new Map();
  const flashes = [];
  let candidates = [];
  let dirty = true;
  new MutationObserver(() => {
    dirty = true;
  }).observe(document, { subtree: true, childList: true, attributes: true });
  const frame = (time) => {
    if (!firstBackground && document.body) firstBackground = background();
    if (dirty) {
      dirty = false;
      candidates = Array.from(
        document.querySelectorAll(
          "progress,[role=progressbar],[aria-busy=true] [role=status],[aria-busy=true] svg[class*=spin],.spinner,.loading-spinner,.skeleton,[data-kody-loading]"
        )
      ).slice(0, 50);
    }
    const shown = new Set(candidates.filter(visible));
    for (const [element, info] of loading) {
      if (shown.has(element)) continue;
      const duration = Math.round(time - info.start);
      if (duration > 0 && duration < 300 && flashes.length < 20)
        flashes.push({ selector: info.selector, delay: info.delay, duration });
      loading.delete(element);
    }
    for (const el of shown) {
      if (!loading.has(el))
        loading.set(el, {
          selector: selector(el),
          start: time,
          delay: Math.round(time - started)
        });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const boxes = /* @__PURE__ */ new Map();
  function begin(target) {
    action = selector(target);
    started = performance.now();
    boxes.clear();
    const region = target.closest("details,dialog,form,[role=tablist],section") ?? target;
    for (const el of Array.from(
      document.querySelectorAll("header,nav,main,h1,button,a,input")
    ).slice(0, 100)) {
      if (!region.contains(el) && !el.contains(region) && visible(el))
        boxes.set(el, el.getBoundingClientRect());
    }
  }
  document.addEventListener(
    "click",
    (event) => {
      if (event.target instanceof Element) begin(event.target);
    },
    true
  );
  function snapshot2() {
    for (const [el, before] of boxes) {
      if (!el.isConnected || !visible(el)) continue;
      const after = el.getBoundingClientRect();
      const delta = Math.round(
        Math.hypot(after.left - before.left, after.top - before.top)
      );
      if (delta >= 4 && movement.length < 20)
        movement.push(selector(el) + " moved " + delta + " px after " + action);
    }
    boxes.clear();
    const root = document.documentElement;
    const colors = [
      root,
      document.body,
      document.querySelector("main"),
      document.querySelector("article,section")
    ].flatMap((el) => {
      if (!el) return [];
      const style = getComputedStyle(el);
      return [style.color, style.backgroundColor];
    });
    let right = innerWidth;
    let offender = "html";
    if (root.scrollWidth > innerWidth + 1) {
      for (const el of document.querySelectorAll("body *")) {
        const box = el.getBoundingClientRect();
        if (box.right <= right || el.closest("[hidden],[inert],[aria-hidden=true],dialog:not([open])"))
          continue;
        let clipped = false;
        for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          if (getComputedStyle(parent).overflowX !== "visible") {
            clipped = true;
            break;
          }
        }
        if (!clipped) {
          offender = selector(el);
          right = box.right;
        }
      }
    }
    return {
      width: innerWidth,
      scrollWidth: root.scrollWidth,
      offender,
      maximum,
      affected,
      action,
      shifts,
      movement,
      flashes,
      colors,
      scheme: getComputedStyle(root).colorScheme,
      background: background(),
      firstBackground,
      choice: !!document.querySelector(
        '[aria-label*="theme" i],[name*="theme" i],[data-theme-toggle]'
      ),
      path: location.pathname
    };
  }
  function media() {
    return Array.from(document.querySelectorAll("img,video")).flatMap((el) => {
      if (el instanceof HTMLImageElement ? el.complete : el.readyState > 0)
        return [];
      const box = el.getBoundingClientRect();
      if (!el.checkVisibility() || box.width && box.height || el.hasAttribute("width") && el.hasAttribute("height") || getComputedStyle(el).aspectRatio !== "auto")
        return [];
      const parent = el.parentElement;
      if (parent && parent !== document.body) {
        const style = getComputedStyle(parent);
        if (style.aspectRatio !== "auto" || parent.children.length === 1 && parent.clientHeight > 0 && parent.clientWidth > 0)
          return [];
      }
      return [{ selector: selector(el), size: box.width + " x " + box.height }];
    });
  }
  function discover() {
    const safe = Array.from(
      document.querySelectorAll(
        'details > summary,[role=tab],[popovertarget],[command="show-modal"],a[href]'
      )
    ).filter((el) => {
      if (!visible(el) || el.closest("form") || el.matches("[download],[target]"))
        return false;
      if (!(el instanceof HTMLAnchorElement)) return true;
      const link = new URL2(el.href);
      return link.origin === location.origin && link.pathname !== location.pathname && !link.search && !/logout|sign.?out|delete|remove|destroy|unsubscribe/i.test(
        link.pathname
      );
    });
    return safe.sort((a, b) => Number(a.matches("a")) - Number(b.matches("a"))).slice(0, 4).map(selector);
  }
  Object.assign(window, { __kodyCheck: { snapshot: snapshot2, media, discover } });
  return { snapshot: snapshot2, media, discover };
}

// src/app-check/suggestions.ts
var topics = {
  "mobile-overflow": "visual-design.md#typography-spacing-and-alignment",
  "unreserved-media": "interface.md#stable-layout",
  "retry-key": "reliability.md#idempotency",
  "layout-shift": "interface.md#stable-layout",
  "loading-flash": "interface.md#loading-states",
  "theme-support": "interface.md#themes",
  "color-scheme": "interface.md#themes",
  "theme-flash": "interface.md#themes",
  "browser-polling": "data.md#push-events"
};
function newSuggestions() {
  return {
    suggestions: [],
    coverage: {
      pages: [],
      interactions: [],
      checks: [],
      notRun: [],
      movement: []
    }
  };
}
function suggest(report, finding) {
  if (!Object.hasOwn(topics, finding.check) || report.suggestions.some(
    (item) => item.check === finding.check && item.selector === finding.selector
  ))
    return;
  report.suggestions.push({
    ...finding,
    guidance: "https://kody.codes/docs/agent-wiki-building-apps-" + topics[finding.check]
  });
}
function orderSuggestions(report) {
  const order = Object.keys(topics);
  report.suggestions.sort(
    (a, b) => order.indexOf(a.check) - order.indexOf(b.check)
  );
}

// src/app-check/browser-analysis.ts
function recordSnapshot(report, s, variant) {
  const add = (check, selector, message) => suggest(report, { check, selector, variant, message });
  if (!report.coverage.pages.includes(s.path))
    report.coverage.pages.push(s.path);
  report.coverage.movement.push(...s.movement);
  if (!s.shifts)
    report.coverage.notRun.push("Layout shift observer on " + variant);
  if (s.maximum > 0.1)
    add(
      "layout-shift",
      s.affected,
      "CLS reached " + s.maximum.toFixed(3) + " after " + s.action + ". Review unexpected movement."
    );
  if (variant.startsWith("mobile") && s.scrollWidth > s.width + 1 && s.offender !== "html")
    add(
      "mobile-overflow",
      s.offender,
      "Page width is " + s.scrollWidth + " px in a " + s.width + " px viewport."
    );
  for (const flash of s.flashes)
    add(
      "loading-flash",
      flash.selector,
      "Loading indicator observed for about " + flash.duration + " ms after a " + flash.delay + " ms wait in preview. Check for a flash."
    );
}
function themes(report, light, dark, variant) {
  if (light.choice || dark.choice)
    report.coverage.notRun.push(
      "Manual theme choices need a scenario on " + variant
    );
  else if (light.colors.join() === dark.colors.join())
    suggest(report, {
      check: "theme-support",
      selector: "html",
      variant,
      message: "Same surface colors in light and dark (" + light.colors.slice(0, 4).join(", ") + "). Check whether this is intentional."
    });
  if (!light.scheme.includes("light") || !dark.scheme.includes("dark"))
    suggest(report, {
      check: "color-scheme",
      selector: "html",
      variant,
      message: "Root color-scheme was " + light.scheme + " in light and " + dark.scheme + " in dark. Review native controls."
    });
}
async function snapshot(page) {
  await page.waitForTimeout(450);
  return page.evaluate("window.__kodyCheck.snapshot()");
}
async function load(page, url, report, variant) {
  let release;
  const gate = new Promise((resolve2) => {
    release = resolve2;
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (["image", "media"].includes(request.resourceType())) await gate;
    await route.fallback();
  });
  let media;
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 8e3 });
    await page.waitForTimeout(100);
    media = await page.evaluate("window.__kodyCheck.media()");
  } finally {
    release();
  }
  await page.waitForLoadState("load", { timeout: 5e3 });
  const result = await snapshot(page);
  for (const item of media) {
    const size = await page.locator("css=" + item.selector).first().boundingBox({ timeout: 300 }).catch(() => null);
    if (size && size.height && size.width)
      suggest(report, {
        check: "unreserved-media",
        selector: item.selector,
        variant,
        message: "Media grew from " + item.size + " to " + Math.round(size.width) + " x " + Math.round(size.height) + " px on load. Consider reserving space."
      });
  }
  return result;
}
async function scenarioFor(root, report) {
  try {
    const raw = await readFile(join(root, ".kody", "app-check.json"), "utf8");
    const data = JSON.parse(raw);
    if (data.clicks !== void 0 && (!Array.isArray(data.clicks) || !data.clicks.every((v) => typeof v === "string")))
      throw new Error("Invalid clicks");
    if (data.theme && !["light", "dark", "system"].every(
      (key) => typeof data.theme[key] === "string"
    ))
      throw new Error("Invalid theme");
    return data;
  } catch (error) {
    if (error.code !== "ENOENT")
      report.coverage.notRun.push("Invalid mock scenario");
    return {};
  }
}
function tone(color) {
  const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
  if (!rgb) return null;
  const mean = (Number(rgb[1]) + Number(rgb[2]) + Number(rgb[3])) / 3;
  return mean < 75 ? "dark" : mean > 180 ? "light" : null;
}
async function interact(page, report, scenario, variant) {
  const click = async (selector) => {
    await page.locator("css=" + selector).first().click({ timeout: 1200 });
    report.coverage.interactions.push(variant + " " + selector);
    const result = await snapshot(page);
    recordSnapshot(report, result, variant);
    return result;
  };
  if (scenario.theme) {
    const theme = scenario.theme;
    for (const choice of ["light", "dark", "system"]) {
      const result = await click(theme[choice]);
      const expected = choice === "system" ? "light" : choice;
      if (tone(result.background) !== expected)
        report.coverage.notRun.push(
          "Could not verify " + choice + " theme on " + variant
        );
      if (choice === "dark") {
        await page.reload({ waitUntil: "load", timeout: 5e3 });
        const saved = await snapshot(page);
        if (tone(result.background) === "dark" && tone(saved.firstBackground) === "light" && tone(saved.background) === "dark")
          suggest(report, {
            check: "theme-flash",
            selector: "body",
            variant,
            message: "With dark saved on a light system, early background " + saved.firstBackground + " settled to " + saved.background + ". Check for a theme flash."
          });
      }
    }
  }
  const actions = scenario.clicks ?? await page.evaluate("window.__kodyCheck.discover()");
  const limit = scenario.theme ? 2 : 5;
  if (actions.length > limit)
    report.coverage.notRun.push(
      "Steps beyond the interaction limit on " + variant
    );
  for (const selector of actions.slice(0, limit)) {
    if (report.coverage.pages.length >= 5) {
      report.coverage.notRun.push("Page limit reached");
      break;
    }
    const before = page.url();
    try {
      await click(selector);
    } catch {
      report.coverage.notRun.push("Click " + selector + " on " + variant);
    }
    if (!scenario.clicks && before !== page.url()) break;
  }
}
async function observeVariants(browser, viewports2, url, root, isolated, report) {
  const scenario = isolated ? await scenarioFor(root, report) : {};
  if (!isolated)
    report.coverage.notRun.push("Interactions require an isolated mock preview");
  if (!scenario.theme)
    report.coverage.notRun.push(
      "Manual theme choices and theme flash require a mock theme scenario"
    );
  for (const viewport of ["mobile", "desktop"]) {
    let light;
    for (const colorScheme of ["light", "dark"]) {
      const variant = viewport + "-" + colorScheme;
      const context = await browser.newContext({
        ...viewports2[viewport],
        colorScheme,
        serviceWorkers: "block"
      });
      try {
        await context.addInitScript(observeApp);
        if (isolated)
          await context.route(
            "**/*",
            (route) => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort()
          );
        const page = await context.newPage();
        const result = await load(page, url, report, variant);
        recordSnapshot(report, result, variant);
        report.coverage.checks.push(
          variant + " media, loading, colors" + (result.shifts ? ", CLS" : "") + (viewport === "mobile" ? ", overflow" : "")
        );
        if (colorScheme === "light") {
          light = result;
          if (isolated) await interact(page, report, scenario, variant);
        } else if (light) themes(report, light, result, viewport);
      } catch {
        report.coverage.notRun.push(
          "Incomplete observation or interaction on " + variant
        );
      } finally {
        await context.close();
      }
    }
  }
  if (isolated && !report.coverage.interactions.length)
    report.coverage.notRun.push("No mock interactions completed");
}

// src/app-check/source-analysis.ts
import { readFile as readFile2, readdir } from "node:fs/promises";
import { join as join2, relative } from "node:path";
var ignored = /* @__PURE__ */ new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "vendor",
  "out",
  "generated",
  "test",
  "tests",
  "__tests__"
]);
async function scanSources(root, parser, report) {
  const budget = 200;
  let remaining = budget;
  let truncated = false;
  async function scan(dir) {
    for (const file of await readdir(dir, { withFileTypes: true })) {
      if (truncated) return;
      if (file.name.startsWith(".") || ignored.has(file.name)) continue;
      const path = join2(dir, file.name);
      if (file.isDirectory()) await scan(path);
      if (!file.isFile() || !/\.[cm]?[jt]sx?$/.test(file.name) || /\.(test|spec|generated|gen|d|min)\./.test(file.name))
        continue;
      if (!remaining) {
        truncated = true;
        return;
      }
      remaining--;
      const source = await readFile2(path, "utf8");
      const name = relative(root, path);
      if (source.length > 5e5) {
        report.coverage.notRun.push("Large source: " + name);
        continue;
      }
      analyzeSource(parser, name, source, report);
    }
  }
  await scan(root);
  if (truncated) report.coverage.notRun.push("Source files beyond " + budget);
  report.coverage.checks.push("retry-key", "browser-polling");
}
function analyzeSource(t, name, source, report) {
  const file = t.createSourceFile(name, source, t.ScriptTarget.Latest, true);
  let checker;
  function localSymbol(identifier) {
    if (!checker) {
      const options = { noLib: true, noResolve: true, allowJs: true, types: [] };
      const host = t.createCompilerHost(options);
      host.getSourceFile = () => file;
      checker = t.createProgram([name], options, host).getTypeChecker();
    }
    return checker.getSymbolAtLocation(identifier);
  }
  function helperBody(identifier) {
    const symbol = localSymbol(identifier);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return;
    if (t.isFunctionDeclaration(declaration)) {
      for (const candidate of symbol?.declarations ?? []) {
        if (t.isFunctionDeclaration(candidate) && candidate.body)
          return candidate.body;
      }
      return;
    }
    if (!t.isVariableDeclaration(declaration)) return;
    const value = declaration.initializer;
    if (value && (t.isArrowFunction(value) || t.isFunctionExpression(value)))
      return value.body;
  }
  function visit(node, fn) {
    fn(node);
    t.forEachChild(node, (child) => {
      visit(child, fn);
    });
  }
  function propertyKey(name2) {
    if (t.isIdentifier(name2) || t.isStringLiteralLike(name2)) return name2.text;
    if (t.isComputedPropertyName(name2) && t.isStringLiteralLike(name2.expression))
      return name2.expression.text;
    return void 0;
  }
  function isReadFetch(call) {
    const [url, options] = call.arguments;
    if (!url || t.isSpreadElement(url) || t.isNewExpression(url) || /kody:ping|heartbeat/i.test(call.getText()))
      return false;
    if (!options) return true;
    if (!t.isObjectLiteralExpression(options)) return false;
    return options.properties.every((field) => {
      if (!t.isPropertyAssignment(field)) return false;
      const key = propertyKey(field.name);
      if (key === void 0) return false;
      if (key !== "method") return true;
      return t.isStringLiteralLike(field.initializer) && field.initializer.text.toUpperCase() === "GET";
    });
  }
  function reads(node, depth = 0) {
    if (depth > 3) return false;
    if (t.isIdentifier(node)) {
      const body = helperBody(node);
      return !!body && reads(body, depth + 1);
    }
    if (t.isArrowFunction(node) || t.isFunctionExpression(node))
      return reads(node.body, depth);
    if (t.isCallExpression(node)) {
      const callee = node.expression.getText();
      if (t.isIdentifier(node.expression) && localSymbol(node.expression)) {
        if (reads(node.expression, depth)) return true;
      } else if (/^(?:(?:window|globalThis)\.)?fetch$/.test(callee)) {
        return isReadFetch(node);
      } else if (/^(?:localStorage|sessionStorage)\.getItem$|^storage\.(?:get|list)$/.test(
        callee
      ))
        return true;
    }
    return !!t.forEachChild(node, (child) => {
      if (t.isIdentifier(child) || t.isFunctionLike(child)) return;
      return reads(child, depth) || void 0;
    });
  }
  function add(node, check, message) {
    const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    suggest(report, {
      check,
      message,
      selector: name + ":" + line,
      variant: "source"
    });
  }
  function repeated(node) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (t.isFunctionLike(parent)) {
        const call = parent.parent;
        return t.isCallExpression(call) && call.arguments[0] === parent && /(?:^|\.)(retry|withRetry|pRetry)$/.test(call.expression.getText());
      }
      if (t.isIterationStatement(parent, false) && /\b(?:attempts?|retry|retries)\b/i.test(
        parent.getText().split("{")[0] ?? ""
      ))
        return true;
    }
    return false;
  }
  function recursive(timer, callback) {
    if (!t.isIdentifier(callback)) return false;
    const body = helperBody(callback);
    if (!body) return false;
    for (let parent = timer; parent; parent = parent.parent) {
      if (parent === body) return true;
      if (t.isFunctionLike(parent)) return false;
    }
    return false;
  }
  visit(file, (node) => {
    if (t.isPropertyAssignment(node)) {
      const key = propertyKey(node.name);
      if (!key) return;
      if (key === "refetchInterval" && t.isNumericLiteral(node.initializer) && Number(node.initializer.text) > 0) {
        add(
          node,
          "browser-polling",
          "refetchInterval is " + node.initializer.text + " ms. Consider events when available."
        );
      }
      if (/^idempotency-?key$/i.test(key) && t.isCallExpression(node.initializer) && /(^|\.)(randomUUID|uuidv4|nanoid)$/.test(
        node.initializer.expression.getText()
      )) {
        let operation = node.parent;
        while (t.isObjectLiteralExpression(operation) || t.isPropertyAssignment(operation))
          operation = operation.parent;
        if (t.isCallExpression(operation) && repeated(operation))
          add(
            node,
            "retry-key",
            key + " calls " + node.initializer.expression.getText() + " inside a retry. Reuse one key per operation."
          );
      }
    }
    if (!t.isCallExpression(node)) return;
    const timer = /^(?:(?:window|globalThis)\.)?(setInterval|setTimeout)$/.exec(
      node.expression.getText()
    )?.[1];
    if (!timer || t.isIdentifier(node.expression) && localSymbol(node.expression))
      return;
    const callback = node.arguments[0];
    if (!callback || !(timer === "setInterval" || timer === "setTimeout" && recursive(node, callback)))
      return;
    if (!t.isIdentifier(callback) && !t.isArrowFunction(callback) && !t.isFunctionExpression(callback))
      return;
    if (!reads(callback)) return;
    const delay = node.arguments[1];
    const interval = delay && t.isNumericLiteral(delay) ? " every " + delay.text + " ms" : "";
    const body = t.isIdentifier(callback) ? helperBody(callback) ?? callback : callback;
    const guard = /visibilityState|document.hidden/.test(body.getText()) ? " A visibility guard is present." : "";
    add(
      node,
      "browser-polling",
      timer + " repeats a read" + interval + ". Consider push events." + guard + (/clearInterval|clearTimeout/.test(body.getText()) ? " The callback clears a timer." : "")
    );
  });
}

// src/app-check/run-app-check.ts
import { spawn as spawn2 } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join as join4, resolve } from "node:path";
import { createInterface } from "node:readline";

// src/app-check/browser-tools.ts
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join as join3 } from "node:path";
import { pathToFileURL } from "node:url";
var appCheckDependencies = {
  "playwright-core": "1.63.0",
  lighthouse: "13.6.0",
  "axe-core": "4.14.0",
  "chrome-launcher": "1.2.3",
  typescript: "5.9.3"
};
function appCheckToolsRoot(cacheDir) {
  const key = Object.entries(appCheckDependencies).map(([name, version]) => `${name.replace("/", "+")}@${version}`).join("_");
  return join3(cacheDir, "deps", "app-check", key);
}
async function loadAppCheckTools(input) {
  const env = input.env ?? process.env;
  const root = appCheckToolsRoot(userCacheDir(env));
  try {
    await ensureCachedNpmPackages({
      root,
      dependencies: { ...appCheckDependencies },
      env,
      timeoutMs: 3e5,
      onInstall: () => input.onStatus(
        "kody app check: installing Playwright, axe-core, and Lighthouse into the Kody cache (first run only)\u2026"
      )
    });
  } catch (error) {
    throw toolsInstallFailedError({
      reason: error instanceof Error ? error.message : String(error),
      root
    });
  }
  const require2 = createRequire(join3(root, "package.json"));
  const importFromCache = async (specifier) => await import(pathToFileURL(require2.resolve(specifier)).href);
  const playwright = await importFromCache("playwright-core");
  const chromium = playwright.default.chromium;
  await ensureChromium({ chromium, root, env, onStatus: input.onStatus });
  const axe = await importFromCache("axe-core");
  const axeSource = axe.default.source;
  const lighthouse = (await importFromCache("lighthouse")).default;
  const launch = (await importFromCache("chrome-launcher")).launch;
  const parser = require2("typescript");
  return { parser, chromium, axeSource, lighthouse, launchChrome: launch };
}
async function ensureChromium(input) {
  if (existsSync(input.chromium.executablePath())) return;
  input.onStatus(
    "kody app check: downloading the Playwright Chromium browser (first run only)\u2026"
  );
  const require2 = createRequire(join3(input.root, "package.json"));
  const cli = join3(
    require2.resolve("playwright-core/package.json"),
    "..",
    "cli.js"
  );
  const reason = await new Promise((resolve2) => {
    const child = spawn(
      process.execPath,
      [cli, "install", "chromium", "--no-shell"],
      {
        env: input.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    let output = "";
    const collect = (chunk) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-16e3);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      resolve2("the download timed out after 600s");
    }, 6e5);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve2(error.message);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve2(code === 0 ? null : playwrightInstallFailure(output, code));
    });
  });
  if (reason !== null || !existsSync(input.chromium.executablePath())) {
    throw new StructuredCliError({
      code: "browser_download_failed",
      message: `Could not download the Playwright Chromium browser for kody app check (${reason ?? "the browser executable is still missing"}).`,
      where: input.chromium.executablePath(),
      fix: "Fix what the Playwright error above names (behind a proxy, set HTTPS_PROXY), then run `kody app check` again. A Chromium installed with `npx playwright install chromium` is used too; set PLAYWRIGHT_BROWSERS_PATH when it is not in the default Playwright browsers folder."
    });
  }
}
function playwrightInstallFailure(output, code) {
  const errors = [
    ...new Set(
      output.split("\n").map((line) => /^\s*Error: (.+)$/.exec(line)?.[1]?.trim()).filter((message) => Boolean(message))
    )
  ];
  const exited = `playwright install exited ${code ?? "without a code"}`;
  return errors.length > 0 ? `${exited}: ${errors.join("; ")}` : exited;
}
function toolsInstallFailedError(input) {
  const specs = Object.entries(appCheckDependencies).map(([name, version]) => `${name}@${version}`).join(" ");
  return new StructuredCliError({
    code: "app_check_tools_install_failed",
    message: `Could not install the kody app check tools (${input.reason}).`,
    where: input.root,
    fix: `Connect to the network and run \`kody app check\` again so the CLI can install ${specs} into the Kody cache. Offline? Set KODY_CACHE_DIR to a writable cache where those packages are already installed.`,
    details: { packages: specs, cacheDir: input.root }
  });
}

// src/app-check/report.ts
var lighthouseCategories = [
  "performance",
  "accessibility",
  "best-practices",
  "seo"
];
var lighthouseThresholds = {
  performance: 50,
  accessibility: 90,
  "best-practices": 90,
  seo: 90
};
var impactRank = {
  critical: 0,
  serious: 1,
  moderate: 2,
  minor: 3
};
var markdownListLimit = 10;
var markdownSelectorLimit = 3;
function mergeAccessibilityRules(variants) {
  const byId = /* @__PURE__ */ new Map();
  for (const variant of variants) {
    const variantKey = `${variant.viewport}-${variant.colorScheme}`;
    for (const violation of variant.violations) {
      const impact = violation.impact ?? "minor";
      const existing = byId.get(violation.id);
      const rule = existing ?? {
        id: violation.id,
        impact,
        help: violation.help,
        helpUrl: violation.helpUrl,
        selectors: [],
        variants: []
      };
      if (impactRank[impact] < impactRank[rule.impact]) rule.impact = impact;
      if (!rule.variants.includes(variantKey)) rule.variants.push(variantKey);
      for (const node of violation.nodes) {
        const selector = node.target.join(" ");
        if (!rule.selectors.includes(selector)) rule.selectors.push(selector);
      }
      byId.set(violation.id, rule);
    }
  }
  return [...byId.values()].sort(
    (a, b) => impactRank[a.impact] - impactRank[b.impact] || b.selectors.length - a.selectors.length || a.id.localeCompare(b.id)
  );
}
function dedupeConsoleErrors(entries) {
  const byMessage = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    const message = entry.message.trim();
    if (!message) continue;
    const existing = byMessage.get(message);
    if (existing) {
      existing.count += 1;
      if (!existing.sources.includes(entry.source))
        existing.sources.push(entry.source);
      continue;
    }
    byMessage.set(message, { message, sources: [entry.source], count: 1 });
  }
  return [...byMessage.values()].sort((a, b) => b.count - a.count);
}
function categoryLabel(category) {
  switch (category) {
    case "performance":
      return "Performance";
    case "accessibility":
      return "Accessibility";
    case "best-practices":
      return "Best practices";
    case "seo":
      return "SEO";
  }
}
function firstLine(text) {
  return text.split("\n")[0]?.trim() ?? "";
}
function sentence(text) {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}
function collectIssues(input) {
  const issues = [];
  const badStatus = input.screenshots.find(
    (shot) => shot.status !== null && shot.status >= 400
  );
  if (badStatus) {
    issues.push({
      kind: "page_status",
      message: `The page responded with HTTP ${badStatus.status}. Fix the app so its root route renders.`
    });
  }
  for (const error of input.consoleErrors) {
    issues.push({
      kind: "console",
      message: `Console error: ${sentence(firstLine(error.message))}`
    });
  }
  for (const rule of input.rules) {
    if (rule.impact !== "critical" && rule.impact !== "serious") continue;
    issues.push({
      kind: "accessibility",
      message: `Accessibility (${rule.impact}) ${rule.id}: ${rule.help} (${rule.selectors[0] ?? "page"}).`
    });
  }
  if (input.lighthouse.error) {
    issues.push({
      kind: "lighthouse",
      message: `Lighthouse could not score the page: ${sentence(firstLine(input.lighthouse.error))}`
    });
  }
  const belowThreshold = lighthouseCategories.map((category) => ({
    category,
    score: input.lighthouse.scores[category]
  })).filter(
    (entry) => entry.score !== null && entry.score < lighthouseThresholds[entry.category]
  ).sort(
    (a, b) => a.score - lighthouseThresholds[a.category] - (b.score - lighthouseThresholds[b.category])
  );
  for (const { category, score } of belowThreshold) {
    issues.push({
      kind: "lighthouse",
      message: `Lighthouse ${categoryLabel(category).toLowerCase()} is ${score} (target ${lighthouseThresholds[category]} or more).`
    });
  }
  return issues;
}
function summarize(input) {
  const [top, ...rest] = input.issues;
  if (top?.kind === "audit_not_run") {
    return `Result: FAIL. Not every audit ran, so this is not a clean result. ${input.issues.map((issue) => issue.message).join(" ")} That is a kody app check problem, not a finding about the app; run \`kody app check\` again, and report it if it repeats.`;
  }
  if (top) {
    const more = rest.length > 0 ? ` ${rest.length === 1 ? "1 more issue follows" : `${rest.length} more issues follow`} below.` : "";
    return `Result: FAIL. Most important issue: ${top.message}${more} Fix the issues, then run \`kody app check\` again.`;
  }
  const minor = input.rules[0];
  return minor ? `Result: PASS. No console errors, no critical or serious accessibility violations, and Lighthouse scores meet their targets. Worth fixing next: ${minor.id} (${minor.impact}): ${minor.help}.` : "Result: PASS. No console errors, no accessibility violations, and Lighthouse scores meet their targets.";
}
function buildAppCheckReport(input) {
  const rules = mergeAccessibilityRules(input.axe);
  const consoleErrors = dedupeConsoleErrors(input.consoleEntries);
  const issues = collectIssues({
    screenshots: input.screenshots,
    rules,
    lighthouse: input.lighthouse,
    consoleErrors
  });
  for (const [reason, variants] of axeNotRun(input.axe)) {
    issues.push({
      kind: "audit_not_run",
      message: `axe did not run on ${variants.join(", ")}, so accessibility there was not checked: ${sentence(reason)}`
    });
  }
  return {
    version: 1,
    cliVersion: input.cliVersion ?? readCliPackageVersion(),
    dependencies: { ...input.dependencies ?? appCheckDependencies },
    result: issues.length === 0 ? "pass" : "fail",
    summary: summarize({ issues, rules }),
    package: input.package,
    url: input.url,
    target: input.target,
    checkedAt: input.checkedAt,
    outputDir: input.outputDir,
    issues,
    screenshots: input.screenshots,
    accessibility: { rules, variants: input.axe },
    lighthouse: { ...input.lighthouse, thresholds: lighthouseThresholds },
    console: { errors: consoleErrors, entries: input.consoleEntries }
  };
}
function axeNotRun(variants) {
  const byReason = /* @__PURE__ */ new Map();
  for (const variant of variants) {
    if (variant.error === void 0) continue;
    const reason = firstLine(variant.error) || "unknown error";
    const names = byReason.get(reason) ?? [];
    names.push(`${variant.viewport} ${variant.colorScheme}`);
    byReason.set(reason, names);
  }
  return byReason;
}
function inlineCode(text) {
  const clean = text.replace(/\s+/g, " ").trim();
  const fence = clean.includes("`") ? "``" : "`";
  return `${fence}${clean}${fence}`;
}
function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}
function remainder(count, noun) {
  return count > 0 ? ["", `And ${count} more ${noun} in app-check.json.`] : [];
}
function formatAppCheckMarkdown(report) {
  const lines = [
    `# kody app check: ${report.package.name}`,
    "",
    report.summary,
    "",
    `Checked ${report.url} (target ${report.target}) with kody CLI ${report.cliVersion} at ${report.checkedAt}.`,
    "",
    "## Screenshots",
    ""
  ];
  for (const shot of report.screenshots) {
    lines.push(`- ${shot.viewport} ${shot.colorScheme}: ${shot.path}`);
  }
  lines.push("", "## Accessibility violations", "");
  const rules = report.accessibility.rules;
  const notRun = axeNotRun(report.accessibility.variants);
  const checkedVariants = report.accessibility.variants.filter(
    (variant) => variant.error === void 0
  ).length;
  if (rules.length === 0) {
    lines.push(
      notRun.size === 0 ? "None found." : checkedVariants === 0 ? "Not checked: axe did not run." : "None found in the variants axe checked."
    );
  } else {
    for (const rule of rules.slice(0, markdownListLimit)) {
      const selectors = rule.selectors.slice(0, markdownSelectorLimit).map((selector) => inlineCode(truncate(selector, 120))).join(", ");
      const extraSelectors = rule.selectors.length - markdownSelectorLimit;
      lines.push(
        `- **${rule.impact}** ${rule.id}: ${rule.help}. Selectors: ${selectors}${extraSelectors > 0 ? ` and ${extraSelectors} more` : ""}. ${rule.helpUrl}`
      );
    }
    lines.push(
      ...remainder(
        rules.length - markdownListLimit,
        rules.length - markdownListLimit === 1 ? "rule" : "rules"
      )
    );
  }
  for (const [reason, variants] of notRun) {
    lines.push("", `axe did not run on ${variants.join(", ")}: ${reason}`);
  }
  lines.push("", "## Lighthouse scores", "");
  if (report.lighthouse.error) {
    lines.push(
      `Lighthouse could not score the page: ${firstLine(report.lighthouse.error)}`,
      ""
    );
  }
  for (const category of lighthouseCategories) {
    const score = report.lighthouse.scores[category];
    lines.push(
      `- ${categoryLabel(category)}: ${score ?? "not scored"} (target ${lighthouseThresholds[category]})`
    );
  }
  lines.push("", "## Console errors", "");
  const errors = report.console.errors;
  if (errors.length === 0) {
    lines.push("None.");
  } else {
    for (const error of errors.slice(0, markdownListLimit)) {
      lines.push(
        `- ${inlineCode(truncate(firstLine(error.message), 300))}${error.count > 1 ? ` (${error.count} times)` : ""}`
      );
    }
    lines.push(
      ...remainder(
        errors.length - markdownListLimit,
        errors.length - markdownListLimit === 1 ? "error" : "errors"
      )
    );
  }
  lines.push("", "## Suggestions", "");
  const suggestions = report.suggestions ?? [];
  if (!suggestions.length) lines.push("None observed.");
  for (const item of suggestions.slice(0, 5))
    lines.push(
      `- [${item.check}](${item.guidance}) ${inlineCode(item.selector)} (${item.variant}): ${item.message}`
    );
  lines.push(...remainder(suggestions.length - 5, "suggestions"));
  if (report.coverage) {
    lines.push("", "## Coverage", "");
    for (const [label, items] of [
      ["Pages", report.coverage.pages],
      ["Interactions", report.coverage.interactions],
      ["Checks", report.coverage.checks],
      ["Not run", report.coverage.notRun]
    ]) {
      lines.push(
        "- " + label + ": " + (items.map(inlineCode).join(", ") || "none")
      );
    }
  }
  lines.push(
    "",
    "[Build a well-made Kody app](https://kody.codes/docs/agent-wiki-building-apps.md)",
    "",
    "Resolve report failures, investigate checks that couldn't run, and use judgment on advisory suggestions."
  );
  if (report.appGuide) lines.push("", report.appGuide);
  lines.push("");
  return lines.join("\n");
}

// src/app-check/run-app-check.ts
var viewports = {
  desktop: {
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false
  },
  mobile: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true
  }
};
var colorSchemes = ["light", "dark"];
var previewReadyTimeoutMs = 18e4;
var pageTimeoutMs = 3e4;
function defaultAppCheckOutputDir(packageRoot) {
  return join4(packageRoot, ".kody", "app-check");
}
async function runAppCheck(input) {
  const manifest = await loadPackageManifest(
    resolve(input.packageDir ?? process.cwd())
  );
  if (!manifest.app) {
    throw new StructuredCliError({
      code: "dev_surface_missing",
      message: `${manifest.name} has no kody.app.entry, so there is no app to check.`,
      where: manifest.root,
      fix: 'Set `"kody": { "app": { "entry": "./app/router.ts" } }` in package.json, then run `kody app check` again.'
    });
  }
  const outputDir = resolve(
    input.outputDir ?? defaultAppCheckOutputDir(manifest.root)
  );
  const ownsOutputDir = input.outputDir === void 0;
  const status = (message) => input.io.stderr(`${message}
`);
  const consoleEntries = [];
  const onServerError = (message) => consoleEntries.push({ source: "server", message });
  const running = await findRunningDevServer({
    root: manifest.root,
    target: input.target,
    appId: manifest.appId ?? "default"
  });
  let preview;
  const attach = running && (running.registration.org === input.org || input.target === "mock" && input.org === void 0);
  if (attach) {
    status(
      `kody app check: using the running kody dev preview for ${manifest.name} (pid ${running.registration.pid})\u2026`
    );
    preview = attachDevPreview({
      origin: running.registration.origin,
      status: running.status,
      onServerError,
      onStatus: status
    });
  } else {
    status(
      `kody app check: starting the kody dev preview for ${manifest.name}\u2026`
    );
    preview = await startDevPreview({
      packageRoot: manifest.root,
      target: input.target,
      ...input.org ? { org: input.org } : {},
      ...input.env ? { env: input.env } : {},
      onServerError
    });
  }
  let report;
  const advisory = newSuggestions();
  try {
    const assertAppBuilds = (servedErrorPage = false) => assertPreviewServesApp({
      preview,
      packageName: manifest.name,
      packageRoot: manifest.root,
      servedErrorPage
    });
    await assertAppBuilds();
    const tools = await loadAppCheckTools({
      ...input.env ? { env: input.env } : {},
      onStatus: status
    });
    await mkdir(outputDir, { recursive: true });
    if (ownsOutputDir) await writeFile(join4(outputDir, ".gitignore"), "*\n");
    status(`kody app check: rendering ${preview.url}\u2026`);
    const browser = await launchBrowser(tools);
    let screenshots;
    let axe;
    try {
      ;
      ({ screenshots, axe } = await renderVariants({
        browser,
        tools,
        url: preview.url,
        outputDir,
        consoleEntries,
        onStatus: status,
        onBuildErrorPage: () => assertAppBuilds(true)
      }));
      status("kody app check: running Lighthouse\u2026");
      const lighthouse = await runLighthouse({ tools, url: preview.url });
      await assertAppBuilds();
      await preview.collectServerErrors();
      report = buildAppCheckReport({
        package: { name: manifest.name, root: manifest.root },
        url: preview.url,
        target: input.target,
        checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
        outputDir,
        screenshots,
        axe,
        lighthouse,
        consoleEntries: [...consoleEntries]
      });
      await observeVariants(
        browser,
        viewports,
        preview.url,
        manifest.root,
        input.target === "mock" && !attach,
        advisory
      ).catch(() => advisory.coverage.notRun.push("Browser suggestions"));
    } finally {
      await browser.close().catch(
        (error) => status(
          `kody app check: could not close the browser (${errorText(error)}).`
        )
      );
    }
    await scanSources(manifest.root, tools.parser, advisory).catch(
      () => advisory.coverage.notRun.push("Source analysis")
    );
    orderSuggestions(advisory);
    Object.assign(report, advisory);
  } finally {
    await preview.close();
  }
  report.appGuide = await input.guide?.(manifest.name, manifest.appId ?? "default").catch(() => void 0);
  const markdownPath = join4(outputDir, "app-check.md");
  const jsonPath = join4(outputDir, "app-check.json");
  await writeFile(markdownPath, formatAppCheckMarkdown(report));
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}
`);
  if (input.json) {
    input.io.stdout(
      `${JSON.stringify({
        result: report.result,
        summary: report.summary,
        suggestions: report.suggestions,
        coverage: report.coverage,
        appGuide: report.appGuide,
        markdown: markdownPath,
        json: jsonPath
      })}
`
    );
  } else {
    input.io.stdout(
      `${report.summary}
${report.appGuide ?? ""}
https://kody.codes/docs/agent-wiki-building-apps.md
Report: ${markdownPath}
Full results: ${jsonPath}
`
    );
  }
  return 0;
}
async function freePort() {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}
function attachDevPreview(input) {
  const seenSeq = lastSeq(input.status.serverErrors ?? []);
  const statusUrl = new URL(devStatusPath, input.origin).href;
  return {
    url: input.status.url,
    statusUrl,
    async collectServerErrors() {
      const status = await readDevStatus(statusUrl);
      if (!status?.serverErrors) {
        input.onStatus(
          "kody app check: could not read server errors from the running kody dev, so the report lists browser errors only. Restart kody dev with this CLI version to include them."
        );
        return;
      }
      const fresh = status.serverErrors.filter((error) => error.seq > seenSeq);
      if (fresh[0] && fresh[0].seq > seenSeq + 1) {
        input.onStatus(
          `kody app check: the running kody dev logged more server errors than it keeps, so the report lists the latest ${fresh.length}.`
        );
      }
      for (const error of fresh) input.onServerError(error.message);
    },
    async close() {
    }
  };
}
function lastSeq(errors) {
  return errors.at(-1)?.seq ?? 0;
}
async function readDevStatus(statusUrl) {
  return await fetch(statusUrl, { signal: AbortSignal.timeout(5e3) }).then(
    (response) => response.ok ? response.json() : null
  ).catch(() => null);
}
async function assertPreviewServesApp(input) {
  const status = await readDevStatus(input.preview.statusUrl);
  if (status?.state !== "build_error" && !input.servedErrorPage) return;
  const buildError = status?.lastError?.kind === "build" ? status.lastError : null;
  const detail = buildError ? `
${buildError.message.trim().split("\n").slice(0, 12).join("\n")}` : "";
  throw new StructuredCliError({
    code: "app_check_build_error",
    message: `kody dev could not build ${input.packageName}, so the preview at ${input.preview.url} serves its build-error page instead of the app. kody app check did not audit it.${detail}`,
    where: buildError?.file ? resolve(input.packageRoot, buildError.file) : input.packageRoot,
    fix: `Fix the build error (open ${input.preview.url} or see the kody dev output for all of it), then run \`kody app check\` again.`
  });
}
async function startDevPreview(input) {
  const cliEntry = process.argv[1];
  if (!cliEntry) {
    throw new StructuredCliError({
      code: "app_check_preview_failed",
      message: "Could not find the running kody CLI entry to start the preview.",
      fix: "Run `kody app check` through the `kody` command."
    });
  }
  const port = await freePort();
  const child = spawn2(
    process.execPath,
    [
      ...process.execArgv,
      cliEntry,
      "dev",
      "serve",
      "--json",
      "--no-live-reload",
      "--port",
      String(port),
      "--target",
      input.target,
      ...input.org ? ["--org", input.org] : []
    ],
    {
      cwd: input.packageRoot,
      env: appCheckPreviewEnv(input.packageRoot, input.env ?? process.env),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    }
  );
  let stderrTail = "";
  child.stderr?.on("data", (chunk) => {
    stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-8e3);
  });
  const exitCodes = {
    SIGINT: 130,
    SIGTERM: 143,
    SIGHUP: 129
  };
  const onSignal = (signal) => {
    void stopChild(child).finally(() => process.exit(exitCodes[signal] ?? 1));
  };
  for (const signal of Object.keys(exitCodes)) {
    process.once(signal, onSignal);
  }
  const close = async () => {
    for (const signal of Object.keys(exitCodes)) {
      process.off(signal, onSignal);
    }
    await stopChild(child);
  };
  const ready = new Promise(
    (resolveReady, reject) => {
      const timer = setTimeout(() => {
        reject(
          previewFailedError(
            `it was not ready after ${previewReadyTimeoutMs / 1e3}s`,
            stderrTail
          )
        );
      }, previewReadyTimeoutMs);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(previewFailedError(error.message, stderrTail));
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(
          previewFailedError(`kody dev exited with code ${code}`, stderrTail)
        );
      });
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        if (event.type === "ready") {
          clearTimeout(timer);
          resolveReady({ url: event.url, statusUrl: event.statusUrl });
          return;
        }
        const message = devEventServerError(event);
        if (message) input.onServerError(message);
      });
    }
  );
  try {
    return {
      ...await ready,
      collectServerErrors: async () => {
      },
      close
    };
  } catch (error) {
    await close();
    throw error;
  }
}
function appCheckPreviewEnv(packageRoot, env) {
  return {
    ...env,
    [localKodyStateDirEnvVar]: `${localKodyStateDir(packageRoot, env)}-app-check`
  };
}
function previewFailedError(reason, stderr) {
  const tail = stderr.trim().split("\n").slice(-5).join("\n");
  return new StructuredCliError({
    code: "app_check_preview_failed",
    message: `The kody dev preview did not start (${reason}).${tail ? `
${tail}` : ""}`,
    fix: "Run `kody dev` in the package to see the full error, fix it, then run `kody app check` again."
  });
}
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(
    (resolveExit) => child.once("exit", () => resolveExit())
  );
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 1e4);
  await exited;
  clearTimeout(timer);
}
async function launchBrowser(tools) {
  try {
    return await tools.chromium.launch({ headless: true, channel: "chromium" });
  } catch (error) {
    throw new StructuredCliError({
      code: "browser_launch_failed",
      message: `Could not launch Playwright Chromium (${error instanceof Error ? firstLine2(error.message) : String(error)}).`,
      where: tools.chromium.executablePath(),
      fix: "On Linux, install the browser system libraries with `npx playwright install-deps chromium`, then run `kody app check` again."
    });
  }
}
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}
function firstLine2(text) {
  return text.split("\n")[0]?.trim() ?? "";
}
async function renderVariants(input) {
  const screenshots = [];
  const axe = [];
  for (const viewport of ["desktop", "mobile"]) {
    for (const colorScheme of colorSchemes) {
      const context = await input.browser.newContext({
        ...viewports[viewport],
        colorScheme
      });
      try {
        const page = await context.newPage();
        page.on("console", (message) => {
          const msg = message;
          if (msg.type() !== "error") return;
          const url = msg.location().url;
          input.consoleEntries.push({
            source: "browser",
            message: msg.text(),
            viewport,
            colorScheme,
            ...url ? { url } : {}
          });
        });
        page.on("pageerror", (error) => {
          const err = error;
          input.consoleEntries.push({
            source: "page",
            message: err.message || String(err),
            viewport,
            colorScheme
          });
        });
        const variant = `${viewport} ${colorScheme}`;
        const response = await page.goto(input.url, { waitUntil: "load", timeout: pageTimeoutMs }).catch((error) => {
          input.consoleEntries.push({
            source: "page",
            message: `Page did not finish loading: ${firstLine2(errorText(error))}`,
            viewport,
            colorScheme
          });
          return null;
        });
        if (response?.headers()["x-kody-dev-error"] === "build") {
          await input.onBuildErrorPage();
        }
        await page.waitForLoadState("networkidle", { timeout: 5e3 }).catch(
          () => input.onStatus(
            `kody app check: ${variant} still had network activity after 5s; capturing it as is.`
          )
        );
        const path = join4(input.outputDir, `${viewport}-${colorScheme}.png`);
        await page.screenshot({ path, fullPage: true });
        screenshots.push({
          viewport,
          colorScheme,
          path,
          status: response ? response.status() : null
        });
        axe.push({
          viewport,
          colorScheme,
          ...await runAxe(page, input.tools.axeSource)
        });
      } finally {
        await context.close().catch(
          (error) => input.onStatus(
            `kody app check: could not close the ${viewport} ${colorScheme} page (${errorText(error)}).`
          )
        );
      }
    }
  }
  return { screenshots, axe };
}
async function runAxe(page, axeSource) {
  try {
    await page.evaluate(axeSource);
    const violations = await page.evaluate(async () => {
      const axe = globalThis.axe;
      const result = await axe.run();
      return result.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        helpUrl: violation.helpUrl,
        description: violation.description,
        nodes: violation.nodes.map((node) => ({
          target: node.target.map(String),
          html: node.html,
          failureSummary: node.failureSummary
        }))
      }));
    });
    return { violations };
  } catch (error) {
    return {
      violations: [],
      error: error instanceof Error ? error.message : String(error)
    };
  }
}
async function runLighthouse(input) {
  const empty = Object.fromEntries(
    lighthouseCategories.map((category) => [category, null])
  );
  let chrome;
  try {
    chrome = await input.tools.launchChrome({
      chromePath: input.tools.chromium.executablePath(),
      chromeFlags: ["--headless=new", "--no-sandbox", "--disable-gpu"]
    });
    const result = await input.tools.lighthouse(input.url, {
      port: chrome.port,
      output: "json",
      logLevel: "error",
      onlyCategories: [...lighthouseCategories]
    });
    const lhr = result?.lhr;
    if (!lhr) return { scores: empty, error: "Lighthouse returned no result." };
    const scores = { ...empty };
    for (const category of lighthouseCategories) {
      const score = lhr.categories[category]?.score;
      scores[category] = typeof score === "number" ? Math.round(score * 100) : null;
    }
    return {
      scores,
      ...lhr.runtimeError?.message ? { error: lhr.runtimeError.message } : {}
    };
  } catch (error) {
    return {
      scores: empty,
      error: error instanceof Error ? error.message : String(error)
    };
  } finally {
    await chrome?.kill();
  }
}
export {
  runAppCheck,
  runAxe
};
