-- Reverts 0001_library.up.sql. Drops the index only; photo files are untouched.
DROP TABLE photos;
DROP TABLE folders;
PRAGMA user_version = 0;
