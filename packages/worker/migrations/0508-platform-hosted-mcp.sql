-- Keep the ten existing choices. Changes to the catalog never modify a
-- workspace's saved server or authorize a connection.
CREATE TABLE platform_hosted_mcp (
	name TEXT NOT NULL PRIMARY KEY,
	label TEXT NOT NULL COLLATE NOCASE UNIQUE,
	url TEXT NOT NULL UNIQUE,
	description TEXT NOT NULL,
	visibility TEXT NOT NULL DEFAULT 'draft' CHECK (visibility IN ('draft', 'published')),
	revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
);

INSERT INTO platform_hosted_mcp (name, label, url, description, visibility) VALUES
	('atlassian', 'Jira and Confluence', 'https://mcp.atlassian.com/v2/mcp', 'Choose the site and select just the Read tools you need.', 'published'),
	('clickup', 'ClickUp', 'https://mcp.clickup.com/mcp', 'Choose a workspace. These tools can change tasks and other workspace data.', 'published'),
	('datadog', 'Datadog US1', 'https://mcp.datadoghq.com/v1/mcp', 'For US1 only. Choose Limited access for lookups and check for zero writes.', 'published'),
	('digitalocean', 'DigitalOcean', 'https://mcp.digitalocean.com/mcp', 'Select Custom permissions and app:read to list apps. Full access can incur charges.', 'published'),
	('miro', 'Miro', 'https://mcp.miro.com/', 'Check the team. Access includes reading your profile and editing boards.', 'published'),
	('mondaycom', 'monday.com', 'https://mcp.monday.com/mcp', 'These tools inherit your access, including changes to boards and documents.', 'published'),
	('rescuetime', 'RescueTime', 'https://www.rescuetime.com/mcp', 'Check access to activity details and team reports. Some tools can start and stop timers.', 'published'),
	('tally', 'Tally', 'https://api.tally.so/mcp', 'Tally may flag Kody as unverified. Access includes reading responses, publishing forms and deleting data.', 'published'),
	('trello', 'Trello', 'https://mcp.trello.com/v1', 'For board lookups, keep Read on and turn off Write.', 'published'),
	('wix', 'Wix', 'https://mcp.wix.com/mcp', 'Wix may flag Kody as unverified. Even a lookup asks to edit and publish sites.', 'published');
