// The renderer's only bridge to the main process. contextIsolation is on and
// nodeIntegration off — the renderer never touches Node directly.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rhAPI", {
  // Last scraped plan, or null. Same payload shape the extension kept in
  // chrome.storage.local under "rhDataSheet".
  getPlan: () => ipcRenderer.invoke("plan:get"),

  // Forget the stored plan so the next launch starts empty.
  clearPlan: () => ipcRenderer.invoke("plan:clear"),

  // Runs the extraction against the <webview> with this webContents id.
  // -> { ok: true, payload, method: "database"|"dom" } | { ok: false, error }
  scrapePlan: (ravenWebContentsId) =>
    ipcRenderer.invoke("plan:scrape", ravenWebContentsId),

  onProgress: (callback) => {
    const handler = (_event, progress) => callback(progress);
    ipcRenderer.on("plan:progress", handler);
    return () => ipcRenderer.off("plan:progress", handler);
  },

  print: () => ipcRenderer.invoke("sheet:print"),
  savePdf: (clientId) => ipcRenderer.invoke("sheet:pdf", clientId),

  // Emailing the sheet to staff. ctx describes the sheet on screen:
  // { clientId, clientInitials, summary, sheetHtml }
  // Every call -> { ok: true, data } | { ok: false, error }
  email: {
    getState: () => ipcRenderer.invoke("email:getState"),
    saveSettings: (patch) => ipcRenderer.invoke("email:saveSettings", patch),
    saveAccount: (user, password) => ipcRenderer.invoke("email:saveAccount", user, password),
    clearAccount: () => ipcRenderer.invoke("email:clearAccount"),
    scan: (ctx) => ipcRenderer.invoke("email:scan", ctx),
    openRoster: () => ipcRenderer.invoke("email:openRoster"),
    sendTest: (ctx, key) => ipcRenderer.invoke("email:sendTest", ctx, key),
    send: (ctx, keys) => ipcRenderer.invoke("email:send", ctx, keys),
    onProgress: (callback) => {
      const handler = (_event, done, total) => callback(done, total);
      ipcRenderer.on("email:progress", handler);
      return () => ipcRenderer.off("email:progress", handler);
    },
  },

  // Batch: one sheet per client into a folder. Every call ->
  // { ok: true, data } | { ok: false, error }
  batch: {
    // -> [{ id, name, firstName, lastName, initials, programCount, active }]
    clients: (ravenWebContentsId) => ipcRenderer.invoke("batch:clients", ravenWebContentsId),
    // -> the same payload a single-sheet extraction returns, plus clientName
    plan: (ravenWebContentsId, clientId) =>
      ipcRenderer.invoke("batch:plan", ravenWebContentsId, clientId),
    saveInitials: (clientId, initials) => ipcRenderer.invoke("batch:saveInitials", clientId, initials),
    // -> folder path, or null if cancelled
    chooseFolder: () => ipcRenderer.invoke("batch:chooseFolder"),
    // Prints the sheet on screen to the folder -> the file's path
    savePdf: (folder, initials, copy) => ipcRenderer.invoke("batch:savePdf", folder, initials, copy),
    openFolder: (folder) => ipcRenderer.invoke("batch:openFolder", folder),
  },
});
