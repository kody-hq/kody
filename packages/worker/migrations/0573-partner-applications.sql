CREATE TABLE partner_applications (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  applicant_type TEXT NOT NULL CHECK (applicant_type IN ('Individual', 'Small team', 'Agency')),
  company TEXT NOT NULL,
  note TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  approved_at TEXT NOT NULL
);
