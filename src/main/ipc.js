// IPC surface backing window.rhAPI (see src/preload/preload.js).
const { ipcMain, shell, webContents } = require("electron");
const { extractPlan } = require("./extract");
const { loadPlan, savePlan, clearPlan } = require("./store");
const { printSheet, savePdf, renderPdf } = require("./print");
const email = require("./email/recipients");
const smtp = require("./email/smtp");

function register(getWindow) {
  ipcMain.handle("plan:get", () => loadPlan());

  ipcMain.handle("plan:clear", () => {
    clearPlan();
    return { ok: true };
  });

  // The renderer passes its <webview>'s id; the scrape runs against that
  // webContents, which is where Raven is actually loaded.
  ipcMain.handle("plan:scrape", async (event, ravenWebContentsId) => {
    const raven = webContents.fromId(ravenWebContentsId);
    if (!raven) return { ok: false, error: "The Raven view is not available." };

    try {
      const { payload, method, renderedCount, fallbackReason } = await extractPlan(
        raven,
        (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("plan:progress", progress);
          }
        },
      );
      savePlan(payload);
      return { ok: true, payload, method, renderedCount, fallbackReason };
    } catch (err) {
      console.error("Plan extraction failed:", err);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle("sheet:print", async () => {
    const win = getWindow();
    if (!win) return { printed: false };
    return printSheet(win.webContents);
  });

  ipcMain.handle("sheet:pdf", async (_event, clientId) => {
    const win = getWindow();
    if (!win) return { path: null };
    try {
      return await savePdf(win, clientId);
    } catch (err) {
      console.error("PDF export failed:", err);
      return { path: null, error: err.message };
    }
  });

  registerEmail(getWindow);
}

// --- Emailing the data sheet to staff (Gmail SMTP) ---------------------------
// Same flow as Data Auditor's Email Reports: every handler answers
// { ok: true, data } | { ok: false, error }.

const fail = (err) => ({ ok: false, error: err.message });

function registerEmail(getWindow) {
  ipcMain.handle("email:getState", () => ({
    ok: true,
    data: { settings: email.readSettings(), account: smtp.smtpStatus() },
  }));

  ipcMain.handle("email:saveSettings", (_event, patch) => {
    try {
      return { ok: true, data: email.writeSettings(patch) };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle("email:saveAccount", async (_event, user, password) => {
    try {
      await smtp.saveCredentials(user, password);
      return { ok: true, data: smtp.smtpStatus() };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle("email:clearAccount", () => {
    smtp.clearCredentials();
    return { ok: true, data: smtp.smtpStatus() };
  });

  ipcMain.handle("email:scan", (_event, ctx) => {
    try {
      return { ok: true, data: email.scanRecipients(ctx) };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle("email:openRoster", async () => {
    try {
      const err = await shell.openPath(email.ensureRoster());
      return err ? { ok: false, error: err } : { ok: true };
    } catch (err) {
      return fail(err);
    }
  });

  // The sheet on screen, as the PDF Save as PDF would write. Rendered once per
  // send so every recipient in a batch gets the identical file.
  async function sheetAttachment(filename) {
    const win = getWindow();
    if (!win) throw new Error("The app window is not available.");
    return { filename, content: await renderPdf(win.webContents) };
  }

  // Sends one recipient's exact email to the sending account itself, marked
  // as a test, so the real thing can be checked in an inbox before anyone gets
  // it. Never CC'd, and not recorded in the sent log.
  ipcMain.handle("email:sendTest", async (_event, ctx, key) => {
    const scan = email.scanRecipients(ctx);
    const r = scan.recipients.find((x) => x.key === key);
    const me = smtp.sendingAccount();
    if (!r) return { ok: false, error: "No longer in the staff list" };
    if (!me) return { ok: false, error: "No sending account set up." };
    let error = null;
    try {
      const attachment = await sheetAttachment(scan.attachment);
      await smtp.sendEmails(
        [{ to: me, subject: `[TEST for ${r.staffName}] ${r.subject}`, body: r.body, attachments: [attachment] }],
        (_i, e) => (error = e),
      );
    } catch (err) {
      error = err.message;
    }
    return error ? { ok: false, error } : { ok: true, data: me };
  });

  // Recipients are rebuilt here from the roster rather than taken from the
  // renderer, so the address used is always the one on disk at sending time.
  ipcMain.handle("email:send", async (event, ctx, keys) => {
    const scan = email.scanRecipients(ctx);
    if (scan.ccError) return { ok: false, error: `Fix the CC list first. ${scan.ccError}` };
    const results = [];
    const ready = [];
    for (const key of keys) {
      const r = scan.recipients.find((x) => x.key === key);
      if (!r) results.push({ key, ok: false, error: "No longer in the staff list" });
      else if (r.problem) results.push({ key, ok: false, error: r.problem });
      else ready.push(r);
    }
    try {
      const attachment = await sheetAttachment(scan.attachment);
      await smtp.sendEmails(
        ready.map((r) => ({ to: r.email, cc: r.cc, subject: r.subject, body: r.body, attachments: [attachment] })),
        (i, error) => {
          const r = ready[i];
          // Logged one at a time, so a batch that fails halfway still knows
          // exactly who was already sent the sheet.
          if (!error) email.recordSent(ctx.clientId, r, scan.sheetHash);
          results.push(error ? { key: r.key, ok: false, error } : { key: r.key, ok: true });
          if (!event.sender.isDestroyed()) event.sender.send("email:progress", results.length, keys.length);
        },
      );
    } catch (err) {
      return fail(err);
    }
    return { ok: true, data: results };
  });
}

module.exports = { register };
