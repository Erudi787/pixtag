-- Reverts 0006_kept_tags.up.sql. No tag is deleted, but one that nothing has
-- goes away once it is added to something and taken off again.
ALTER TABLE tags DROP COLUMN kept;
PRAGMA user_version = 5;
