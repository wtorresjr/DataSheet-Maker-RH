// Emails the data sheet on screen to staff through Gmail SMTP - the same flow
// as Data Auditor's "Email Reports", from the same staff-emails.csv. There is
// no drafts step, so every send goes through an explicit confirmation that
// names the recipients, and any email can first be sent as a test to the
// sending account itself.
//
// Opened from the builder's preview step; reads the sheet through
// window.RHBuilder.emailContext() and never touches the builder otherwise.
(function () {
  "use strict";

  const api = window.rhAPI.email;
  const btnEmail = document.getElementById("btn-email");

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const localDate = (iso) => {
    const d = new Date(iso);
    return isNaN(d) ? "" : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  };
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]),
    );
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  let s = null; // dialog state while open
  let root = null;

  // ---- Open / close ---------------------------------------------------------
  async function open() {
    if (root) return;
    s = {
      ctx: window.RHBuilder.emailContext(),
      settings: null,
      account: null,
      scan: null,
      selected: new Set(),
      preview: "",
      results: {},
      busy: "",
      confirming: false,
      progress: null,
      msg: null, // { text, kind: "ok" | "err" }
    };
    root = document.createElement("div");
    root.className = "em-overlay";
    root.innerHTML = `
      <div class="em-backdrop"></div>
      <div class="em-card" role="dialog" aria-modal="true" aria-labelledby="em-title">
        <div class="em-hdr">
          <div id="em-title" class="em-title">✉ Email Data Sheet to Staff</div>
          <button class="em-close" data-act="close" aria-label="Close">✕</button>
        </div>
        <div class="em-body">
          <div class="em-grid">
            <section class="em-box">
              <div class="em-box-head">1 · Sending account</div>
              <div data-part="account"></div>
            </section>
            <section class="em-box">
              <div class="em-box-head">2 · Signature &amp; CC</div>
              <div data-part="signature"></div>
            </section>
          </div>
          <section class="em-box">
            <div class="em-box-head">3 · Recipients</div>
            <div data-part="recipients"></div>
          </section>
        </div>
        <div data-part="foot"></div>
      </div>`;
    document.body.appendChild(root);

    root.addEventListener("click", onClick);
    root.addEventListener("change", onChange);
    root.querySelector(".em-backdrop").addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    // The staff list is edited in Excel or Notepad; pick up the changes as
    // soon as the user comes back to this window.
    window.addEventListener("focus", onFocus);

    const state = await api.getState();
    if (!s) return;
    if (state.ok) {
      s.settings = state.data.settings;
      s.account = state.data.account;
    }
    // Initials typed for this client before, if any.
    const saved = (s.settings && s.settings.clientInitials) || {};
    s.ctx.clientInitials = saved[s.ctx.clientId] || "";
    renderAccount();
    renderSignature();
    await rescan(false);
  }

  function close() {
    if (!root || (s && s.busy)) return;
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("focus", onFocus);
    root.remove();
    root = null;
    s = null;
  }

  const onKey = (e) => {
    if (e.key === "Escape") close();
  };
  const onFocus = () => {
    if (s && !s.busy) rescan(true);
  };

  // ---- Data -----------------------------------------------------------------
  async function rescan(keepSelection) {
    const res = await api.scan(s.ctx);
    if (!s) return;
    if (!res.ok) {
      say(res.error, "err");
      return;
    }
    s.scan = res.data;
    const recipients = s.scan.recipients;
    if (!keepSelection) {
      // Nobody is pre-selected: who gets the sheet is always picked by hand.
      s.selected = new Set();
      s.results = {};
    } else {
      // Keep choices, but drop anyone who can no longer be emailed.
      const ok = new Set(recipients.filter((r) => !r.problem).map((r) => r.key));
      s.selected = new Set([...s.selected].filter((k) => ok.has(k)));
    }
    renderRecipients();
    renderFoot();
  }

  // Runs one main-process call with the dialog marked busy; reports failure.
  async function run(label, fn) {
    s.busy = label;
    s.msg = null;
    renderAll();
    let res;
    try {
      res = await fn();
    } catch (err) {
      res = { ok: false, error: err.message };
    }
    if (!s) return null;
    s.busy = "";
    if (!res.ok && res.error !== "canceled") s.msg = { text: res.error, kind: "err" };
    renderAll();
    return res.ok ? (res.data === undefined ? true : res.data) : null;
  }

  function say(text, kind) {
    s.msg = { text, kind };
    renderFoot();
  }

  // ---- Actions --------------------------------------------------------------
  async function onClick(e) {
    const t = e.target.closest("[data-act]");
    if (!t || t.disabled || !s) return;
    const act = t.dataset.act;
    const key = t.dataset.key;

    if (act === "close") close();
    else if (act === "save-account") {
      const user = root.querySelector("#em-user").value;
      const pass = root.querySelector("#em-pass").value;
      const a = await run("account", () => api.saveAccount(user, pass));
      if (a) {
        s.account = a;
        renderAccount();
        say(`Connected. Emails will be sent from ${a.user}.`, "ok");
      }
    } else if (act === "remove-account") {
      const previous = (s.account && s.account.user) || "";
      const a = await run("account", () => api.clearAccount());
      if (a) {
        s.account = a;
        renderAccount();
        const input = root.querySelector("#em-user");
        if (input) input.value = previous;
      }
    } else if (act === "roster") {
      await run("roster", () => api.openRoster());
      if (s) rescan(true);
    } else if (act === "preview") {
      s.preview = s.preview === key ? "" : key;
      renderRecipients();
      // The preview renders under the whole staff table; bring it into view.
      const shown = root.querySelector(".em-preview");
      if (shown) shown.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } else if (act === "test") {
      const to = await run("test", () => api.sendTest(s.ctx, key));
      if (to) say(`Test email sent to ${to}.`, "ok");
    } else if (act === "confirm") {
      s.confirming = true;
      renderFoot();
    } else if (act === "cancel") {
      s.confirming = false;
      renderFoot();
    } else if (act === "send") {
      send();
    }
  }

  async function onChange(e) {
    const t = e.target;
    if (!s) return;
    if (t.dataset.setting) {
      const res = await api.saveSettings({ [t.dataset.setting]: t.value });
      if (!s) return;
      if (res.ok) {
        s.settings = res.data;
        rescan(true);
      } else say(res.error, "err");
    } else if (t.id === "em-client") {
      s.ctx.clientInitials = t.value.trim().toUpperCase();
      t.value = s.ctx.clientInitials;
      await api.saveSettings({ client: { clientId: s.ctx.clientId, initials: s.ctx.clientInitials } });
      if (s) rescan(true);
    } else if (t.id === "em-all") {
      const sendable = s.scan.recipients.filter((r) => !r.problem).map((r) => r.key);
      s.selected = t.checked ? new Set(sendable) : new Set();
      renderRecipients();
      renderFoot();
    } else if (t.dataset.pick) {
      if (t.checked) s.selected.add(t.dataset.pick);
      else s.selected.delete(t.dataset.pick);
      renderRecipients();
      renderFoot();
    }
  }

  async function send() {
    s.confirming = false;
    const keys = s.scan.recipients.filter((r) => s.selected.has(r.key)).map((r) => r.key);
    s.progress = [0, keys.length];
    const stop = api.onProgress((done, total) => {
      if (!s) return;
      s.progress = [done, total];
      renderFoot();
    });
    const out = await run("send", () => api.send(s.ctx, keys));
    stop();
    if (!s) return;
    s.progress = null;
    if (!out) return renderFoot();
    s.results = {};
    out.forEach((r) => (s.results[r.key] = { ok: r.ok, error: r.error }));
    const made = out.filter((r) => r.ok).length;
    const failed = out.length - made;
    say(`${plural(made, "email")} sent${failed ? ` · ${failed} failed` : ""}.`, failed ? "err" : "ok");
    // Sent rows now have this sheet - don't offer them again.
    s.selected = new Set(out.filter((r) => !r.ok).map((r) => r.key));
    rescan(true);
  }

  // ---- Rendering ------------------------------------------------------------
  const part = (name) => root.querySelector(`[data-part="${name}"]`);

  function renderAll() {
    renderAccount();
    renderRecipients();
    renderFoot();
  }

  function renderAccount() {
    const a = s.account;
    const el = part("account");
    if (!a) {
      el.innerHTML = "";
      return;
    }
    if (a.configured) {
      el.innerHTML = `
        <div class="em-row">
          <span class="em-ok">● Sending from ${esc(a.user)}</span>
          <button class="em-link" data-act="remove-account" ${s.busy ? "disabled" : ""}>Remove</button>
          <span class="em-dim">Replies come back to this address.</span>
        </div>`;
      return;
    }
    // Rebuilt only when the account changes, so typing is never wiped out.
    if (el.querySelector("#em-user")) {
      el.querySelector("[data-act=save-account]").textContent =
        s.busy === "account" ? "Checking with Gmail…" : "Save & test";
      el.querySelector("[data-act=save-account]").disabled = !!s.busy;
      return;
    }
    el.innerHTML = `
      <p class="em-help">
        Use a Google app password, not your normal password. The one created for
        Data Auditor works here too, or create a new one at
        myaccount.google.com/apppasswords.
      </p>
      <div class="em-row">
        <label class="em-field">Gmail address
          <input id="em-user" type="text" placeholder="you@lanternlearning.org" />
        </label>
        <label class="em-field">App password
          <input id="em-pass" type="password" class="em-pass" autocomplete="off" />
        </label>
        <button class="btn btn-primary" data-act="save-account">Save &amp; test</button>
      </div>`;
  }

  // Built once per open: these inputs save on change, and re-rendering them
  // would discard whatever is being typed.
  function renderSignature() {
    const st = s.settings;
    if (!st) return;
    part("signature").innerHTML = `
      <div class="em-row">
        <label class="em-field">Your name
          <input type="text" data-setting="senderName" value="${esc(st.senderName)}" />
        </label>
        <label class="em-field">Title
          <input type="text" data-setting="senderTitle" value="${esc(st.senderTitle)}"
            placeholder="e.g. BCBA, Clinical Supervisor" />
        </label>
        <label class="em-field em-wide">CC on every email
          <input type="text" data-setting="cc" value="${esc(st.cc)}"
            placeholder="name@lanternlearning.org, another@lanternlearning.org" />
        </label>
      </div>
      <p class="em-warn" data-part="cc-error" hidden></p>`;
  }

  function statusHtml(r) {
    const res = s.results[r.key];
    if (res) return res.ok ? `<span class="em-ok">✓ Sent</span>` : `<span class="em-err">${esc(res.error)}</span>`;
    if (r.alreadySent) return `<span class="em-dim">Already has this sheet (${esc(localDate(r.sentAt))})</span>`;
    if (r.sentAt) return `<span class="em-dim">Sent an older sheet ${esc(localDate(r.sentAt))}</span>`;
    return "";
  }

  function renderRecipients() {
    const scan = s.scan;
    const el = part("recipients");
    if (!scan) {
      el.innerHTML = `<div class="em-empty">Loading staff list…</div>`;
      return;
    }
    const ccErr = root.querySelector('[data-part="cc-error"]');
    if (ccErr) {
      ccErr.hidden = !scan.ccError;
      ccErr.textContent = scan.ccError;
    }

    const rs = scan.recipients;
    const sendable = rs.filter((r) => !r.problem);
    const missing = rs.filter((r) => r.problem).length;
    const busy = s.busy ? "disabled" : "";

    let html = `
      <div class="em-row">
        <label class="em-field em-inline">Client
          <input id="em-client" type="text" class="em-initials" maxlength="6"
            value="${esc(s.ctx.clientInitials)}" placeholder="Initials" />
        </label>
        <span class="em-dim">Attached as <b>${esc(scan.attachment)}</b></span>
      </div>
      <div class="em-row">
        <span class="em-dim">Staff emails from</span>
        <span class="em-path" title="${esc(scan.rosterPath)}">${esc(scan.rosterPath)}</span>
        <span class="em-dim">(shared with Data Auditor)</span>
        <button class="em-link" data-act="roster" ${busy}>
          ${scan.rosterExists ? "Edit staff emails" : "Create staff email list"}
        </button>
      </div>`;

    if (!s.ctx.clientInitials) {
      html += `<p class="em-warn">Enter the client's initials - they go in the subject and the attachment name.</p>`;
    }
    if (missing) {
      html += `<p class="em-warn">${plural(missing, "tech")} ${missing === 1 ? "has" : "have"} no valid email
        address yet. Click <b>Edit staff emails</b>, fix the address, save, then come back here.</p>`;
    }

    if (!scan.rosterExists) {
      html += `<div class="em-empty">No staff email list yet. Data Auditor creates it from its
        <b>Email Reports</b> dialog, or click <b>Create staff email list</b> and add one row per tech:
        name, email.</div>`;
    } else if (!rs.length) {
      html += `<div class="em-empty">The staff email list is empty.</div>`;
    } else {
      html += `<p class="em-help">Tick the techs to send this sheet to.</p>`;
      html += `
        <table class="em-table">
          <thead><tr>
            <th class="em-check"><input id="em-all" type="checkbox" aria-label="Select all"
              ${sendable.length && sendable.every((r) => s.selected.has(r.key)) ? "checked" : ""} /></th>
            <th>Tech</th><th>Email</th><th>Status</th><th></th>
          </tr></thead>
          <tbody>
            ${rs
              .map(
                (r) => `
              <tr class="${s.preview === r.key ? "em-active" : ""}">
                <td class="em-check"><input type="checkbox" data-pick="${esc(r.key)}"
                  aria-label="Email ${esc(r.staffName)}"
                  ${s.selected.has(r.key) ? "checked" : ""} ${r.problem ? "disabled" : ""} /></td>
                <td>${esc(r.staffName)}</td>
                <td>${r.problem ? `<span class="em-err">${esc(r.problem)}</span>` : esc(r.email)}</td>
                <td>${statusHtml(r)}</td>
                <td><button class="em-link" data-act="preview" data-key="${esc(r.key)}">
                  ${s.preview === r.key ? "Hide" : "Preview"}</button></td>
              </tr>`,
              )
              .join("")}
          </tbody>
        </table>`;
    }

    const p = rs.find((r) => r.key === s.preview);
    if (p) {
      const testBlocked = !(s.account && s.account.configured)
        ? "Set up the sending account first"
        : !s.ctx.clientInitials
          ? "Enter the client's initials first"
          : "";
      html += `
        <div class="em-preview">
          <div><b>To:</b> ${esc(p.email || "—")}</div>
          ${p.cc.length ? `<div><b>Cc:</b> ${esc(p.cc.join(", "))}</div>` : ""}
          <div><b>Subject:</b> ${esc(p.subject)}</div>
          <div><b>Attachment:</b> ${esc(scan.attachment)}</div>
          <div>
            <button class="em-link" data-act="test" data-key="${esc(p.key)}"
              ${s.busy || testBlocked ? "disabled" : ""}
              title="${esc(testBlocked || `Sends this exact email to ${s.account.user} only, without the CC`)}">
              ${s.busy === "test" ? "Sending test…" : "Send test to me"}
            </button>
          </div>
          <pre>${esc(p.body)}</pre>
        </div>`;
    }
    el.innerHTML = html;
  }

  function renderFoot() {
    const el = part("foot");
    const scan = s.scan;
    const chosen = scan ? scan.recipients.filter((r) => s.selected.has(r.key)) : [];
    const configured = s.account && s.account.configured;
    const msg = s.msg ? `<span class="em-msg em-${s.msg.kind}">${esc(s.msg.text)}</span>` : "";

    if (s.confirming) {
      const cc = chosen.some((r) => r.cc.length) ? `, each CC'd to ${chosen.find((r) => r.cc.length).cc.join(", ")}` : "";
      el.innerHTML = `
        <div class="em-foot em-confirm">
          <span class="em-confirm-text">
            Send ${plural(chosen.length, "email")} now to ${esc(chosen.map((r) => r.staffName).join(", "))}${esc(cc)}?
          </span>
          <button class="em-link" data-act="cancel">Cancel</button>
          <button class="btn btn-primary" data-act="send">Yes, send ${chosen.length}</button>
        </div>`;
      return;
    }

    const blocked = !configured
      ? "Set up the sending account first"
      : scan && scan.ccError
        ? "Fix the CC list first"
        : !s.ctx.clientInitials
          ? "Enter the client's initials first"
          : "";
    const label = s.progress
      ? `Sending ${s.progress[0]} / ${s.progress[1]}…`
      : `Send ${plural(chosen.length, "email")}…`;
    el.innerHTML = `
      <div class="em-foot">
        ${msg || `<span class="em-dim">Sent from your Gmail and saved in its Sent folder.</span>`}
        <button class="btn btn-primary" data-act="confirm" title="${esc(blocked)}"
          ${s.busy || blocked || !chosen.length ? "disabled" : ""}>${label}</button>
      </div>`;
  }

  btnEmail.addEventListener("click", open);
})();
