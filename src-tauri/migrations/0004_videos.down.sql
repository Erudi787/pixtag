-- Reverts 0004_videos.up.sql. Videos leave the library but keep their tags, in
-- case the migration is applied again and their folders are scanned.
UPDATE photos SET missing = 1 WHERE video = 1;
ALTER TABLE photos DROP COLUMN duration_ms;
ALTER TABLE photos DROP COLUMN video;
PRAGMA user_version = 3;
