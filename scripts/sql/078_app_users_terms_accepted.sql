-- Moment a person accepted the terms of use and the privacy policy
-- while creating their own account. Existing rows stay NULL.
-- Accounts a teacher creates for a student also stay NULL.
-- Repeat ADD is skipped (errno 1060). Before production — back up the database.

ALTER TABLE app_users
  ADD COLUMN terms_accepted_at TIMESTAMP NULL DEFAULT NULL;
