-- Tags made on the Tags page stay when nothing has them.
ALTER TABLE tags ADD COLUMN kept INTEGER NOT NULL DEFAULT 0;
