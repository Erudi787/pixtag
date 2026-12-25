-- Reverts 0005_playlists.up.sql. Deletes all playlists, and where videos were
-- left. The files, tags and the rest of the library stay.
ALTER TABLE photos DROP COLUMN resume_ms;
DROP TABLE playlist_items;
DROP TABLE playlists;
PRAGMA user_version = 4;
