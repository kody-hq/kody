import { utcMonthKey } from "@kody-internal/shared/date-keys.ts";
import {
  creditDebitCostMicroUsd,
  type CreditDebitMeter,
} from "#universal/credits.ts";
import { PromiseLruCache } from "#worker/package-registry/published-package-cache.ts";

export type PackageAppSpendResult = {
  month: string;
  creditsMicroUsd: number;
  days: Array<{
    day: string;
    creditsMicroUsd: number;
    meters: Array<{
      meter: CreditDebitMeter;
      units: number;
      creditsMicroUsd: number;
    }>;
  }>;
};

/**
 * Reuse the monthly rollup result for 60s in an isolate. This is separate
 * from the hourly attribution refresh.
 */
const packageAppSpendCacheTtlMs = 60_000;

const packageAppSpendCache = new PromiseLruCache<PackageAppSpendResult>({
  ttlMs: packageAppSpendCacheTtlMs,
  limit: 500,
});

export function clearPackageAppSpendCache() {
  packageAppSpendCache.clear();
}

export async function loadPackageAppSpendCached(input: {
  db: D1Database;
  orgId: string;
  packageId: string;
  now?: Date;
}): Promise<PackageAppSpendResult> {
  const now = input.now ?? new Date();
  const month = utcMonthKey(now);
  const cacheKey = JSON.stringify([input.orgId, input.packageId, month]);
  return await packageAppSpendCache.getOrCreate({
    cacheKey,
    create: () => {
      const readDb: Pick<D1Database, "prepare"> =
        typeof input.db.withSession === "function"
          ? input.db.withSession("first-unconstrained")
          : input.db;
      return packageAppSpendGet({
        db: readDb,
        orgId: input.orgId,
        packageId: input.packageId,
        now,
      });
    },
  });
}

export async function packageAppSpendGet(input: {
  db: Pick<D1Database, "prepare">;
  orgId: string;
  packageId: string;
  now?: Date;
}): Promise<PackageAppSpendResult> {
  const now = input.now ?? new Date();
  const month = utcMonthKey(now);
  const nextMonth = utcMonthKey(
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  );
  const result = await input.db
    .prepare(
      `SELECT day, meter, units
			 FROM usage_attribution_daily
			 WHERE user_id = ? AND package_id = ?
				AND day >= ? AND day < ?
				AND meter IN (?, ?)
			 ORDER BY day, meter`,
    )
    .bind(
      input.orgId,
      input.packageId,
      `${month}-01`,
      `${nextMonth}-01`,
      "unique_worker_days",
      "durable_object_rows_read",
    )
    .all<{ day: string; meter: string; units: number }>();
  const byDay = new Map<
    string,
    {
      creditsMicroUsd: number;
      meters: Array<{
        meter: CreditDebitMeter;
        units: number;
        creditsMicroUsd: number;
      }>;
    }
  >();
  for (const row of result.results ?? []) {
    if (
      row.meter !== "unique_worker_days" &&
      row.meter !== "durable_object_rows_read"
    ) {
      continue;
    }
    const meter = row.meter as CreditDebitMeter;
    const units = Number(row.units) || 0;
    const creditsMicroUsd = creditDebitCostMicroUsd(meter, units);
    const day = byDay.get(row.day) ?? { creditsMicroUsd: 0, meters: [] };
    day.creditsMicroUsd += creditsMicroUsd;
    day.meters.push({ meter, units, creditsMicroUsd });
    byDay.set(row.day, day);
  }
  const days = [...byDay.entries()].map(([day, value]) => ({
    day,
    ...value,
  }));
  return {
    month,
    creditsMicroUsd: days.reduce(
      (total, day) => total + day.creditsMicroUsd,
      0,
    ),
    days,
  };
}
