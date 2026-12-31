import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/host-catalog.ts
import { join } from "node:path";

// src/process-info.ts
function processHaystack(process2) {
  return `${process2.name} ${process2.cmd ?? ""}`;
}
function processBaseName(process2) {
  return process2.name.replace(/\.exe$/iu, "").trim().toLowerCase();
}
function nameEquals(process2, ...names) {
  const base = processBaseName(process2);
  return names.some((name) => base === name.toLowerCase());
}
function haystackMatches(process2, pattern) {
  return pattern.test(processHaystack(process2));
}

// src/host-catalog.ts
var hostIds = [
  "amazon-q",
  "antigravity",
  "claude-code",
  "claude-desktop",
  "cline",
  "cline-cli",
  "codex",
  "copilot-cli",
  "cursor",
  "fx",
  "gemini-cli",
  "goose",
  "grok-build",
  "jetbrains",
  "kilo-code",
  "kimi-code",
  "kiro-cli",
  "mastracode",
  "mcporter",
  "opencode",
  "pi",
  "qwen-code",
  "visual-studio",
  "vscode",
  "vscode-insiders",
  "windsurf",
  "zed"
];
var hostAliases = {
  "cline-vscode": "cline",
  codeium: "windsurf",
  cascade: "windsurf",
  gemini: "gemini-cli",
  "github-copilot-cli": "copilot-cli",
  kilo: "kilo-code",
  kilocode: "kilo-code",
  kimi: "kimi-code",
  kiro: "kiro-cli",
  mastra: "mastracode",
  "pi-agent": "pi"
};
function isClaudeDesktop(process2) {
  if (haystackMatches(process2, /Claude\.app|claude-desktop|Claude Helper/iu)) {
    return true;
  }
  const raw = process2.name.replace(/\.exe$/iu, "").trim();
  return raw === "Claude" || raw.startsWith("Claude ");
}
function isHostId(value) {
  return hostIds.includes(value);
}
function parseHostIds(raw) {
  const ids = raw.split(",").map((part) => part.trim()).filter(Boolean);
  if (ids.length === 0) {
    throw new Error(
      `Provide at least one client id. Known: ${hostIds.join(", ")}`
    );
  }
  const known = [];
  for (const id of ids) {
    if (id === "grok" || id === "chatgpt" || id === "claude.ai") {
      throw new Error(
        `"${id}" is a web client. For the local Grok Build CLI use grok-build. For web-based clients see https://kody.codes/onboarding`
      );
    }
    const resolved = hostAliases[id] ?? id;
    if (!isHostId(resolved)) {
      throw new Error(`Unknown client "${id}". Known: ${hostIds.join(", ")}`);
    }
    known.push(resolved);
  }
  return known;
}
var jetbrainsNames = [
  "clion",
  "datagrip",
  "goland",
  "idea",
  "idea64",
  "intellij",
  "phpstorm",
  "pycharm",
  "pycharm64",
  "rider",
  "rubymine",
  "rustrover",
  "webstorm",
  "webstorm64"
];
var hostCatalog = [
  {
    id: "cursor",
    label: "Cursor",
    kind: "file",
    matches: (process2) => nameEquals(process2, "cursor") || haystackMatches(process2, /Cursor\.app/iu)
  },
  {
    id: "vscode-insiders",
    label: "VS Code Insiders",
    kind: "file",
    matches: (process2) => /insiders/iu.test(process2.name) && (/code/iu.test(process2.name) || haystackMatches(process2, /code/iu))
  },
  {
    id: "vscode",
    label: "VS Code",
    kind: "file",
    matches: (process2) => {
      if (haystackMatches(process2, /insiders|cursor|windsurf|antigravity/iu))
        return false;
      const base = process2.name.replace(/\.exe$/iu, "").trim().toLowerCase();
      return base === "code" || base === "code - oss" || base.startsWith("code helper") || haystackMatches(process2, /Visual Studio Code\.app/iu);
    }
  },
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    kind: "manual",
    matches: isClaudeDesktop
  },
  {
    id: "claude-code",
    label: "Claude Code",
    kind: "command",
    matches: (process2) => nameEquals(process2, "claude") && !isClaudeDesktop(process2)
  },
  {
    id: "codex",
    label: "Codex",
    kind: "file",
    matches: (process2) => nameEquals(process2, "codex") || haystackMatches(process2, /Codex\.app/iu)
  },
  {
    id: "opencode",
    label: "OpenCode",
    kind: "file",
    matches: (process2) => nameEquals(process2, "opencode")
  },
  {
    id: "goose",
    label: "Goose",
    kind: "file",
    matches: (process2) => nameEquals(process2, "goose", "goosed") || haystackMatches(process2, /Goose\.app/iu)
  },
  {
    id: "windsurf",
    label: "Windsurf",
    kind: "file",
    matches: (process2) => nameEquals(process2, "windsurf") || haystackMatches(process2, /Windsurf\.app/iu)
  },
  {
    id: "zed",
    label: "Zed",
    kind: "file",
    matches: (process2) => nameEquals(process2, "zed") || haystackMatches(process2, /Zed\.app/iu)
  },
  {
    id: "copilot-cli",
    label: "Copilot CLI",
    kind: "command",
    matches: (process2) => nameEquals(process2, "copilot")
  },
  {
    id: "gemini-cli",
    label: "Gemini CLI",
    kind: "command",
    matches: (process2) => nameEquals(process2, "gemini")
  },
  {
    id: "qwen-code",
    label: "Qwen Code",
    kind: "file",
    matches: (process2) => nameEquals(process2, "qwen")
  },
  {
    id: "amazon-q",
    label: "Amazon Q",
    kind: "file",
    matches: (process2) => haystackMatches(process2, /amazon.?q/iu) || nameEquals(process2, "q") && haystackMatches(process2, /amazon/iu)
  },
  {
    id: "antigravity",
    label: "Antigravity",
    kind: "file",
    matches: (process2) => nameEquals(process2, "antigravity") || haystackMatches(process2, /Antigravity\.app/iu)
  },
  {
    id: "cline",
    label: "Cline",
    kind: "file",
    matches: (process2) => nameEquals(process2, "cline-vscode") || haystackMatches(process2, /cline-vscode/iu)
  },
  {
    id: "cline-cli",
    label: "Cline CLI",
    kind: "command",
    matches: (process2) => nameEquals(process2, "cline")
  },
  {
    id: "grok-build",
    label: "Grok Build",
    kind: "file",
    matches: (process2) => nameEquals(process2, "grok")
  },
  {
    id: "mcporter",
    label: "MCPorter",
    kind: "file",
    matches: (process2) => nameEquals(process2, "mcporter")
  },
  {
    id: "kilo-code",
    label: "Kilo Code",
    kind: "file",
    matches: (process2) => nameEquals(process2, "kilo") || haystackMatches(process2, /Kilo\.app|kilocode\.kilo-code|kilo-code/iu)
  },
  {
    id: "kimi-code",
    label: "Kimi Code",
    kind: "command",
    matches: (process2) => nameEquals(process2, "kimi")
  },
  {
    id: "kiro-cli",
    label: "Kiro CLI",
    kind: "file",
    matches: (process2) => nameEquals(process2, "kiro") || haystackMatches(process2, /Kiro\.app/iu)
  },
  {
    id: "mastracode",
    label: "Mastra Code",
    kind: "file",
    matches: (process2) => nameEquals(process2, "mastra", "mastracode")
  },
  {
    id: "fx",
    label: "fx",
    kind: "file",
    matches: (process2) => nameEquals(process2, "fx")
  },
  {
    id: "pi",
    label: "Pi",
    kind: "file",
    matches: (process2) => nameEquals(process2, "pi")
  },
  {
    id: "visual-studio",
    label: "Visual Studio",
    kind: "file",
    matches: (process2) => nameEquals(process2, "devenv")
  },
  {
    id: "jetbrains",
    label: "JetBrains IDE",
    kind: "manual",
    matches: (process2) => nameEquals(process2, ...jetbrainsNames) || haystackMatches(
      process2,
      /IntelliJ IDEA|PyCharm|WebStorm|GoLand|RustRover|PhpStorm|CLion|Rider|RubyMine|DataGrip/u
    )
  }
];
function hostById(id) {
  const host = hostCatalog.find((candidate) => candidate.id === id);
  if (!host) throw new Error(`Unknown host: ${id}`);
  return host;
}
function configHome(home, platform = process.platform) {
  return platform === "win32" ? join(home, "AppData", "Roaming") : join(home, ".config");
}
function applicationSupport(home, app, platform = process.platform) {
  if (platform === "darwin")
    return join(home, "Library", "Application Support", app);
  if (platform === "win32") return join(home, "AppData", "Roaming", app);
  return join(home, ".config", app);
}
function hostConfigPath(input) {
  const platform = input.platform ?? process.platform;
  if (input.project) {
    switch (input.id) {
      case "cursor":
        return join(input.cwd, ".cursor", "mcp.json");
      case "vscode":
      case "vscode-insiders":
      case "copilot-cli":
        return join(input.cwd, ".vscode", "mcp.json");
      case "claude-code":
        return join(input.cwd, ".mcp.json");
      case "opencode":
        return join(input.cwd, "opencode.json");
      case "codex":
        return join(input.cwd, ".codex", "config.toml");
      case "gemini-cli":
        return join(input.cwd, ".gemini", "settings.json");
      case "qwen-code":
        return join(input.cwd, ".qwen", "settings.json");
      case "amazon-q":
        return join(input.cwd, ".amazonq", "mcp.json");
      case "zed":
        return join(input.cwd, ".zed", "settings.json");
      case "grok-build":
        return join(input.cwd, ".grok", "config.toml");
      case "mcporter":
        return join(input.cwd, "config", "mcporter.json");
      case "kilo-code":
        return join(input.cwd, "kilo.json");
      case "kimi-code":
        return join(input.cwd, ".kimi-code", "mcp.json");
      case "kiro-cli":
        return join(input.cwd, ".kiro", "settings", "mcp.json");
      case "mastracode":
        return join(input.cwd, ".mastracode", "mcp.json");
      case "pi":
        return join(input.cwd, ".pi", "mcp.json");
      case "antigravity":
      case "claude-desktop":
      case "cline":
      case "cline-cli":
      case "fx":
      case "goose":
      case "windsurf":
      case "visual-studio":
      case "jetbrains":
        return null;
      default: {
        const exhaustive = input.id;
        return exhaustive;
      }
    }
  }
  switch (input.id) {
    case "cursor":
      return join(input.home, ".cursor", "mcp.json");
    case "vscode":
      return join(
        applicationSupport(input.home, "Code", platform),
        "User",
        "mcp.json"
      );
    case "vscode-insiders":
      return join(
        applicationSupport(input.home, "Code - Insiders", platform),
        "User",
        "mcp.json"
      );
    case "claude-code":
      return join(input.home, ".claude.json");
    case "codex":
      return join(input.home, ".codex", "config.toml");
    case "opencode":
      return join(configHome(input.home, platform), "opencode", "opencode.json");
    case "goose":
      return join(configHome(input.home, platform), "goose", "config.yaml");
    case "windsurf":
      return join(input.home, ".codeium", "windsurf", "mcp_config.json");
    case "zed":
      return join(configHome(input.home, platform), "zed", "settings.json");
    case "copilot-cli":
      return join(input.home, ".copilot", "mcp-config.json");
    case "gemini-cli":
      return join(input.home, ".gemini", "settings.json");
    case "qwen-code":
      return join(input.home, ".qwen", "settings.json");
    case "amazon-q":
      return join(input.home, ".aws", "amazonq", "mcp.json");
    case "antigravity":
      return join(input.home, ".gemini", "config", "mcp_config.json");
    case "cline":
      return join(
        applicationSupport(input.home, "Code", platform),
        "User",
        "globalStorage",
        "saoudrizwan.claude-dev",
        "settings",
        "cline_mcp_settings.json"
      );
    case "cline-cli":
      return join(
        input.home,
        ".cline",
        "data",
        "settings",
        "cline_mcp_settings.json"
      );
    case "grok-build":
      return join(input.home, ".grok", "config.toml");
    case "mcporter":
      return join(input.home, ".mcporter", "mcporter.json");
    case "kilo-code":
      return join(configHome(input.home, platform), "kilo", "kilo.json");
    case "kimi-code":
      return join(input.home, ".kimi-code", "mcp.json");
    case "kiro-cli":
      return join(input.home, ".kiro", "settings", "mcp.json");
    case "mastracode":
      return join(input.home, ".mastracode", "mcp.json");
    case "fx":
      return join(input.home, ".fx", "mcp.json");
    case "pi":
      return join(input.home, ".pi", "agent", "mcp.json");
    case "visual-studio":
      return join(input.home, ".mcp.json");
    case "claude-desktop":
    case "jetbrains":
      return null;
    default: {
      const exhaustive = input.id;
      return exhaustive;
    }
  }
}
function encodeBase64Url(value) {
  return Buffer.from(value).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}
function buildCursorInstallUrl(mcpServerUrl) {
  const config = encodeBase64Url(JSON.stringify({ url: mcpServerUrl }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=kody&config=${config}`;
}
function buildVsCodeInstallUrl(mcpServerUrl, scheme = "vscode") {
  const config = encodeURIComponent(
    JSON.stringify({
      name: "kody",
      type: "http",
      url: mcpServerUrl
    })
  );
  return `${scheme}:mcp/install?${config}`;
}
function buildGooseInstallUrl(mcpServerUrl) {
  const params = new URLSearchParams({
    url: mcpServerUrl,
    type: "streamable_http",
    id: "kody",
    name: "Kody",
    description: "Kody personal assistant"
  });
  return `goose://extension?${params.toString()}`;
}

// src/login-notice.ts
function formatLoginUrlNotice(input) {
  const lead = input.openBrowser ? "Opening the Kody sign-in page in your browser.\nIf no browser window appears, copy this link into your browser:" : "Open this link in your browser to sign in to Kody:";
  return `${lead}

  ${input.url.href}

New to Kody? Create an account on that page; this login picks up where you left off.
Waiting for you to finish signing in\u2026
`;
}
var loginBrowserOpenFailedNotice = "Kody could not open your browser automatically. Copy the link above into your browser to continue.\nIf that browser is on another machine, press Ctrl+C and run `kody login --device` instead.\n";
function detectHeadlessLoginReason(env = process.env, platform = process.platform) {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return "ssh";
  if (platform !== "darwin" && platform !== "win32" && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return "no_display";
  }
  return null;
}
function describeHeadlessLoginReason(reason) {
  return reason === "ssh" ? "This looks like an SSH session" : "No display was found on this machine";
}
function formatDeviceLoginSuggestion(reason) {
  const why = describeHeadlessLoginReason(reason);
  return `${why}, so a browser here may not be able to finish the sign-in.
If it can't, press Ctrl+C and run \`kody login --device\` to sign in from any other device.

`;
}
function formatDeviceLoginNotice(input) {
  const minutes = Math.max(1, Math.round(input.expiresIn / 60));
  const direct = input.verificationUriComplete ? `
Or open this link, which fills in the code for you:

  ${input.verificationUriComplete}
` : "";
  return `To sign in, open this page on any device:

  ${input.verificationUri}

and enter the code:

  ${input.userCode}
${direct}
Only approve it if the page shows this same code. The code expires in ${minutes} minutes.
Waiting for approval\u2026
`;
}
function formatLoginSuccess(result) {
  const orgLabel = result.org ? ` as org ${result.org}` : result.credentials.org ? ` as org ${result.credentials.org}` : "";
  const accountLabel = result.account?.email ? ` (${result.account.email})` : result.account?.displayName ? ` (${result.account.displayName})` : "";
  const lines = [
    `Logged in to ${result.credentials.mcpUrl}${orgLabel}${accountLabel}.
`
  ];
  if (result.backendKind === "file" && result.backendPath) {
    lines.push(
      `OS keychain was unavailable; credentials saved at ${result.backendPath} (mode 0600).
`
    );
  } else {
    lines.push("Credentials stored in the OS keychain.\n");
  }
  return lines.join("");
}

export {
  hostIds,
  parseHostIds,
  hostCatalog,
  hostById,
  hostConfigPath,
  buildCursorInstallUrl,
  buildVsCodeInstallUrl,
  buildGooseInstallUrl,
  formatLoginUrlNotice,
  loginBrowserOpenFailedNotice,
  detectHeadlessLoginReason,
  describeHeadlessLoginReason,
  formatDeviceLoginSuggestion,
  formatDeviceLoginNotice,
  formatLoginSuccess
};
