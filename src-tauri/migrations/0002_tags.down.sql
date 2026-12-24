-- Reverts 0002_tags.up.sql. This permanently deletes every tag.
DROP TABLE folder_tags;
DROP TABLE photo_tags;
DROP TABLE tags;
PRAGMA user_version = 1;
