// Who a data sheet can be emailed to. Addresses come from the same
// staff-emails.csv roster Data Auditor emails its reports from, read live from
// the folder Data Auditor is set to, so an address fixed in either app is
// fixed in both. Nothing is guessed: a tech whose roster row has no valid
// address is listed but cannot be emailed.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");
const { renderEmail } = require("./template");

const ROSTER_NAME = "staff-emails.csv";

// Data Auditor keeps separate userData for dev runs (package name) and the
// installed build (productName).
const DATA_AUDITOR_DIRS = ["aba-data-auditor", "ABA Data Auditor"];

const settingsFile = () => path.join(app.getPath("userData"), "email-settings.json");
const logFile = () => path.join(app.getPath("userData"), "email-sent-log.json");

// Data Auditor's email settings, newest first when both builds have some.
function dataAuditorSettings() {
  let best = null;
  let bestMtime = -1;
  for (const d of DATA_AUDITOR_DIRS) {
    const file = path.join(app.getPath("appData"), d, "email-settings.json");
    try {
      const mtime = fs.statSync(file).mtimeMs;
      if (mtime > bestMtime) {
        best = JSON.parse(fs.readFileSync(file, "utf8"));
        bestMtime = mtime;
      }
    } catch {
      // Not installed / never opened its email dialog.
    }
  }
  return best;
}

function rosterFolder() {
  const da = dataAuditorSettings();
  return (da && da.folder) || path.join(app.getPath("documents"), "Data-Audits");
}

// --- Settings ---------------------------------------------------------------
// { senderName, senderTitle, cc, clientInitials } - cc is addresses copied on
// every email, separated by commas or semicolons; clientInitials remembers the
// initials typed for each Raven client id, so they are asked for only once.

function readSettings() {
  const empty = { senderName: "", senderTitle: "", cc: "", clientInitials: {} };
  try {
    return { ...empty, ...JSON.parse(fs.readFileSync(settingsFile(), "utf8")) };
  } catch {
    // First run: start from the signature already set up in Data Auditor. CC
    // is not carried over - who is copied on weekly reports is not
    // necessarily who should get every data sheet.
    const da = dataAuditorSettings() || {};
    return { ...empty, senderName: da.senderName || "", senderTitle: da.senderTitle || "" };
  }
}

function writeSettings(patch) {
  const p = patch || {};
  const current = readSettings();
  const next = { ...current };
  for (const k of ["senderName", "senderTitle", "cc"]) if (typeof p[k] === "string") next[k] = p[k];
  // One client at a time: { clientId, initials }.
  if (p.client && typeof p.client.clientId === "string" && typeof p.client.initials === "string") {
    next.clientInitials = { ...current.clientInitials, [p.client.clientId]: p.client.initials };
  }
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

// Same folding as Data Auditor's staffKey(). Identifies a tech in the sent
// log, so fixing a name's accents or spacing in the roster keeps their history.
const staffKey = (name) =>
  String(name || "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .toLowerCase();

// --- Roster -----------------------------------------------------------------

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

// Map<staffKey, { name, email }>, or null when there is no roster yet.
function readRoster(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch {
    return null;
  }
  const map = new Map();
  text.split(/\r?\n/).forEach((line, i) => {
    const [name = "", email = ""] = parseCsvLine(line);
    if (!name || (i === 0 && /^staff/i.test(name) && /email/i.test(email))) return;
    map.set(staffKey(name), { name: name.replace(/\s+/g, " "), email });
  });
  return map;
}

const looksLikeEmail = (s) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s);

// The CC setting as a clean list, plus any entry that isn't an address - one
// bad entry blocks sending rather than being silently dropped.
function parseCc(cc) {
  const seen = new Set();
  const list = [];
  const invalid = [];
  String(cc || "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .forEach((s) => {
      if (!looksLikeEmail(s)) invalid.push(s);
      else if (!seen.has(s.toLowerCase())) {
        seen.add(s.toLowerCase());
        list.push(s);
      }
    });
  return { list, invalid };
}

// The roster to open for editing. Data Auditor normally creates it, filled
// with every staff name from its reports; if it does not exist yet, start one
// with just the header. Never rewrites an existing file.
function ensureRoster() {
  const folder = rosterFolder();
  const file = path.join(folder, ROSTER_NAME);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, "Staff Name,Email\r\n", "utf8");
  }
  return file;
}

// --- Sent log ---------------------------------------------------------------
// Remembers who was sent which client's sheet, so the dialog can show whether
// a tech already has this exact sheet or an older one.

function readLog() {
  try {
    return JSON.parse(fs.readFileSync(logFile(), "utf8"));
  } catch {
    return {};
  }
}

const logKey = (clientId, key) => `${clientId}|${key}`;

function recordSent(clientId, recipient, sheetHash) {
  const log = readLog();
  log[logKey(clientId, recipient.key)] = { sentAt: new Date().toISOString(), to: recipient.email, sheetHash };
  fs.writeFileSync(logFile(), JSON.stringify(log, null, 2), "utf8");
}

// --- Recipients -------------------------------------------------------------

// The sheet's own markup identifies it: same plan and same parameters give the
// same sheet, so "already sent" means this exact sheet, not an older version.
const hashSheet = (html) => crypto.createHash("sha1").update(String(html || "")).digest("hex");

const fileSafe = (s) => String(s || "").replace(/[^A-Za-z0-9_-]+/g, "") || "Client";

// Local date: toISOString() is UTC, which names an evening send tomorrow.
function attachmentName(clientInitials) {
  const d = new Date();
  const ymd = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  return `DataSheet_${fileSafe(clientInitials)}_${ymd}.pdf`;
}

// ctx (from the renderer): { clientId, clientInitials, summary, sheetHtml }
// Every staff member in the roster is a possible recipient; who actually gets
// the sheet is picked by hand in the dialog.
function scanRecipients(ctx) {
  const settings = readSettings();
  const cc = parseCc(settings.cc);
  const rosterPath = path.join(rosterFolder(), ROSTER_NAME);
  const roster = readRoster(rosterPath);
  const log = readLog();
  const sheetHash = hashSheet(ctx.sheetHtml);
  const clientInitials = String(ctx.clientInitials || "").trim();

  const recipients = [];
  (roster || new Map()).forEach((entry, key) => {
    const staffName = entry.name;
    const email = entry.email;
    let problem = "";
    if (!email) problem = "No email address in the staff list";
    else if (!looksLikeEmail(email)) problem = `"${email}" is not a valid email address`;

    const sent = log[logKey(ctx.clientId, key)];
    const { subject, body } = renderEmail({
      staff_first_name: staffName.split(/\s+/)[0] || staffName,
      client_initials: clientInitials || "your client",
      summary: ctx.summary || "",
      sender_name: settings.senderName,
      sender_title: settings.senderTitle,
    });

    recipients.push({
      key,
      staffName,
      email,
      problem,
      sentAt: (sent && sent.sentAt) || "",
      alreadySent: !!sent && sent.sheetHash === sheetHash,
      // CC list for this email - the staff member's own address is left out.
      cc: cc.list.filter((c) => c.toLowerCase() !== email.toLowerCase()),
      subject,
      body,
    });
  });

  recipients.sort((a, b) => a.staffName.localeCompare(b.staffName));

  return {
    rosterPath,
    rosterExists: !!roster,
    ccError: cc.invalid.length
      ? `Not a valid email address${cc.invalid.length === 1 ? "" : "es"} in CC: ${cc.invalid.join(", ")}`
      : "",
    attachment: attachmentName(clientInitials),
    sheetHash,
    recipients,
  };
}

module.exports = {
  readSettings,
  writeSettings,
  ensureRoster,
  scanRecipients,
  recordSent,
  attachmentName,
};
