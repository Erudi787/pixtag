-- Reverts 0003_renames.up.sql. Photos keep their current names, but past renames
-- can no longer be undone. Do not run it while a batch is unfinished, meaning a
-- row in rename_batches with a state other than 'done'.
DROP TABLE rename_ops;
DROP TABLE rename_batches;
PRAGMA user_version = 2;
