import { isDuplicateColumnError } from '#worker/soft-delete/test-schema.ts'
/**
 * Workers-unit D1 does not apply migrations. Ensure the internet-visible
 * column exists on hand-rolled saved_packages schemas.
 */
export async function ensureSavedPackageInternetVisibleColumn(db: D1Database) {
	try {
		await db
			.prepare(
				`ALTER TABLE saved_packages ADD COLUMN is_internet_visible INTEGER NOT NULL DEFAULT 0`,
			)
			.run()
	} catch (error) {
		// Column already present on CREATE TABLE or a prior ensure call.
		if (!isDuplicateColumnError(error)) throw error
	}
}

export async function ensureSavedPackageOwnerSettingColumns(db: D1Database) {
	try {
		await db
			.prepare(
				`ALTER TABLE saved_packages ADD COLUMN codemods_opted_out_at TEXT`,
			)
			.run()
	} catch (error) {
		if (!isDuplicateColumnError(error)) throw error
	}
	try {
		await db
			.prepare(
				`ALTER TABLE saved_packages ADD COLUMN redirect_page_to_app INTEGER NOT NULL DEFAULT 0`,
			)
			.run()
	} catch (error) {
		if (!isDuplicateColumnError(error)) throw error
	}
}
