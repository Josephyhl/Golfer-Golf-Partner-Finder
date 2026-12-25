// Blocking: two golfers with a block between them (either way) don't see each other's rounds,
// can't message each other, and can't join each other's rounds. A suspended golfer is hidden
// from everyone the same way, and golfers in different demo worlds (see demo.js) never see each other.
export function setupBlocks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS blocks (
      blocker INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created INTEGER NOT NULL,
      PRIMARY KEY(blocker, blocked)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS blocks_blocked ON blocks(blocked);
  `);
}

// SQL that is true when the golfer in `column` is hidden from `viewer` (a signed-in user id, or
// null for guests). The viewer id comes from the session, and only integers are put in the SQL.
export function hiddenSql(column, viewer) {
  const id = Number.isSafeInteger(viewer) ? viewer : 0;
  return `(EXISTS(SELECT 1 FROM blocks WHERE (blocker = ${id} AND blocked = ${column}) OR (blocker = ${column} AND blocked = ${id}))
    OR EXISTS(SELECT 1 FROM users WHERE id = ${column}
      AND (suspended = 1 OR world <> COALESCE((SELECT world FROM users WHERE id = ${id}), 0))))`;
}

export const blockedBetween = (db, a, b) =>
  db.prepare("SELECT 1 FROM blocks WHERE (blocker = ? AND blocked = ?) OR (blocker = ? AND blocked = ?)").get(a, b, b, a) !== undefined;

// True when both golfers are real, or both are in the same demo world.
export const sameWorld = (db, a, b) =>
  db.prepare("SELECT 1 FROM users x JOIN users y ON x.world = y.world WHERE x.id = ? AND y.id = ?").get(a, b) !== undefined;

// True when golfer `other` is hidden from `viewer` (see hiddenSql).
export const isHidden = (db, viewer, other) =>
  Boolean(db.prepare(`SELECT ${hiddenSql("u.id", viewer)} AS hidden FROM users u WHERE u.id = ?`).get(other)?.hidden);
