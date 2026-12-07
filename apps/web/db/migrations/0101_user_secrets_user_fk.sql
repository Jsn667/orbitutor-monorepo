-- WS1: user_deks and user_secrets (0100) reference Better Auth's "user"
-- (0010), so deleting a user deletes their keys. Numbered after 0100
-- because the tables must exist first.

ALTER TABLE user_deks
	ADD CONSTRAINT user_deks_user_id_fkey FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE;

ALTER TABLE user_secrets
	ADD CONSTRAINT user_secrets_user_id_fkey FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE;
