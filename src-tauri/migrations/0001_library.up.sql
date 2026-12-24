CREATE TABLE folders (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    path      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
    is_root   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX folders_parent ON folders(parent_id);

CREATE TABLE photos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id   INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    path        TEXT    NOT NULL COLLATE NOCASE,
    name        TEXT    NOT NULL,
    size        INTEGER NOT NULL,
    modified_ms INTEGER NOT NULL,
    file_hash   TEXT    NOT NULL,
    width       INTEGER,
    height      INTEGER,
    taken_at    TEXT,               -- camera local time, YYYY-MM-DDTHH:MM:SS
    thumb       TEXT,               -- file name inside the thumbnail cache
    thumb_error TEXT,
    added_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    missing     INTEGER NOT NULL DEFAULT 0
);
-- A missing photo keeps its row (and later its tags), so its old path may be
-- reused by a different file. Only photos that are present need unique paths.
CREATE UNIQUE INDEX photos_present_path ON photos(path) WHERE missing = 0;
CREATE INDEX photos_folder ON photos(folder_id);
CREATE INDEX photos_hash ON photos(file_hash);
