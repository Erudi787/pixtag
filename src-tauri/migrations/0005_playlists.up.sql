CREATE TABLE playlists (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT    NOT NULL UNIQUE COLLATE NOCASE
);

-- Items have their own id, as a playlist can have the same video several times.
-- Those of missing videos stay, so they are back in place when the file is.
CREATE TABLE playlist_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    photo_id    INTEGER NOT NULL REFERENCES photos(id)    ON DELETE CASCADE,
    position    INTEGER NOT NULL
);
CREATE INDEX playlist_items_order ON playlist_items(playlist_id, position);
CREATE INDEX playlist_items_photo ON playlist_items(photo_id);

-- Where to continue a video that was left partway.
ALTER TABLE photos ADD COLUMN resume_ms INTEGER;
