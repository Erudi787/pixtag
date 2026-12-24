-- Every batch rename, for undoing it and for recovering if it is interrupted.
CREATE TABLE rename_batches (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    folder TEXT    NOT NULL COLLATE NOCASE,
    -- out:  files are moving to temporary names, or back from them
    -- in:   all have temporary names, and are moving to their new names
    -- done: finished
    state  TEXT    NOT NULL CHECK (state IN ('out', 'in', 'done')),
    undoes INTEGER                -- the batch this one reverts
);

CREATE TABLE rename_ops (
    batch_id INTEGER NOT NULL REFERENCES rename_batches(id) ON DELETE CASCADE,
    seq      INTEGER NOT NULL,
    photo_id INTEGER NOT NULL,
    old_name TEXT    NOT NULL,
    new_name TEXT    NOT NULL,
    PRIMARY KEY (batch_id, seq)
) WITHOUT ROWID;
