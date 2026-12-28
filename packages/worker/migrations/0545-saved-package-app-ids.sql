-- Multiple apps per package: the named apps a package serves, as a JSON
-- array, so app lists can show each app without loading the manifest.
-- NULL means only the `default` app, which is what every existing row means.
ALTER TABLE saved_packages ADD COLUMN app_ids_json TEXT;
