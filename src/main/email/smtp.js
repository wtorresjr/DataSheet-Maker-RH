// Sends data sheet emails through Gmail's SMTP server with a Google app
// password. Same mechanism as Data Auditor's report emails (its
// docs/email-setup.md covers creating the app password). The password is
// stored encrypted with the OS keychain (safeStorage), never in plain text,
// and is only saved after Gmail has accepted it.
//
// Data Auditor's saved password cannot be reused: safeStorage encrypts with a
// key private to each app, so this app keeps its own copy.
const fs = require("node:fs");
const path = require("node:path");
const { app, safeStorage } = require("electron");
const nodemailer = require("nodemailer");

const HOST = "smtp.gmail.com";
const PORT = 465;

const dir = () => app.getPath("userData");
const accountFile = () => path.join(dir(), "smtp-account.json");
const passwordFile = () => path.join(dir(), "smtp-password.bin");

function readUser() {
  try {
    return JSON.parse(fs.readFileSync(accountFile(), "utf8")).user || "";
  } catch {
    return "";
  }
}

function readPassword() {
  try {
    return safeStorage.decryptString(fs.readFileSync(passwordFile()));
  } catch {
    return null;
  }
}

function smtpStatus() {
  const user = readUser();
  return { configured: !!user && !!readPassword(), user };
}

const transport = (user, pass, pool = false) =>
  nodemailer.createTransport({ host: HOST, port: PORT, secure: true, pool, auth: { user, pass } });

// Nodemailer labels every rejected sign-in "Invalid login", but Gmail's reply
// says which of several different problems it is - keep that, with Gmail's
// own code on the end so it can be looked up.
function explainSignInError(err, user) {
  const reply = (err.response || "").replace(/\s+/g, " ").trim();
  const code = (reply.match(/\b\d\.\d\.\d+\b/) || [])[0] || "";
  const tag = reply ? ` (Gmail: ${reply.slice(0, 60)}${reply.length > 60 ? "…" : ""})` : "";
  if (err.code !== "EAUTH") return `Could not reach Gmail: ${err.message}`;
  if (code === "5.7.9") return `Gmail needs an app password for this, not your normal password.${tag}`;
  if (code === "5.7.14")
    return `Google wants you to sign in to ${user} in a browser first (it flagged this sign-in). Sign in at mail.google.com, then try again.${tag}`;
  if (code === "5.7.8")
    return (
      `Gmail did not accept this address and app password together. Most often the app password was created while ` +
      `signed in to a different Google account, or it was deleted or mistyped. Make sure the account shown at ` +
      `myaccount.google.com/apppasswords is ${user}, create a new one, and paste it here.${tag}`
    );
  return `Gmail rejected the sign-in.${tag}`;
}

// Google shows app passwords as four groups of four; spaces are not part of it.
async function saveCredentials(user, password) {
  const u = String(user || "").trim();
  const pass = String(password || "").replace(/\s+/g, "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u)) throw new Error("Enter the full email address you send from.");
  if (!pass) throw new Error("Enter the app password.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage is not available on this computer.");

  const t = transport(u, pass);
  try {
    await t.verify();
  } catch (err) {
    throw new Error(explainSignInError(err, u));
  } finally {
    t.close();
  }
  fs.writeFileSync(passwordFile(), safeStorage.encryptString(pass));
  fs.writeFileSync(accountFile(), JSON.stringify({ user: u }), "utf8");
}

function clearCredentials() {
  for (const f of [passwordFile(), accountFile()]) {
    try {
      fs.unlinkSync(f);
    } catch {
      // Already gone.
    }
  }
}

// emails: [{ to, cc?, subject, body, attachments: [{ filename, content }] }]
// One pooled connection for the whole batch, so several emails do not each
// pay for a fresh TLS handshake and login.
async function sendEmails(emails, onEach) {
  const user = readUser();
  const pass = readPassword();
  if (!user || !pass) throw new Error("No sending account set up.");
  const t = transport(user, pass, true);
  try {
    for (let i = 0; i < emails.length; i++) {
      const e = emails[i];
      try {
        await t.sendMail({
          from: user,
          // Replies come back to the sending account.
          replyTo: user,
          to: e.to,
          cc: e.cc && e.cc.length ? e.cc : undefined,
          subject: e.subject,
          text: e.body,
          attachments: e.attachments.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: "application/pdf",
          })),
        });
        onEach(i, null);
      } catch (err) {
        onEach(i, err.message);
      }
    }
  } finally {
    t.close();
  }
}

module.exports = { smtpStatus, saveCredentials, clearCredentials, sendEmails, sendingAccount: readUser };
