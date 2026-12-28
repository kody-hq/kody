-- Multiple apps per package: a custom hostname binds one named app.
-- NULL is the package's primary app, which is what every existing row means.
ALTER TABLE package_app_custom_hostnames ADD COLUMN app_id TEXT;
