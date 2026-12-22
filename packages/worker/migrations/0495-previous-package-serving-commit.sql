ALTER TABLE entity_sources ADD COLUMN previous_serving_commit TEXT;

CREATE TRIGGER record_previous_package_serving_commit
AFTER UPDATE OF serving_commit, user_id, entity_id, repo_id ON entity_sources
WHEN NEW.entity_kind = 'package' AND (
	NEW.serving_commit IS NOT OLD.serving_commit OR NEW.user_id != OLD.user_id
	OR NEW.entity_id != OLD.entity_id OR NEW.repo_id != OLD.repo_id
)
BEGIN
	UPDATE entity_sources
	SET previous_serving_commit = CASE
		WHEN NEW.user_id = OLD.user_id AND NEW.entity_id = OLD.entity_id
			AND NEW.repo_id = OLD.repo_id AND NEW.serving_commit IS NOT NULL
			THEN OLD.serving_commit
		ELSE NULL
	END
	WHERE id = NEW.id;
END;
