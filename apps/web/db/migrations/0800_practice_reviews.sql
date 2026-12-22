-- Slice L1: the review ledger of spaced practice (ADR 0003,
-- docs/practice/PLAN.md 4.4; server/pg/practice-reviews.ts). One row for
-- each ledger event, in append order by `seq`. `json` is the whole event as
-- written (type json keeps the text exactly, as in 0400_graph.sql);
-- `type` and `lesson_chat_id` repeat two of its fields for queries.
--
-- lesson_chat_id has no foreign key to chats on purpose: the ledger keeps
-- the events of a deleted lesson (PLAN.md 6). The rows of a deleted user go
-- with the user (ON DELETE CASCADE).

CREATE TABLE practice_reviews (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	seq bigserial NOT NULL,
	type text NOT NULL CHECK (type IN ('completed', 'review', 'backfill')),
	lesson_chat_id text,
	json json NOT NULL,
	PRIMARY KEY (user_id, seq),
	CHECK ((type = 'backfill') = (lesson_chat_id IS NULL))
);
CREATE INDEX practice_reviews_user_lesson ON practice_reviews (user_id, lesson_chat_id);

ALTER TABLE practice_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY practice_reviews_own_rows ON practice_reviews
	USING (user_id = current_setting('app.user_id', true));
