-- Telegram quick-join can create a student before they have an email or a
-- password they know. password_unset = 1 blocks password login until they
-- add both in the cabinet. Existing rows stay 0.
-- Magic-login tokens are one-time and separate from email verification,
-- so consuming one does not mark an address verified.
-- Repeat ADD is skipped (errno 1060). MODIFY of the same ENUM is safe.
-- Before production — back up the database.

ALTER TABLE app_users
  ADD COLUMN password_unset TINYINT(1) NOT NULL DEFAULT 0 AFTER password_hash;

ALTER TABLE auth_tokens
  MODIFY COLUMN purpose ENUM('email_verify', 'password_reset', 'magic_login') NOT NULL;
