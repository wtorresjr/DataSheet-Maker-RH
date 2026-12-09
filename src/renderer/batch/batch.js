// Batch data sheets: pick clients from Raven's local database and write one
// PDF per client to a folder. Each sheet is drawn by the builder exactly as
// clicking Build without changing anything would draw it (parameters from
// Raven, defaults where Raven has none, every program included), with the
// client's initials on the Client line.
//
// Talks to the builder only through window.RHBuilder and to the shell only
// through window.RHApp. The plan being worked on in the builder is saved
// before a batch and put back afterwards; last-plan.json is never touched.
(function () {
  "use strict";

  const api = window.rhAPI.batch;
  const btnBatch = document.getElementById("btn-batch");

  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]),
    );
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const fold = (s) => String(s || "").normalize("NFKC").toLowerCase();
  // Two animation frames: the sheet's DOM is laid out before it is printed.
  const nextPaint = () =>
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  let s = null; // dialog state while open
  let root = null;

  // ---- Open / close -----------------------------------------------------------
  async function open() {
    if (root) return;
    s = {
      clients: null, // from the store
      selected: new Set(),
      initials: {}, // clientId -> initials shown in the list
      query: "",
      showArchived: false,
      phase: "pick", // pick | running | done
      progress: null, // { i, total, label }
      cancel: false,
      folder: null,
      results: [], // { client, ok, file?, error? }
      error: "",
    };
    root = document.createElement("div");
    root.className = "bt-overlay";
    root.innerHTML = `
      <div class="bt-backdrop"></div>
      <div class="bt-card" role="dialog" aria-modal="true" aria-labelledby="bt-title">
        <div class="bt-hdr">
          <div id="bt-title" class="bt-title">Batch Data Sheets</div>
          <button class="bt-close" data-act="close" aria-label="Close">✕</button>
        </div>
        <div class="bt-body" data-part="body"></div>
        <div class="bt-foot" data-part="foot"></div>
      </div>`;
    document.body.appendChild(root);
    root.addEventListener("click", onClick);
    root.addEventListener("input", onInput);
    root.addEventListener("change", onChange);
    root.querySelector(".bt-backdrop").addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    render();

    // Just after Raven loads, its data store isn't reachable from the page
    // for a few seconds; keep trying briefly before reporting it.
    let res;
    for (let attempt = 0; attempt < 6; attempt++) {
      res = await api.clients(window.RHApp.ravenWebContentsId());
      if (!s) return;
      if (res.ok || !/isn't loaded yet/.test(res.error || "")) break;
      await new Promise((r) => setTimeout(r, 2000));
      if (!s) return;
    }
    if (!res.ok) {
      s.error = res.error;
    } else {
      s.clients = res.data;
      for (const c of s.clients) {
        s.initials[c.id] = c.initials;
        // Clients archived in Raven are listed but not picked by default.
        if (c.active) s.selected.add(c.id);
      }
    }
    render();
  }

  function close() {
    if (!root || (s && s.phase === "running")) return;
    document.removeEventListener("keydown", onKey);
    root.remove();
    root = null;
    s = null;
  }

  const onKey = (e) => {
    if (e.key === "Escape") close();
  };

  // ---- Rendering ------------------------------------------------------------
  function visibleClients() {
    const q = fold(s.query).trim();
    return (s.clients || []).filter(
      (c) =>
        (s.showArchived || c.active || s.selected.has(c.id)) &&
        (!q || fold(c.name).includes(q) || fold(s.initials[c.id]).includes(q)),
    );
  }

  function render() {
    if (!root) return;
    root.querySelector('[data-part="body"]').innerHTML =
      s.phase === "pick" ? pickBody() : runBody();
    root.querySelector('[data-part="foot"]').innerHTML = foot();
  }

  function pickBody() {
    if (s.error) return `<p class="bt-msg bt-err">${esc(s.error)}</p>`;
    if (!s.clients) return `<p class="bt-muted">Reading clients from Raven…</p>`;
    if (!s.clients.length) {
      return `<p class="bt-muted">No clients with programs were found in Raven's local data.</p>`;
    }
    const archivedCount = s.clients.filter((c) => !c.active).length;
    const rows = visibleClients()
      .map((c) => {
        const id = esc(c.id);
        const checked = s.selected.has(c.id) ? "checked" : "";
        return `
          <tr class="${checked ? "bt-on" : ""}">
            <td class="bt-check"><input type="checkbox" data-pick="${id}" ${checked} /></td>
            <td>${esc(c.name)}${c.active ? "" : ` <span class="bt-tag">archived</span>`}</td>
            <td class="bt-num">${c.programCount}</td>
            <td class="bt-ini"><input type="text" maxlength="6" data-ini="${id}"
              value="${esc(s.initials[c.id])}" placeholder="—" /></td>
          </tr>`;
      })
      .join("");
    return `
      <p class="bt-hint">
        Each sheet is built from the client's care plan in Raven, exactly as
        <b>Build Data Sheet</b> would make it without changes, with the initials below on
        the Client line. Initials are also the file name, and are remembered for email.
      </p>
      <div class="bt-tools">
        <input type="search" class="bt-search" data-act="search" placeholder="Search clients"
          value="${esc(s.query)}" />
        <button class="btn" data-act="all">Select all</button>
        <button class="btn" data-act="none">Select none</button>
        ${
          archivedCount
            ? `<label class="bt-archived"><input type="checkbox" data-act="archived"
                ${s.showArchived ? "checked" : ""} /> Show ${plural(archivedCount, "archived client")}</label>`
            : ""
        }
      </div>
      <table class="bt-table">
        <thead><tr><th></th><th>Client</th><th class="bt-num">Programs</th><th>Initials</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="4" class="bt-muted">No clients match.</td></tr>`}</tbody>
      </table>`;
  }

  function runBody() {
    const p = s.progress;
    const done = s.results.length;
    const failed = s.results.filter((r) => !r.ok);
    const head =
      s.phase === "running"
        ? `<p class="bt-progress">${esc(p ? `${p.label} ${p.i} of ${p.total}${p.name ? ` – ${p.name}` : ""}` : "Starting…")}</p>
           <div class="bt-bar"><div style="width:${p ? Math.round((100 * (p.i - 1)) / p.total) : 0}%"></div></div>`
        : `<p class="bt-msg ${failed.length ? "bt-err" : "bt-ok"}">
             ${plural(done - failed.length, "sheet")} saved${failed.length ? `, ${failed.length} failed` : ""}${
               s.cancel ? " (cancelled)" : ""
             }.</p>
           <p class="bt-muted">Folder: ${esc(s.folder)}</p>`;
    const rows = s.results
      .map(
        (r) => `
        <tr>
          <td>${esc(r.client.name)}</td>
          <td class="${r.ok ? "bt-ok" : "bt-err"}">${r.ok ? "✓ " + esc(r.file.split(/[\\/]/).pop()) : "✗ " + esc(r.error)}</td>
        </tr>`,
      )
      .join("");
    return `${head}${rows ? `<table class="bt-table"><tbody>${rows}</tbody></table>` : ""}`;
  }

  function foot() {
    if (s.phase === "running") {
      return `<span></span>
        <button class="btn" data-act="cancel" ${s.cancel ? "disabled" : ""}>
          ${s.cancel ? "Stopping after this one…" : "Cancel"}</button>`;
    }
    if (s.phase === "done") {
      return `<button class="btn" data-act="open">Open folder</button>
        <button class="btn btn-primary" data-act="close">Done</button>`;
    }
    const n = s.selected.size;
    const noInitials = [...s.selected].filter((id) => !String(s.initials[id] || "").trim()).length;
    const note = noInitials
      ? `<span class="bt-msg bt-err">${plural(noInitials, "selected client")} without initials.</span>`
      : `<span class="bt-muted">${plural(n, "client")} selected</span>`;
    return `${note}
      <button class="btn btn-primary" data-act="create" ${n && !noInitials ? "" : "disabled"}>
        Create ${n ? plural(n, "sheet") : "sheets"}…</button>`;
  }

  // ---- Events -----------------------------------------------------------------
  function onClick(e) {
    const act = e.target.closest("[data-act]");
    if (!act || !s) return;
    switch (act.dataset.act) {
      case "close":
        return close();
      case "all":
        visibleClients().forEach((c) => s.selected.add(c.id));
        return render();
      case "none":
        visibleClients().forEach((c) => s.selected.delete(c.id));
        return render();
      case "cancel":
        s.cancel = true;
        return render();
      case "open":
        return api.openFolder(s.folder);
      case "create":
        return createAll();
    }
  }

  function onInput(e) {
    if (!s) return;
    if (e.target.dataset.act === "search") {
      s.query = e.target.value;
      // Re-render only the table so the search box keeps focus.
      const pos = e.target.selectionStart;
      render();
      const box = root.querySelector(".bt-search");
      box.focus();
      box.setSelectionRange(pos, pos);
    } else if (e.target.dataset.ini) {
      s.initials[e.target.dataset.ini] = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
      root.querySelector('[data-part="foot"]').innerHTML = foot();
    }
  }

  function onChange(e) {
    if (!s) return;
    const t = e.target;
    if (t.dataset.pick) {
      if (t.checked) s.selected.add(t.dataset.pick);
      else s.selected.delete(t.dataset.pick);
      t.closest("tr").classList.toggle("bt-on", t.checked);
      root.querySelector('[data-part="foot"]').innerHTML = foot();
    } else if (t.dataset.act === "archived") {
      s.showArchived = t.checked;
      render();
    } else if (t.dataset.ini) {
      // Committed on blur/enter: remember it, for batches and for email.
      const id = t.dataset.ini;
      t.value = s.initials[id];
      const client = s.clients.find((c) => c.id === id);
      if (client && s.initials[id] && s.initials[id] !== client.initials) {
        client.initials = s.initials[id];
        api.saveInitials(id, s.initials[id]);
      }
    }
  }

  // ---- The batch --------------------------------------------------------------
  async function createAll() {
    const picked = s.clients.filter((c) => s.selected.has(c.id));
    const folderRes = await api.chooseFolder();
    if (!s) return;
    if (!folderRes.ok || !folderRes.data) {
      if (!folderRes.ok) s.error = folderRes.error;
      return render();
    }
    s.folder = folderRes.data;
    s.phase = "running";
    s.results = [];
    s.cancel = false;
    render();

    const ravenId = window.RHApp.ravenWebContentsId();
    const startView = window.RHApp.currentView();
    const snap = window.RHBuilder.snapshot();

    // 1. Read every plan first, while the Raven view is still the live one.
    const plans = [];
    for (let i = 0; i < picked.length && !s.cancel; i++) {
      const client = picked[i];
      s.progress = { label: "Reading", i: i + 1, total: picked.length, name: client.name };
      render();
      const res = await api.plan(ravenId, client.id);
      if (res.ok) plans.push({ client, payload: res.data });
      else s.results.push({ client, ok: false, error: res.error });
    }

    // 2. Draw and print each sheet. Clients sharing initials get _2, _3 …
    const used = {};
    try {
      window.RHApp.showView("builder");
      for (let i = 0; i < plans.length && !s.cancel; i++) {
        const { client, payload } = plans[i];
        const initials = s.initials[client.id];
        s.progress = { label: "Saving", i: i + 1, total: plans.length, name: client.name };
        render();
        try {
          window.RHBuilder.renderBatch({ ...payload, clientInitials: initials });
          await nextPaint();
          used[initials] = (used[initials] || 0) + 1;
          const res = await api.savePdf(s.folder, initials, used[initials]);
          s.results.push(
            res.ok ? { client, ok: true, file: res.data } : { client, ok: false, error: res.error },
          );
        } catch (err) {
          s.results.push({ client, ok: false, error: err.message });
        }
      }
    } finally {
      // Put the builder back the way it was found.
      window.RHBuilder.restore(snap);
      window.RHApp.showView(startView);
    }

    s.phase = "done";
    s.progress = null;
    // Failed reads were recorded first; list everything in the picked order.
    s.results.sort((a, b) => picked.indexOf(a.client) - picked.indexOf(b.client));
    const failed = s.results.filter((r) => !r.ok).length;
    window.RHApp.setStatus(
      `Batch: ${plural(s.results.length - failed, "sheet")} saved` +
        (failed ? `, ${failed} failed.` : "."),
      failed ? "warn" : "ok",
    );
    render();
  }

  btnBatch.addEventListener("click", open);
})();
