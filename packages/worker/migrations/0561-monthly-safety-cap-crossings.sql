-- Monthly per-org safety caps: one row the first time an org's month-to-date
-- usage passes 25, 50, 75, or 100 percent of a meter's cap. The unique key
-- keeps each crossing to one row per UTC month; `id` is the read cursor and
-- `acknowledged_at` lets a consumer mark a crossing handled.
CREATE TABLE monthly_safety_cap_crossings (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	org_id TEXT NOT NULL,
	meter TEXT NOT NULL,
	threshold INTEGER NOT NULL CHECK (threshold IN (25, 50, 75, 100)),
	month TEXT NOT NULL,
	usage_value REAL NOT NULL,
	cap_value REAL NOT NULL,
	crossed_at TEXT NOT NULL,
	acknowledged_at TEXT,
	UNIQUE (org_id, meter, threshold, month)
);

CREATE INDEX monthly_safety_cap_crossings_month_idx
	ON monthly_safety_cap_crossings (month, threshold);
