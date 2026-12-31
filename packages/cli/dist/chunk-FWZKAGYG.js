import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  findRunningDevServer,
  isProcessAlive
} from "./chunk-DWNQLNSV.js";
import {
  loadPackageManifest
} from "./chunk-JZVYLD6I.js";
import {
  StructuredCliError
} from "./chunk-KHZYP6U4.js";
import {
  userCacheDir
} from "./chunk-YONLTW2W.js";

// ../shared/src/storage-sql-statement.ts
var maxStorageSqlQueryRows = 1e3;
function normalizeSqlParams(params) {
  if (!Array.isArray(params)) return [];
  return params.map((value) => {
    if (value === null || typeof value === "string" || typeof value === "number") {
      return value;
    }
    if (typeof value === "boolean") {
      return value ? 1 : 0;
    }
    throw new Error(
      "storage.sql params only support strings, numbers, booleans, and null."
    );
  });
}
var storageSqlReturningMutationVerbs = [
  "insert",
  "update",
  "delete",
  "replace"
];
var storageSqlWriteVerbs = [
  ...storageSqlReturningMutationVerbs,
  "create",
  "drop",
  "alter"
];
var storageSqlReturningMutationVerbInWithPattern = /(?:^|[^a-z0-9_])(?:insert|update|delete|replace\s+into)(?:[^a-z0-9_]|$)/;
function isSqlIdChar(char) {
  return /[a-z0-9_$]/i.test(char) || char.charCodeAt(0) >= 128;
}
function sqlBindParameterEnd(query, index) {
  const current = query.charAt(index);
  if (current === "?") {
    let end2 = index + 1;
    while (/[0-9]/.test(query.charAt(end2))) end2 += 1;
    return end2;
  }
  if (!"$@:#".includes(current) || !current) return index;
  if (current === "$" && index > 0 && isSqlIdChar(query.charAt(index - 1))) {
    return index;
  }
  let end = index + 1;
  let nameLength = 0;
  while (end < query.length) {
    const char = query.charAt(end);
    if (isSqlIdChar(char)) {
      nameLength += 1;
      end += 1;
    } else if (char === "(" && nameLength > 0) {
      end += 1;
      while (end < query.length && !/[\s)]/.test(query.charAt(end))) end += 1;
      if (query.charAt(end) === ")") end += 1;
      break;
    } else if (char === ":" && query.charAt(end + 1) === ":") {
      end += 2;
    } else {
      break;
    }
  }
  return nameLength > 0 ? end : index;
}
function maskSqlLiteralsAndComments(query) {
  return scanSql(query).masked;
}
function sqlBindParameterTokens(query) {
  return scanSql(query).parameters;
}
function scanSql(query) {
  const parameters = [];
  let masked = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktickQuote = false;
  let inBracketQuote = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let index = 0; index < query.length; index += 1) {
    const current = query.charAt(index);
    const next = query.charAt(index + 1);
    if (inLineComment) {
      masked += current === "\n" ? "\n" : " ";
      if (current === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      masked += " ";
      if (current === "*" && next === "/") {
        inBlockComment = false;
        masked += " ";
        index += 1;
      }
      continue;
    }
    if (inSingleQuote) {
      masked += " ";
      if (current === "'" && next === "'") {
        masked += " ";
        index += 1;
        continue;
      }
      if (current === "'") inSingleQuote = false;
      continue;
    }
    if (inDoubleQuote) {
      masked += " ";
      if (current === '"' && next === '"') {
        masked += " ";
        index += 1;
        continue;
      }
      if (current === '"') inDoubleQuote = false;
      continue;
    }
    if (inBacktickQuote) {
      masked += " ";
      if (current === "`") inBacktickQuote = false;
      continue;
    }
    if (inBracketQuote) {
      masked += " ";
      if (current === "]") inBracketQuote = false;
      continue;
    }
    if (current === "-" && next === "-") {
      inLineComment = true;
      masked += "  ";
      index += 1;
      continue;
    }
    if (current === "/" && next === "*") {
      inBlockComment = true;
      masked += "  ";
      index += 1;
      continue;
    }
    const parameterEnd = sqlBindParameterEnd(query, index);
    if (parameterEnd > index) {
      parameters.push(query.slice(index, parameterEnd));
      masked += " ".repeat(parameterEnd - index);
      index = parameterEnd - 1;
      continue;
    }
    if (current === "'") {
      inSingleQuote = true;
      masked += " ";
      continue;
    }
    if (current === '"') {
      inDoubleQuote = true;
      masked += " ";
      continue;
    }
    if (current === "`") {
      inBacktickQuote = true;
      masked += " ";
      continue;
    }
    if (current === "[") {
      inBracketQuote = true;
      masked += " ";
      continue;
    }
    masked += current;
  }
  return { masked, parameters };
}
function sqlStartsWithVerb(normalized, verbs) {
  for (const verb of verbs) {
    if (normalized.startsWith(verb)) return true;
  }
  return false;
}
function isStorageSqlReturningMutation(query) {
  const normalized = maskSqlLiteralsAndComments(query).trim().toLowerCase();
  if (!normalized) return false;
  if (sqlStartsWithVerb(normalized, storageSqlReturningMutationVerbs)) {
    return true;
  }
  if (!normalized.startsWith("with")) return false;
  return storageSqlReturningMutationVerbInWithPattern.test(normalized);
}
function isStorageSqlWrite(query) {
  const normalized = maskSqlLiteralsAndComments(query).trim().toLowerCase();
  if (!normalized) return false;
  if (sqlStartsWithVerb(normalized, storageSqlWriteVerbs)) return true;
  if (!normalized.startsWith("with")) return false;
  return storageSqlReturningMutationVerbInWithPattern.test(normalized);
}
var readOnlyStorageSqlPrefixes = [
  /^select(?![a-z0-9_])/,
  /^pragma\s+(?:table_info|index_list|index_info)\s*\(/,
  /^pragma\s+(?:database_list|table_list)(?![a-z0-9_])/
];
function hasMultipleSqlStatements(query) {
  return /;\s*[^\s;]/.test(maskSqlLiteralsAndComments(query));
}
function isReadOnlyStorageSqlQuery(query) {
  const trimmed = query.trim();
  if (!trimmed || hasMultipleSqlStatements(trimmed)) {
    return false;
  }
  const normalized = maskSqlLiteralsAndComments(trimmed).trim().toLowerCase();
  const explained = /^explain(?:\s+query\s+plan)?\s+(select|with)(?![a-z0-9_])/.exec(normalized);
  if (explained) {
    return explained[1] === "select" || !isStorageSqlWrite(
      trimmed.replace(/^\s*explain(?:\s+query\s+plan)?\s+/i, "")
    );
  }
  if (/^with[^a-z0-9_]/.test(normalized)) return !isStorageSqlWrite(trimmed);
  return readOnlyStorageSqlPrefixes.some((prefix) => prefix.test(normalized));
}

// src/mock/mock-storage.ts
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DatabaseSync
} from "node:sqlite";

// ../shared/src/storage-sql-read-policy.ts
var storageSqlRowsReadWarnAt = 1e6;
var storageSqlRowsReadCeiling = 1e9;
function storageSqlReadDisposition(input) {
  if (input.rowsRead > storageSqlRowsReadCeiling) {
    return input.writeFinished ? "warn" : "stop";
  }
  if (input.rowsRead >= storageSqlRowsReadWarnAt) return "warn";
  return "allow";
}
function storageSqlReadCeilingMessage(rowsRead) {
  return `storage.sql read stopped after examining ${rowsRead} rows, above the ${storageSqlRowsReadCeiling}-row ceiling. Narrow the query with LIMIT or WHERE. Rows already examined count toward the monthly Rows read include, and usage past the include is billed from credits.`;
}
function storageSqlReadWarningMessage(input) {
  if (input.writeFinished && input.rowsRead > storageSqlRowsReadCeiling) {
    return `This statement examined ${input.rowsRead} rows, above the ${storageSqlRowsReadCeiling}-row read ceiling. The write finished so it would not stop halfway, and those rows still count toward the monthly Rows read include. Narrow later statements with LIMIT or WHERE.`;
  }
  return `This read examined ${input.rowsRead} rows and was allowed. Those rows count toward the monthly Rows read include, and usage past the include is billed from credits. Narrow it with LIMIT or WHERE. One read stops after ${storageSqlRowsReadCeiling} rows.`;
}
function warningFor(input) {
  switch (input.disposition) {
    case "allow":
    case "stop":
      return null;
    case "warn":
      return storageSqlReadWarningMessage({
        rowsRead: input.rowsRead,
        writeFinished: input.writeFinished
      });
    default: {
      const exhaustive = input.disposition;
      throw new Error(
        `Unknown storage sql read disposition: ${String(exhaustive)}`
      );
    }
  }
}
function collectStorageSqlCursor(cursor, options) {
  const rows = [];
  let truncated = false;
  let readCeilingExceeded = false;
  for (const row of cursor) {
    if (!options.writeFinished && cursor.rowsRead > storageSqlRowsReadCeiling) {
      readCeilingExceeded = true;
      break;
    }
    if (rows.length >= options.maxRows) {
      truncated = true;
      if (!options.drainOverflow) break;
      continue;
    }
    options.onResultRow?.(row, cursor.rowsRead);
    rows.push(row);
  }
  if (!options.writeFinished && cursor.rowsRead > storageSqlRowsReadCeiling) {
    readCeilingExceeded = true;
  }
  const writeFinished = options.writeFinished;
  const disposition = storageSqlReadDisposition({
    rowsRead: cursor.rowsRead,
    writeFinished
  });
  return {
    columns: [...cursor.columnNames],
    rows,
    rowCount: rows.length,
    rowsRead: cursor.rowsRead,
    rowsWritten: cursor.rowsWritten,
    truncated,
    warning: warningFor({
      rowsRead: cursor.rowsRead,
      writeFinished,
      disposition
    }),
    readCeilingExceeded
  };
}
function settleStorageSqlRead(collection) {
  if (collection.readCeilingExceeded) {
    return {
      outcome: "error",
      error: new Error(storageSqlReadCeilingMessage(collection.rowsRead))
    };
  }
  return {
    outcome: "success",
    result: {
      columns: collection.columns,
      rows: collection.rows,
      rowCount: collection.rowCount,
      rowsRead: collection.rowsRead,
      rowsWritten: collection.rowsWritten,
      truncated: collection.truncated,
      warning: collection.warning
    }
  };
}

// ../shared/src/storage-sql-batch.ts
var maxStorageSqlBatchStatements = 50;
var maxStorageSqlBoundParameters = 100;
var maxStorageSqlBatchResultBytes = 1024 * 1024;
function storageSqlBatchStatementMessage(index, message) {
  return `packageStorage().sqlBatch statement index ${index}: ${message}`;
}
var StorageSqlBatchStatementError = class extends Error {
  constructor(index, cause) {
    super(
      storageSqlBatchStatementMessage(
        index,
        cause instanceof Error ? cause.message : String(cause)
      ),
      { cause }
    );
  }
};
function storageSqlBatchQueryIssue(query) {
  if (typeof query !== "string" || !query.trim() || hasMultipleSqlStatements(query)) {
    return "Expected a single non-empty SQL statement.";
  }
  const unquoted = maskSqlLiteralsAndComments(query).trim();
  if (/^(?:begin|commit|end|rollback|savepoint|release|attach|detach)\b/i.test(
    unquoted
  ) || /^pragma\b/i.test(unquoted) && !isReadOnlyStorageSqlQuery(query)) {
    return "Transaction control and non-transactional database commands are not allowed.";
  }
  return null;
}
function normalizeStorageSqlBatch(statements, queryIssues) {
  if (!Array.isArray(statements) || statements.length === 0) {
    throw new Error(
      "packageStorage().sqlBatch requires a non-empty array of statements."
    );
  }
  if (statements.length > maxStorageSqlBatchStatements) {
    throw new Error(
      `packageStorage().sqlBatch allows at most ${maxStorageSqlBatchStatements} statements.`
    );
  }
  return Array.from(statements, (entry, index) => {
    try {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("Expected a statement object.");
      }
      const { query, params } = entry;
      const issue = queryIssues?.[index] === void 0 ? storageSqlBatchQueryIssue(query) : queryIssues[index];
      if (issue || typeof query !== "string")
        throw new Error(issue ?? "Expected a single non-empty SQL statement.");
      if (params !== void 0 && !Array.isArray(params)) {
        throw new Error("Expected params to be an array.");
      }
      if (params && params.length > maxStorageSqlBoundParameters) {
        throw new Error(
          `Expected at most ${maxStorageSqlBoundParameters} bound parameters.`
        );
      }
      return { query: query.trim(), params: normalizeSqlParams(params) };
    } catch (error) {
      throw new StorageSqlBatchStatementError(index, error);
    }
  });
}
function runStorageSqlBatchStatements(statements, execute, onRead, onStatementSettled) {
  const encoder = new TextEncoder();
  let responseBytes = 2;
  const checkResultBytes = (added) => {
    responseBytes += added;
    if (responseBytes > maxStorageSqlBatchResultBytes) {
      throw new Error(
        `Batch results exceed ${maxStorageSqlBatchResultBytes} bytes.`
      );
    }
  };
  return statements.map((statement, index) => {
    let result;
    try {
      let rowCount = 0;
      const collection = execute(statement, (row, rowsRead) => {
        try {
          let binaryBytes = 0;
          const json = JSON.stringify(row, (_key, value) => {
            if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
              binaryBytes += value.byteLength;
              return null;
            }
            return value;
          });
          checkResultBytes(
            (rowCount++ === 0 ? 0 : 1) + encoder.encode(json).length + binaryBytes
          );
        } catch (error) {
          onRead?.(rowsRead);
          throw error;
        }
      });
      onRead?.(collection.rowsRead);
      const settled = settleStorageSqlRead(collection);
      if (settled.outcome === "error") throw settled.error;
      checkResultBytes(
        (index === 0 ? 0 : 1) + encoder.encode(JSON.stringify({ ...settled.result, rows: [] })).length
      );
      result = settled.result;
    } catch (error) {
      throw new StorageSqlBatchStatementError(index, error);
    }
    onStatementSettled?.(statement, index);
    return result;
  });
}

// src/mock/mock-storage.ts
var mockStateFile = "state.json";
var localExecuteGuideDescription = "Prefer @kodycodes/cli execute when Node \u226522.19.";
function mockSessionRoot(sessionId, env = process.env) {
  return join(userCacheDir(env), "mock-sessions", sessionId);
}
function defaultMockSessionId(env = process.env) {
  return env.KODY_MOCK_SESSION_ID?.trim() || "default";
}
async function loadMockSession(input) {
  const env = input.env ?? process.env;
  const sessionId = input.sessionId ?? defaultMockSessionId(env);
  const root = mockSessionRoot(sessionId, env);
  await mkdir(root, { recursive: true });
  const existing = await readMockStateFile(join(root, mockStateFile), sessionId);
  if (existing) return existing;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const fresh = {
    version: 1,
    sessionId,
    createdAt: now,
    updatedAt: now,
    packageStorage: {},
    credentials: {
      MOCK_SECRET: {
        id: "cred_mock_secret",
        name: "MOCK_SECRET",
        kind: "secret",
        hosts: ["example.com"],
        scope: "personal",
        mockValue: "mock-secret-value"
      }
    },
    searchCatalog: [
      {
        type: "guide",
        id: "local_execute",
        title: "Local CLI execute",
        description: localExecuteGuideDescription
      },
      {
        type: "capability",
        id: "metaGetCurrentUser",
        title: "metaGetCurrentUser",
        description: "Return the current authenticated user and org binding."
      },
      {
        type: "guide",
        id: "package_apps",
        title: "Package apps",
        description: "Hosted Worker apps on *.kody.run; use kody dev for local."
      }
    ]
  };
  await persistMockSession(fresh, env);
  return fresh;
}
async function persistMockSession(state, env = process.env) {
  state.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const root = mockSessionRoot(state.sessionId, env);
  await mkdir(root, { recursive: true });
  const path = join(root, mockStateFile);
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}
`);
  await retryWhileFileBusy(() => rename(temp, path));
}
var fileBusyCodes = /* @__PURE__ */ new Set(["EPERM", "EACCES", "EBUSY"]);
function isFileBusyError(error) {
  return fileBusyCodes.has(error?.code ?? "");
}
async function retryWhileFileBusy(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!isFileBusyError(error) || attempt >= 20) throw error;
      await sleep(10 * attempt);
    }
  }
}
var MockStoreFileError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "MockStoreFileError";
  }
};
async function readMockStateFile(path, sessionId) {
  for (let attempt = 0; ; attempt++) {
    let text;
    try {
      text = await retryWhileFileBusy(() => readFile(path, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    let raw;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      if (attempt === 0) {
        await sleep(50);
        continue;
      }
      throw new MockStoreFileError(
        `The mock store ${path} is not valid JSON (${error.message}), so Kody will not read or overwrite it. Fix the JSON, or delete the file (or pass --reset-storage) to start with empty mock storage.`
      );
    }
    if (raw?.version !== 1 || raw.sessionId !== sessionId) {
      throw new MockStoreFileError(
        `The mock store ${path} is not a version 1 store for mock session "${sessionId}", so Kody will not read or overwrite it. Restore its "version": 1 and "sessionId": "${sessionId}", or delete the file (or pass --reset-storage) to start with empty mock storage.`
      );
    }
    if (Array.isArray(raw.searchCatalog)) {
      for (const entry of raw.searchCatalog) {
        if (entry.type === "guide" && entry.id === "local_execute" && entry.description === "Prefer @kodycodes/cli execute --local when Node \u226522.") {
          entry.description = localExecuteGuideDescription;
        }
      }
    }
    return normalizeMockSessionCredentials(raw);
  }
}
var mockStoreLockWaitMs = 15e3;
var mockStoreStaleLockMs = 3e4;
var inProcessMockStoreLocks = /* @__PURE__ */ new Map();
async function withInProcessMockStoreLock(lockPath, fn) {
  const previous = inProcessMockStoreLocks.get(lockPath) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  inProcessMockStoreLocks.set(lockPath, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (inProcessMockStoreLocks.get(lockPath) === tail) {
      inProcessMockStoreLocks.delete(lockPath);
    }
  }
}
async function withMockStoreLock(path, fn) {
  const lockPath = `${path}.lock`;
  return await withInProcessMockStoreLock(lockPath, async () => {
    const deadline = Date.now() + mockStoreLockWaitMs;
    for (; ; ) {
      try {
        await (await open(lockPath, "wx")).close();
        break;
      } catch (error) {
        const code = error.code;
        if (code !== "EEXIST" && !isFileBusyError(error)) throw error;
        const heldMs = await stat(lockPath).then(
          (info) => Date.now() - info.mtimeMs,
          () => 0
        );
        if (heldMs > mockStoreStaleLockMs) {
          await retryWhileFileBusy(() => rm(lockPath, { force: true }));
          continue;
        }
        if (Date.now() > deadline) {
          throw new MockStoreFileError(
            `Another kody process has held the mock store lock ${lockPath} for over ${mockStoreLockWaitMs / 1e3}s. If no other kody command is running, delete that file and retry.`
          );
        }
        await sleep(10);
      }
    }
    try {
      return await fn();
    } finally {
      await retryWhileFileBusy(() => rm(lockPath, { force: true }));
    }
  });
}
async function readMockSession(input) {
  const env = input.env ?? process.env;
  const path = join(mockSessionRoot(input.sessionId, env), mockStateFile);
  return await readMockStateFile(path, input.sessionId) ?? await loadMockSession({ sessionId: input.sessionId, env });
}
async function mutateMockSession(input, change) {
  const env = input.env ?? process.env;
  const root = mockSessionRoot(input.sessionId, env);
  await mkdir(root, { recursive: true });
  const path = join(root, mockStateFile);
  return await withMockStoreLock(path, async () => {
    const state = await readMockSession({ sessionId: input.sessionId, env });
    const result = change(state);
    await persistMockSession(state, env);
    return result;
  });
}
function normalizeMockSessionCredentials(state) {
  const credentials = {};
  for (const [key, cred] of Object.entries(state.credentials ?? {})) {
    credentials[key] = {
      ...cred,
      hosts: Array.isArray(cred.hosts) && cred.hosts.length > 0 ? cred.hosts : ["example.com"],
      scope: cred.scope === "org" ? "org" : "personal"
    };
  }
  if (!credentials.MOCK_SECRET) {
    credentials.MOCK_SECRET = {
      id: "cred_mock_secret",
      name: "MOCK_SECRET",
      kind: "secret",
      hosts: ["example.com"],
      scope: "personal",
      mockValue: "mock-secret-value"
    };
  }
  state.credentials = credentials;
  return state;
}
function packageStorageGet(state, packageId, key) {
  return state.packageStorage[packageId]?.rows[key];
}
function packageStorageSet(state, packageId, key, value) {
  const bucket = state.packageStorage[packageId] ??= { rows: {} };
  bucket.rows[key] = value;
}
function packageStorageDelete(state, packageId, key) {
  const bucket = state.packageStorage[packageId];
  if (!bucket || !(key in bucket.rows)) return false;
  delete bucket.rows[key];
  return true;
}
function packageStorageList(state, packageId) {
  const rows = state.packageStorage[packageId]?.rows ?? {};
  return Object.entries(rows).map(([key, value]) => ({ key, value }));
}
var openSqlDbs = /* @__PURE__ */ new Map();
function packageSqlDbPath(state, packageId, env = process.env) {
  const safe = packageId.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const dir = join(mockSessionRoot(state.sessionId, env), "sqlite");
  mkdirSync(dir, { recursive: true });
  return join(dir, `${safe || "package"}.sqlite`);
}
function openPackageSqlDb(state, packageId, env = process.env) {
  const path = packageSqlDbPath(state, packageId, env);
  const cacheKey = `${state.sessionId}:${path}`;
  const existing = openSqlDbs.get(cacheKey);
  if (existing) return existing;
  const db = new DatabaseSync(path);
  openSqlDbs.set(cacheKey, db);
  return db;
}
function closePackageSqlDbsForSession(sessionId) {
  for (const [key, db] of openSqlDbs) {
    if (!key.startsWith(`${sessionId}:`)) continue;
    try {
      db.close();
    } catch {
    }
    openSqlDbs.delete(key);
  }
}
function packageStorageSql(state, packageId, query, bindings = [], env = process.env) {
  const db = openPackageSqlDb(state, packageId, env);
  const settled = settleStorageSqlRead(
    collectMockStorageSql(db, query, bindings)
  );
  if (settled.outcome === "error") throw settled.error;
  return settled.result;
}
function packageStorageSqlBatch(state, packageId, input, env = process.env) {
  const statements = normalizeStorageSqlBatch(input);
  const db = openPackageSqlDb(state, packageId, env);
  db.exec("BEGIN");
  try {
    const results = runStorageSqlBatchStatements(
      statements,
      ({ query, params }, onResultRow) => collectMockStorageSql(db, query, params, onResultRow)
    );
    db.exec("COMMIT");
    return results;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch (rollbackError) {
      if (!(rollbackError instanceof Error) || !rollbackError.message.includes("no transaction is active")) {
        throw new StorageSqlBatchStatementError(
          statements.length - 1,
          rollbackError
        );
      }
    }
    throw error instanceof StorageSqlBatchStatementError ? error : new StorageSqlBatchStatementError(statements.length - 1, error);
  }
}
function collectMockStorageSql(db, query, bindings, onResultRow) {
  const params = normalizeSqlParams(bindings);
  if (params.length > maxStorageSqlBoundParameters) {
    throw new Error(
      `too many SQL variables: packageStorage().sql allows at most ${maxStorageSqlBoundParameters} bound parameters per statement (got ${params.length}). Split the batch.`
    );
  }
  let remaining = query;
  for (; ; ) {
    const stmt = prepareMockSqlStatement(db, remaining);
    const tail = remaining.slice(stmt.sourceSQL.length);
    const slots = sqlParameterSlots(stmt.sourceSQL);
    if (tail.trim()) {
      if (slots.length > 0) {
        throw new Error(
          "When executing multiple SQL statements in a single call, only the last statement can have parameters."
        );
      }
      drainMockSqlStatement(stmt);
      remaining = tail;
      continue;
    }
    if (slots.length !== params.length) {
      throw new Error("Wrong number of parameter bindings for SQL query.");
    }
    return collectStorageSqlCursor(
      mockSqlCursor(db, stmt, bindMockSqlParams(slots, params)),
      {
        drainOverflow: isStorageSqlReturningMutation(stmt.sourceSQL),
        writeFinished: isStorageSqlWrite(stmt.sourceSQL),
        maxRows: maxStorageSqlQueryRows,
        onResultRow
      }
    );
  }
}
function prepareMockSqlStatement(db, sql) {
  try {
    const stmt = db.prepare(sql);
    stmt.setAllowBareNamedParameters(false);
    return stmt;
  } catch (error) {
    if (error instanceof Error && error.message.includes("contains no statements")) {
      throw new Error("SQL code did not contain a statement.");
    }
    throw error;
  }
}
function drainMockSqlStatement(stmt) {
  for (const _row of runMockSqlStatement(stmt, [])) {
  }
}
function sqlParameterSlots(sql) {
  const slots = /* @__PURE__ */ new Map();
  const named = /* @__PURE__ */ new Map();
  let maxIndex = 0;
  for (const token of sqlBindParameterTokens(sql)) {
    const numbered = /^\?(\d*)$/.exec(token)?.[1];
    if (numbered === void 0) {
      if (named.has(token)) continue;
      maxIndex += 1;
      named.set(token, maxIndex);
      slots.set(maxIndex, { index: maxIndex, name: token });
      continue;
    }
    const index = numbered ? Number(numbered) : maxIndex + 1;
    maxIndex = Math.max(maxIndex, index);
    if (!slots.has(index)) slots.set(index, { index, name: null });
  }
  return Array.from({ length: maxIndex }, (_, offset) => {
    const index = offset + 1;
    return slots.get(index) ?? { index, name: null };
  });
}
function bindMockSqlParams(slots, params) {
  if (!slots.some((slot) => slot.name !== null)) return [void 0, params];
  const named = {};
  const positional = [];
  for (const slot of slots) {
    const value = params[slot.index - 1] ?? null;
    if (slot.name === null) positional.push(value);
    else named[slot.name] = value;
  }
  return [named, positional];
}
function mockSqlCursor(db, stmt, [named, positional]) {
  const changesBefore = totalSqlChanges(db);
  const args = named ? [named, ...positional] : positional;
  const rows = runMockSqlStatement(stmt, args);
  let firstRow = null;
  let rowsReturned = 0;
  let rowsWritten = null;
  return {
    get columnNames() {
      return sqlColumnNames(stmt, firstRow);
    },
    get rowsRead() {
      return Math.max(rowsReturned, fullScanRows(stmt));
    },
    get rowsWritten() {
      return rowsWritten ?? totalSqlChanges(db) - changesBefore;
    },
    *[Symbol.iterator]() {
      try {
        for (const raw of rows) {
          const row = plainSqlRow(raw);
          firstRow ??= row;
          rowsReturned += 1;
          yield row;
        }
      } finally {
        rowsWritten = totalSqlChanges(db) - changesBefore;
      }
    }
  };
}
function runMockSqlStatement(stmt, args) {
  const api = stmt;
  return typeof api.iterate === "function" ? api.iterate.apply(stmt, args) : api.all.apply(stmt, args);
}
function sqlColumnNames(stmt, firstRow) {
  const api = stmt;
  if (typeof api.columns === "function") {
    return api.columns.call(stmt).map((column) => column.name);
  }
  return firstRow ? Object.keys(firstRow) : [];
}
function totalSqlChanges(db) {
  const row = db.prepare("select total_changes() as c").get();
  return Number(row?.c ?? 0);
}
function fullScanRows(stmt) {
  const api = stmt;
  if (typeof api.stat !== "function") return 0;
  const steps = Number(api.stat.call(stmt, "fullscanStep"));
  return steps > 0 ? steps + 1 : 0;
}
function plainSqlRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = value;
  }
  return out;
}

// src/mock/reset-mock-storage.ts
import { mkdir as mkdir2, readdir, readFile as readFile2, rm as rm2, writeFile as writeFile2 } from "node:fs/promises";
import { join as join2 } from "node:path";
async function resetMockStorage(input) {
  const env = input.env ?? process.env;
  const packageRoot = await loadPackageManifest(input.cwd).then(
    (manifest) => manifest.root,
    () => null
  );
  let stateDir = null;
  if (packageRoot) {
    const { localKodyStateDir } = await import("./local-kody-J64PMWHA.js");
    stateDir = localKodyStateDir(packageRoot, env);
    await claimDevState({ packageRoot, stateDir, env });
  }
  closePackageSqlDbsForSession(input.sessionId);
  const sessionRoot = mockSessionRoot(input.sessionId, env);
  await rm2(sessionRoot, { recursive: true, force: true, maxRetries: 5 });
  if (stateDir) {
    for (const entry of await readdir(stateDir)) {
      if (entry === pidFileName) continue;
      await rm2(join2(stateDir, entry), {
        recursive: true,
        force: true,
        maxRetries: 5
      });
    }
    await rm2(stateDir, { recursive: true, force: true, maxRetries: 5 });
  }
  input.onStatus?.(
    stateDir ? `Reset mock storage: deleted the mock session store (${sessionRoot}) and this package's local Kody state (${stateDir}), including package storage.` : `Reset mock storage: deleted the mock session store (${sessionRoot}).`
  );
}
var pidFileName = "runtime.pid";
async function claimDevState(input) {
  const running = await findRunningDevServer({
    root: input.packageRoot,
    target: "mock",
    cacheDir: userCacheDir(input.env)
  });
  if (running) throw devStateInUse(input.stateDir, running.registration.pid);
  await mkdir2(input.stateDir, { recursive: true });
  const file = join2(input.stateDir, pidFileName);
  for (let attempt = 0; ; attempt++) {
    try {
      await writeFile2(file, String(process.pid), { flag: "wx" });
      return;
    } catch (error) {
      if (error.code !== "EEXIST" || attempt > 0)
        throw error;
    }
    const owner = Number.parseInt(
      await readFile2(file, "utf8").catch(() => ""),
      10
    );
    if (owner > 0 && isProcessAlive(owner))
      throw devStateInUse(input.stateDir, owner);
    await rm2(file, { force: true });
  }
}
function devStateInUse(stateDir, owner) {
  return new StructuredCliError({
    code: "dev_state_in_use",
    message: `--reset-storage cannot delete this package's local Kody state while process ${owner} is using it: ${stateDir}`,
    fix: `Stop that process (kody dev or a one-shot execute, pid ${owner}), then run the command again with --reset-storage.`,
    target: "mock"
  });
}

export {
  isReadOnlyStorageSqlQuery,
  defaultMockSessionId,
  loadMockSession,
  MockStoreFileError,
  readMockSession,
  mutateMockSession,
  packageStorageGet,
  packageStorageSet,
  packageStorageDelete,
  packageStorageList,
  closePackageSqlDbsForSession,
  packageStorageSql,
  packageStorageSqlBatch,
  resetMockStorage
};
