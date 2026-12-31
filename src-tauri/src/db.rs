use anyhow::{Context, Result, bail};
use rusqlite::Connection;
use std::path::Path;

/// Applied in order; SQLite's `user_version` holds how many have run. Never
/// edit a released migration: add a new one, with a matching `.down.sql`.
const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/0001_library.up.sql"),
    include_str!("../migrations/0002_tags.up.sql"),
    include_str!("../migrations/0003_renames.up.sql"),
    include_str!("../migrations/0004_videos.up.sql"),
    include_str!("../migrations/0005_playlists.up.sql"),
    include_str!("../migrations/0006_kept_tags.up.sql"),
];

pub fn open(path: &Path) -> Result<Connection> {
    let mut conn =
        Connection::open(path).with_context(|| format!("Could not open {}", path.display()))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
    )?;
    // For queries only: using it in the schema would tie the file to this app.
    conn.create_collation("NATURAL_ORDER", crate::natural::compare)?;
    migrate(&mut conn)?;
    Ok(conn)
}

fn migrate(conn: &mut Connection) -> Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let applied = usize::try_from(version)?;
    if applied > MIGRATIONS.len() {
        bail!("This library was created by a newer version of pixtag");
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(applied) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (index + 1) as i64)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_revert_and_reapply() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(&dir.path().join("t.db")).unwrap();
        let version = |conn: &Connection| -> i64 {
            conn.query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap()
        };
        // Newest first, one for every migration.
        let down = [
            include_str!("../migrations/0006_kept_tags.down.sql"),
            include_str!("../migrations/0005_playlists.down.sql"),
            include_str!("../migrations/0004_videos.down.sql"),
            include_str!("../migrations/0003_renames.down.sql"),
            include_str!("../migrations/0002_tags.down.sql"),
            include_str!("../migrations/0001_library.down.sql"),
        ];
        assert_eq!(down.len(), MIGRATIONS.len());
        for (step, sql) in down.iter().enumerate() {
            assert_eq!(version(&conn), (down.len() - step) as i64);
            conn.execute_batch(sql).unwrap();
        }
        assert_eq!(version(&conn), 0);
        let tables: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables, 0);
        migrate(&mut conn).unwrap();
        conn.execute("INSERT INTO folders(path) VALUES ('x')", [])
            .unwrap();
    }

    #[test]
    fn refuses_a_newer_library() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.db");
        open(&path)
            .unwrap()
            .pragma_update(None, "user_version", 99)
            .unwrap();
        assert!(open(&path).is_err());
    }
}
