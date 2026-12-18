-- Store an optional declarative auth-failure detection rule on OAuth apps
-- (both user-owned and platform-owned) so runtime authenticated fetch stays
-- vendor-agnostic (ADR 0054). Backfill the Slack preset onto existing apps
-- that the previous Slack heuristic matched, without overwriting any explicit
-- rule.
ALTER TABLE user_oauth_apps ADD COLUMN auth_failure_detection_json TEXT;
ALTER TABLE platform_oauth_apps ADD COLUMN auth_failure_detection_json TEXT;

UPDATE user_oauth_apps
SET auth_failure_detection_json = '{"json":{"equals":{"ok":false},"field":"error","values":["invalid_auth","not_authed","token_expired","token_revoked"]},"htmlResponseHosts":["files.slack.com"]}'
WHERE deleted_at IS NULL
	AND auth_failure_detection_json IS NULL
	AND (
		(
			api_base_url IS NOT NULL
			AND (
				lower(trim(api_base_url)) LIKE 'https://%'
				OR lower(trim(api_base_url)) LIKE 'http://%'
			)
			AND (
				SELECT
					host = 'slack.com'
					OR host LIKE '%.slack.com'
				FROM (
					SELECT
						CASE
							WHEN instr(h, ':') > 0 THEN substr(h, 1, instr(h, ':') - 1)
							ELSE h
						END AS host
					FROM (
						SELECT
							CASE
								WHEN instr(r, '/') > 0 THEN substr(r, 1, instr(r, '/') - 1)
								ELSE r
							END AS h
						FROM (
							SELECT
								replace(
									replace(
										substr(
											lower(trim(user_oauth_apps.api_base_url)),
											instr(lower(trim(user_oauth_apps.api_base_url)), '://') + 3
										),
										'?',
										'/'
									),
									'#',
									'/'
								) AS r
						)
					)
				)
			)
		)
		OR EXISTS (
			SELECT 1
			FROM user_integrations i
			WHERE COALESCE(i.app_owner_id, i.user_id) = user_oauth_apps.user_id
				AND i.app_slug = user_oauth_apps.slug
				AND i.deleted_at IS NULL
				AND (
					lower(i.name) LIKE 'slack%'
					OR (
						json_valid(i.required_hosts_json)
						AND EXISTS (
							SELECT 1
							FROM json_each(i.required_hosts_json)
							WHERE json_each.type = 'text'
								AND (
									lower(trim(json_each.value)) = 'slack.com'
									OR lower(trim(json_each.value)) LIKE '%.slack.com'
								)
						)
					)
				)
		)
	);

UPDATE platform_oauth_apps
SET auth_failure_detection_json = '{"json":{"equals":{"ok":false},"field":"error","values":["invalid_auth","not_authed","token_expired","token_revoked"]},"htmlResponseHosts":["files.slack.com"]}'
WHERE auth_failure_detection_json IS NULL
	AND (
		(
			api_base_url IS NOT NULL
			AND (
				lower(trim(api_base_url)) LIKE 'https://%'
				OR lower(trim(api_base_url)) LIKE 'http://%'
			)
			AND (
				SELECT
					host = 'slack.com'
					OR host LIKE '%.slack.com'
				FROM (
					SELECT
						CASE
							WHEN instr(h, ':') > 0 THEN substr(h, 1, instr(h, ':') - 1)
							ELSE h
						END AS host
					FROM (
						SELECT
							CASE
								WHEN instr(r, '/') > 0 THEN substr(r, 1, instr(r, '/') - 1)
								ELSE r
							END AS h
						FROM (
							SELECT
								replace(
									replace(
										substr(
											lower(trim(platform_oauth_apps.api_base_url)),
											instr(lower(trim(platform_oauth_apps.api_base_url)), '://') + 3
										),
										'?',
										'/'
									),
									'#',
									'/'
								) AS r
						)
					)
				)
			)
		)
		OR (
			json_valid(required_hosts_json)
			AND EXISTS (
				SELECT 1
				FROM json_each(platform_oauth_apps.required_hosts_json)
				WHERE json_each.type = 'text'
					AND (
						lower(trim(json_each.value)) = 'slack.com'
						OR lower(trim(json_each.value)) LIKE '%.slack.com'
					)
			)
		)
		OR EXISTS (
			SELECT 1
			FROM user_integrations i
			WHERE i.platform_app_slug = platform_oauth_apps.slug
				AND i.deleted_at IS NULL
				AND (
					lower(i.name) LIKE 'slack%'
					OR (
						json_valid(i.required_hosts_json)
						AND EXISTS (
							SELECT 1
							FROM json_each(i.required_hosts_json)
							WHERE json_each.type = 'text'
								AND (
									lower(trim(json_each.value)) = 'slack.com'
									OR lower(trim(json_each.value)) LIKE '%.slack.com'
								)
						)
					)
				)
		)
	);
