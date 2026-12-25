// Moderation from the command line: review reports and act on them.
//   npm run admin -- help
// Uses the same database as the server (FAIRWAY_DB, or server/data/fairway.sqlite).
import { pathToFileURL } from "node:url";
import { teeStamp } from "../shared/contracts.js";
import { defaultDbPath, openDatabase } from "./data.js";
import { roundSummary, sendNotice, setupMessages } from "./messages.js";
import { setupPhotos } from "./photos.js";
import { setupBlocks } from "./blocks.js";
import { setupReports } from "./safety.js";

const HELP = `Golfer moderation

  reports [all]              Open reports, newest first ("all" includes closed ones)
  show <report>              One report, with the copy of what was reported
  resolve <report> [note]    Close a report after acting on it
  dismiss <report> [note]    Close a report that needs no action
  suspend <golfer> [note]    Suspend a golfer: signs them out, hides their profile, rounds and
                             messages, cancels their upcoming rounds, and resolves their open reports
  unsuspend <golfer>         Lift a suspension
  remove-round <round>       Delete a round; its players get a notice
  clear-profile <golfer>     Clear a golfer's bio and photos
  golfer <golfer>            A golfer's account and the reports about them`;

export function openModeration(database = process.env.FAIRWAY_DB ?? defaultDbPath) {
  const db = openDatabase(database);
  setupPhotos(db);
  setupMessages(db);
  setupBlocks(db);
  setupReports(db);
  return db;
}

const when = (stamp) => new Date(stamp).toISOString().replace("T", " ").slice(0, 16) + " UTC";

function need(value, what) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Give a " + what + " number.");
  return id;
}

function golferRow(db, id) {
  const golfer = db.prepare("SELECT id, name, email, suspended, deleted FROM users WHERE id = ?").get(id);
  if (!golfer) throw new Error("No golfer " + id + ".");
  return golfer;
}

function close(db, id, status, note) {
  const { changes } = db.prepare("UPDATE reports SET status = ?, resolution = ? WHERE id = ? AND status = 'open'").run(status, note, id);
  if (!changes) throw new Error("Report " + id + " isn't open.");
  return "Report " + id + " " + status + ".";
}

function cancelRounds(db, rows, reason) {
  for (const post of rows) {
    for (const { user_id: player } of db.prepare("SELECT user_id FROM memberships WHERE post_id = ?").all(post.id)) {
      sendNotice(db, post.user_id, player, "Round canceled: " + post.course + " on " + roundSummary(post) + " " + reason);
    }
    db.prepare("DELETE FROM posts WHERE id = ?").run(post.id);
  }
  return rows.length;
}

export const commands = {
  reports(db, which) {
    const rows = db.prepare(`
      SELECT r.id, r.created, r.reason, r.details, r.status, r.post_id, r.snapshot,
             a.id AS reporterId, a.name AS reporter, g.id AS golferId, g.name AS golfer,
             (SELECT COUNT(*) FROM reports WHERE golfer = r.golfer) AS against
      FROM reports r JOIN users a ON a.id = r.reporter JOIN users g ON g.id = r.golfer
      WHERE ? OR r.status = 'open' ORDER BY r.id DESC LIMIT 200
    `).all(which === "all" ? 1 : 0);
    if (!rows.length) return which === "all" ? "No reports." : "No open reports.";
    return rows.map((r) => {
      const about = r.post_id ? "round " + r.post_id : JSON.parse(r.snapshot).messages ? "messages" : "profile";
      return "#" + r.id + "  " + when(r.created) + "  " + r.status.toUpperCase() + "  " + r.reason + " (" + about + ")\n" +
        "     " + r.golfer + " [golfer " + r.golferId + ", " + r.against + " report" + (r.against === 1 ? "" : "s") + "]" +
        " reported by " + r.reporter + " [golfer " + r.reporterId + "]" +
        (r.details ? "\n     \"" + r.details.slice(0, 120) + (r.details.length > 120 ? "…" : "") + "\"" : "");
    }).join("\n");
  },

  show(db, report) {
    const r = db.prepare(`
      SELECT r.*, a.name AS reporterName, g.name AS golferName FROM reports r
      JOIN users a ON a.id = r.reporter JOIN users g ON g.id = r.golfer WHERE r.id = ?
    `).get(need(report, "report"));
    if (!r) throw new Error("No report " + report + ".");
    const snapshot = JSON.parse(r.snapshot);
    const lines = [
      "Report #" + r.id + " (" + r.status + ")" + (r.resolution ? ": " + r.resolution : ""),
      "Sent " + when(r.created) + " by " + r.reporterName + " [golfer " + r.reporter + "]",
      "About " + r.golferName + " [golfer " + r.golfer + "]",
      "Reason: " + r.reason, "Details: " + (r.details || "(none)"), "",
      "Profile when reported:", "  Name: " + snapshot.profile.name, "  Location: " + snapshot.profile.location,
      "  Bio: " + (snapshot.profile.bio || "(empty)"),
    ];
    if (snapshot.round) {
      lines.push("", "Round " + snapshot.round.id + (r.post_id ? "" : " (since deleted)") + ":",
        "  " + snapshot.round.course + ", " + snapshot.round.date + " " + snapshot.round.time,
        "  Note: " + (snapshot.round.note || "(empty)"));
    }
    if (snapshot.messages) {
      lines.push("", "Messages:");
      for (const message of snapshot.messages) {
        lines.push("  " + when(message.created) + "  " + (message.fromReported ? r.golferName : r.reporterName) + ": " + message.body);
      }
    }
    return lines.join("\n");
  },

  resolve: (db, report, ...note) => close(db, need(report, "report"), "resolved", note.join(" ")),
  dismiss: (db, report, ...note) => close(db, need(report, "report"), "dismissed", note.join(" ")),

  suspend(db, golferId, ...note) {
    const golfer = golferRow(db, need(golferId, "golfer"));
    const now = teeStamp(new Date());
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE users SET suspended = 1 WHERE id = ?").run(golfer.id);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(golfer.id);
      const rounds = db.prepare("SELECT id, user_id, course, date, time, holes FROM posts WHERE user_id = ? AND date || ' ' || time > ?")
        .all(golfer.id, now);
      cancelRounds(db, rounds, "was canceled.");
      db.prepare("DELETE FROM memberships WHERE user_id = ? AND post_id IN (SELECT id FROM posts WHERE date || ' ' || time > ?)")
        .run(golfer.id, now);
      const { changes } = db.prepare("UPDATE reports SET status = 'resolved', resolution = ? WHERE golfer = ? AND status = 'open'")
        .run(note.join(" ") || "Golfer suspended.", golfer.id);
      db.exec("COMMIT");
      return golfer.name + " is suspended. " + rounds.length + " upcoming round(s) canceled, " + changes + " report(s) resolved.";
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  },

  unsuspend(db, golferId) {
    const golfer = golferRow(db, need(golferId, "golfer"));
    db.prepare("UPDATE users SET suspended = 0 WHERE id = ?").run(golfer.id);
    return golfer.name + " can sign in again.";
  },

  "remove-round"(db, roundId) {
    const post = db.prepare("SELECT id, user_id, course, date, time, holes FROM posts WHERE id = ?").get(need(roundId, "round"));
    if (!post) throw new Error("No round " + roundId + ".");
    cancelRounds(db, [post], "was removed by Golfer.");
    return "Round " + post.id + " (" + post.course + ") removed.";
  },

  "clear-profile"(db, golferId) {
    const golfer = golferRow(db, need(golferId, "golfer"));
    db.prepare("UPDATE users SET bio = '' WHERE id = ?").run(golfer.id);
    db.prepare("DELETE FROM photos WHERE user_id = ?").run(golfer.id);
    return golfer.name + "'s bio and photos were cleared.";
  },

  golfer(db, golferId) {
    const golfer = golferRow(db, need(golferId, "golfer"));
    const counts = db.prepare(`SELECT
      (SELECT COUNT(*) FROM reports WHERE golfer = ?) AS against,
      (SELECT COUNT(*) FROM reports WHERE golfer = ? AND status = 'open') AS open,
      (SELECT COUNT(*) FROM reports WHERE reporter = ?) AS sent,
      (SELECT COUNT(*) FROM blocks WHERE blocked = ?) AS blockedBy`).get(golfer.id, golfer.id, golfer.id, golfer.id);
    return golfer.name + " [golfer " + golfer.id + "] " + golfer.email +
      (golfer.deleted ? " (deleted)" : golfer.suspended ? " (suspended)" : "") + "\n" +
      "Reports about them: " + counts.against + " (" + counts.open + " open). Reports they sent: " + counts.sent +
      ". Blocked by " + counts.blockedBy + " golfer(s).";
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [name, ...args] = process.argv.slice(2);
  const command = commands[name];
  if (!command) {
    console.log(HELP);
    process.exit(name && name !== "help" ? 1 : 0);
  }
  const db = openModeration();
  try {
    console.log(command(db, ...args));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
