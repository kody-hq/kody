-- Requires: the Worker from #5689 is live in production, so nothing reads or
-- writes the Owner's runs-as pick (ADR 0104). Every app acts as its publisher.

ALTER TABLE package_app_authority DROP COLUMN runs_as_person_id;
