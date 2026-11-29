'use strict';
// Device Plugin Census: each device writes <data folder>/<device>.md listing its
// plugins (one note per device, so devices never edit the same file through Sync).
// A dashboard note (Dataview) compares the devices. Optionally moves the config
// folder to .obsidian-<device>.
const { Plugin, PluginSettingTab, Setting, Notice, Platform, TFile, TFolder, Modal, SuggestModal, requestUrl, normalizePath, apiVersion } = require('obsidian');

const DEFAULT_FOLDER = 'Device Plugin Census';
const DEFAULT_DASHBOARD = 'Device Plugin Census.md';
const DEFAULT_REMOVED = 'Removed Plugins.md';
const STALE_HOURS = 6;
const PREFIX = 'device-plugin-census:';
const OLD_PREFIX = 'device-census:';               // keys from 1.x, read once
const NAME_KEY = 'device-name';                    // per device, never synced
const REPOS_KEY = 'repos';                         // 2.5 and older: id -> url only; dropped on first fetch
const CATALOG_KEY = 'catalog';                     // community list: id -> [repo, name, author]
const SETTINGS_DECLINED_KEY = 'settings-declined'; // per device: {plugin id: '1'} = don't sync that plugin's settings here
const SETTINGS_SYNCED_KEY = 'settings-synced';     // per device: {plugin id: saved stamp of the push last applied here}
const LOCAL_ACK_KEY = 'settings-local-ack';      // per device: {plugin id: saved stamp} = 'leave my local change for now' for that push
const ISSUES_URL = 'https://github.com/nowell-morris/obsidian-device-plugin-census/issues';
const HISTORY_SUB = 'History';                     // under the shared folder: every push, per plugin
const SHARED_SUB = 'Shared settings';              // under the data folder: one note per shared plugin
// Words that mark a setting as a secret; such keys are never written to a shared note.
const SECRET_WORDS = new Set(['key', 'apikey', 'token', 'secret', 'password', 'passwd', 'pass', 'auth', 'authorization', 'cookie', 'credential', 'credentials', 'session', 'bearer', 'jwt']);
const OLD_DIR_KEY = 'old-config-dir';              // per device: folder we moved away from
const SETUP_KEY = 'setup-done';                    // per device: user confirmed name and folder
const DECLINED_KEY = 'declined-wanted';            // per device: want_everywhere ids the user said no to
const NAME_FILES = ['device-plugin-census-name.txt', 'device-census-name.txt'];
const REPOS_URL = 'https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json';
const REPOS_MAX_AGE = 7 * 24 * 3600 * 1000;

const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
const cell = s => String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

function summarize(desc) {
  if (!desc) return '';
  // First sentence. No lookbehind: older iOS (before 16.4) can't parse it.
  let s = String(desc).replace(/\s+/g, ' ').trim();
  const first = s.match(/^.*?[.!?](?= )/);
  s = (first ? first[0] : s).replace(/[.!]$/, '');
  const w = s.split(' ');
  return w.length > 10 ? w.slice(0, 10).join(' ') + '…' : s;
}

const isMobilePlatform = p => /^(android|ipad|iphone)/.test(String(p || ''));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function platformName() {
  if (Platform.isAndroidApp) return Platform.isTablet ? 'android-tablet' : 'android-phone';
  if (Platform.isIosApp) return Platform.isTablet ? 'ipad' : 'iphone';
  if (Platform.isMacOS) return 'macos';
  if (Platform.isWin) return 'windows';
  if (Platform.isLinux) return 'linux';
  return 'unknown';
}

// Dashboard note created by the "Create dashboard note" command. The queries ask
// the plugin for its data folder, so changing the folder later needs no edits here.
const dashboardText = removedLink => `---
tags:
  - device-plugin-census
census_dashboard: true
want_everywhere: []
---
# Device Plugin Census

Every Obsidian plugin on every device. Each device running **Device Plugin Census** keeps its own note in the data folder; these tables (Dataview) compare them. Needs the **Dataview** plugin with JavaScript queries enabled.

✅ enabled · ⏸ installed but off · — not installed · ✖ declined on that device · 🖥 desktop only (n/a on phones and tablets) · ⚠ unknown plugin ID · ≠ settings differ from the shared copy

Plugins removed from a device, and why: [[${removedLink}]]

## Devices

\`\`\`dataviewjs
const folder = app.plugins.plugins["device-plugin-census"]?.dataFolder?.() ?? "${DEFAULT_FOLDER}";
const devs = dv.pages(\`"\${folder}"\`).where(p => p.device && p.census_version).sort(p => p.device);
const ago = t => { if (!t) return ""; const h = (Date.now() - new Date(String(t)).getTime()) / 36e5;
  return h < 1 ? "< 1 h ago" : h < 48 ? Math.round(h) + " h ago" : Math.round(h / 24) + " days ago"; };
const vnum = v => String(v || "0").split(".").map(Number).reduce((a, x) => a * 1000 + (x || 0), 0);
const newest = devs.array().reduce((m, p) => vnum(p.census_version) > vnum(m) ? String(p.census_version) : m, "0");
dv.table(["Device", "Platform", "Config folder", "Obsidian", "Census", "Last seen", "Enabled", "Installed"],
  devs.map(p => [p.file.link, p.platform, "\`" + p.config_dir + "\`", p.obsidian_api,
    p.census_version + (vnum(p.census_version) < vnum(newest) ? " ⚠ update in BRAT" : ""), ago(p.last_seen), p.enabled_count, p.installed_count]));
if (!devs.length) dv.paragraph("_No devices have reported yet._");
\`\`\`

## Wanted on every device

Each device offers to install or enable the plugins listed here that it lacks (nothing is installed without you); one you decline there shows as ✖ and isn't asked about again. **Add plugin…** searches the community list by name; ☆ beside a plugin in *Every plugin* below also adds it (★ means wanted), and ✕ here takes it off. The list is stored as plugin ids in this note's \`want_everywhere\` property; an id that matches no plugin shows ⚠.

\`\`\`dataviewjs
const folder = app.plugins.plugins["device-plugin-census"]?.dataFolder?.() ?? "${DEFAULT_FOLDER}";
const devs = dv.pages(\`"\${folder}"\`).where(p => p.device && p.census_version).sort(p => p.device);
const want = dv.current().want_everywhere || [];
const cp = app.plugins.plugins["device-plugin-census"];
const dashFile = app.vault.getAbstractFileByPath(dv.current().file.path);
// Through the plugin when it's running (it also pushes the plugin's settings when starring); else edit the list here.
const setWant = (id, on) => app.plugins.plugins["device-plugin-census"]?.setWanted ? app.plugins.plugins["device-plugin-census"].setWanted(id, on)
  : app.fileManager.processFrontMatter(dashFile, fm => {
  const w = Array.isArray(fm.want_everywhere) ? fm.want_everywhere.map(String) : [];
  fm.want_everywhere = on ? (w.includes(id) ? w : [...w, id]) : w.filter(x => x !== id); });
const btn = (text, title, fn) => { const b = document.createElement("button"); b.textContent = text; b.title = title;
  b.onclick = e => { e.preventDefault(); e.stopPropagation(); fn(); }; return b; };
const mobile = d => /^(android|ipad|iphone)/.test(String(d.platform || ""));
if (cp?.openWantPicker) dv.container.appendChild(btn("Add plugin…", "Search plugins by name", () => cp.openWantPicker()));
if (!want.length) dv.paragraph("_Nothing listed yet._");
else dv.table(["Plugin", ...devs.map(d => d.device), "Not enabled on", ""], want.map(id => {
  const any = devs.flatMap(d => d.plugins || []).find(p => p.id === id);
  const desk = !!(any && any.desktop_only);
  const st = devs.map(d => { const x = (d.plugins || []).find(p => p.id === id);
    if (x && x.enabled) return "✅";
    if ((d.declined_wanted || []).includes(id)) return "✖";
    return x ? "⏸" : (desk && mobile(d) ? "n/a" : "—"); });
  const missing = devs.filter((d, i) => !["✅", "n/a", "✖"].includes(st[i])).map(d => d.device);
  const bad = !any && cp?.isUnknownId?.(id);
  const name = bad ? \`⚠ \${id} (unknown plugin ID: no such plugin)\` : (any ? any.name : (cp?.nameOf?.(id) || id));
  return [name + (desk ? " 🖥" : ""), ...st, missing.length ? missing.join(", ") : "everywhere ✓",
    btn("✕", "Remove from want_everywhere", () => setWant(id, false))];
}));
\`\`\`

## Shared plugin settings

Push a plugin's settings from one device (Device Plugin Census settings → *Shared plugin settings*, or star a plugin here from a device that has it), and every device with that plugin applies them on its next check. Changes made on one device stay until the next push; every push is kept in a history. Keys that look like passwords, tokens or API keys are never shared. ✅ same · ✎ changed on that device since the last push · ≠ new push not applied yet · ✖ keeps its own settings (not synced) · — not installed

\`\`\`dataviewjs
const folder = app.plugins.plugins["device-plugin-census"]?.dataFolder?.() ?? "${DEFAULT_FOLDER}";
const devs = dv.pages(\`"\${folder}"\`).where(p => p.device && p.census_version).sort(p => p.device);
const shared = dv.pages(\`"\${folder}"\`).where(p => p.census_shared_settings && p.plugin).sort(p => p.plugin_name);
const mark = { same: "✅", local: "✎", different: "≠", declined: "✖" };
if (!shared.length) dv.paragraph("_Nothing shared yet._");
else dv.table(["Settings", "Pushed from", "Pushed", ...devs.map(d => d.device)], shared.map(s => [s.file.link, s.from_device, String(s.saved || "").slice(0, 10),
  ...devs.map(d => mark[(d.settings_status || {})[s.plugin]] || "—")]));
\`\`\`

## Every plugin

\`\`\`dataviewjs
const folder = app.plugins.plugins["device-plugin-census"]?.dataFolder?.() ?? "${DEFAULT_FOLDER}";
const devs = dv.pages(\`"\${folder}"\`).where(p => p.device && p.census_version).sort(p => p.device);
const names = devs.map(d => d.device).array();
const mob = new Set(devs.filter(d => /^(android|ipad|iphone)/.test(String(d.platform || ""))).map(d => d.device).array());
const all = new Map();
const wanted = new Set((dv.current().want_everywhere || []).map(String));
const dashFile = app.vault.getAbstractFileByPath(dv.current().file.path);
// Through the plugin when it's running (it also pushes the plugin's settings when starring); else edit the list here.
const setWant = (id, on) => app.plugins.plugins["device-plugin-census"]?.setWanted ? app.plugins.plugins["device-plugin-census"].setWanted(id, on)
  : app.fileManager.processFrontMatter(dashFile, fm => {
  const w = Array.isArray(fm.want_everywhere) ? fm.want_everywhere.map(String) : [];
  fm.want_everywhere = on ? (w.includes(id) ? w : [...w, id]) : w.filter(x => x !== id); });
const btn = (text, title, fn) => { const b = document.createElement("button"); b.textContent = text; b.title = title;
  b.onclick = e => { e.preventDefault(); e.stopPropagation(); fn(); }; return b; };
for (const d of devs) for (const p of (d.plugins || [])) {
  const e = all.get(p.id) || { id: p.id, name: p.name, summary: p.summary, url: p.url, desk: false, st: {} };
  if (!e.url && p.url) e.url = p.url;
  if (!e.summary && p.summary) e.summary = p.summary;
  if (p.desktop_only) e.desk = true;
  e.st[d.device] = p.enabled ? "✅" : "⏸";
  all.set(p.id, e);
}
const link = u => !u ? "" : u.includes("github.com/") ? \`[\${u.replace(/^https:\\/\\/github\\.com\\//, "")}](\${u})\` : \`[site](\${u})\`;
const rows = [...all.values()].sort((a, b) => a.name.localeCompare(b.name)).map(e => {
  const can = names.filter(n => !(e.desk && mob.has(n)));
  const w = wanted.has(e.id);
  return [btn(w ? "★" : "☆", w ? "Wanted everywhere: press to remove" : "Press to want it on every device", () => setWant(e.id, !w)),
    e.name + (e.desk ? " 🖥" : ""), link(e.url), e.summary || "",
    ...names.map(n => e.st[n] || (e.desk && mob.has(n) ? "n/a" : "—")),
    \`\${can.filter(n => e.st[n] === "✅").length}/\${can.length}\`];
});
dv.paragraph(\`**\${rows.length} plugins across \${names.length} devices**\`);
dv.table(["★", "Plugin", "GitHub", "What it does", ...names, "On"], rows);
\`\`\`

## Adding a device

1. Install **BRAT** from Community plugins, then BRAT → *Add beta plugin* → \`nowell-morris/obsidian-device-plugin-census\`.
2. Enable **Device Plugin Census** and set the device name in its settings (phones and tablets need this once).
3. Optional: **Move and restart** in its settings gives the device its own config folder, \`.obsidian-<device name>\`. The old folder is kept; read **Please read first** there before deleting it yourself.

The device shows up here within about 15 seconds of Obsidian starting.
`;

// History of plugins removed from a device. Devices only ever append rows to the
// table, so the last column is yours to fill in and is never overwritten.
const REMOVED_HEADER = '| Plugin | GitHub | What it does | Device | Last version | Removed | Why I removed it |\n|---|---|---|---|---|---|---|';
const removedText = dashLink => `---
tags:
  - device-plugin-census
census_removed_log: true
---
# Removed Plugins

Plugins that were uninstalled from a device. Each device running **Device Plugin Census** adds a row here when a plugin disappears from its plugin list. Fill in *Why I removed it* whenever you like; rows are never rewritten. Back to [[${dashLink}]].

${REMOVED_HEADER}
`;
const ghLink = u => !u ? '' : u.includes('github.com/') ? `[${u.replace(/^https:\/\/github\.com\//, '')}](${u})` : `[site](${u})`;

// "apiKey" -> ["api", "key"]; "useKeyupEvents" -> ["use", "keyup", "events"] (not a secret).
// Rows with several buttons wrap instead of running off narrow screens.
const wrapButtons = st => { const c = st.controlEl; c.style.flexWrap = 'wrap'; c.style.justifyContent = 'flex-end'; c.style.gap = '6px'; return st; };
const keyWords = k => String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const isSecretKey = k => { const w = keyWords(k); return w.some(x => SECRET_WORDS.has(x)) || SECRET_WORDS.has(w.join('')); };
// Copy of a plugin's settings without secret-looking keys (at any depth); also returns their paths.
function stripSecrets(v, path = '', removed = []) {
  if (Array.isArray(v)) return { clean: v.map((x, i) => stripSecrets(x, `${path}[${i}]`, removed).clean), removed };
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const p = path ? `${path}.${k}` : k;
      if (isSecretKey(k)) { removed.push(p); continue; }
      out[k] = stripSecrets(x, p, removed).clean;
    }
    return { clean: out, removed };
  }
  return { clean: v, removed };
}
// Shared settings only set the keys they contain; other local keys are kept.
const settingsDiffer = (local, shared) => Object.keys(shared || {}).some(k => JSON.stringify((local || {})[k]) !== JSON.stringify(shared[k]));
const sharedNoteText = (id, name, device, saved, data, removed, historyLink) => `---
census_shared_settings: true
plugin: ${JSON.stringify(id)}
plugin_name: ${JSON.stringify(name)}
from_device: ${JSON.stringify(device)}
saved: ${saved}
tags:
  - device-plugin-census
---
# Settings for ${name}

Pushed from **${device}** by Device Plugin Census. Every device with ${name} installed applies these settings on its next check (when Obsidian starts, every 15 minutes, or *Check now*), backing up its own copy first; keys not listed here are kept. A device only overwrites its settings when there's a new push, so changes made on one device stay until the next push. To push new settings, change them on any device and press *Push from here* in Device Plugin Census settings. Every push is kept in [[${historyLink}|the history]], where an earlier version can be pushed again. Delete this note to stop sharing.
${removed.length ? `\nLeft out because they look like secrets: ${removed.map(r => '`' + r + '`').join(', ')}\n` : ''}
\`\`\`json
${JSON.stringify(data, null, 2)}
\`\`\`
`;
const historyText = (id, name) => `---
census_settings_history: ${JSON.stringify(id)}
tags:
  - device-plugin-census
---
# Settings history for ${name}

Every push of ${name}'s shared settings, oldest first, added by Device Plugin Census. To use an earlier version on every device again, open Device Plugin Census settings → *Shared plugin settings* → *History…*
`;

module.exports = class DevicePluginCensus extends Plugin {
  async onload() {
    this.settings = Object.assign({}, await this.loadData());   // only what the user set
    this.fileName = '';
    this.wantedShown = new Set();   // plugins and settings already offered in this session
    this.loadCatalog();
    for (const f of NAME_FILES) {
      try { this.fileName = slug((await this.app.vault.adapter.read(normalizePath(this.app.vault.configDir + '/' + f))).trim()); }
      catch (e) { /* no file */ }
      if (this.fileName) break;
    }
    this.addSettingTab(new CensusSettings(this.app, this));
    this.addCommand({ id: 'update-now', name: 'Check now (report this device, offer wanted plugins, apply pushed settings)', callback: () => this.run(true) });
    this.addCommand({ id: 'check-wanted', name: 'Check wanted plugins (want_everywhere) on this device', callback: () => this.checkWanted(true) });
    this.addCommand({ id: 'toggle-wanted', name: 'Add or remove a plugin on the want_everywhere list', callback: () => this.openWantPicker() });
    this.addCommand({ id: 'share-settings', name: "Push a plugin's settings from this device to every device", callback: () => new SharePickModal(this.app, this).open() });
    this.addCommand({ id: 'create-dashboard', name: 'Create dashboard note', callback: () => this.createDashboard() });
    this.addCommand({ id: 'move-config-folder', name: 'Move config folder to .obsidian-<device name> and restart', callback: () => this.moveConfig() });
    this.addCommand({ id: 'config-folder-info', name: 'About config folders: moving, syncing and deleting the old one', callback: () => new ConfigFolderModal(this.app, this).open() });
    this.app.workspace.onLayoutReady(() => {
      // Give other plugins time to finish loading before reading the enabled list.
      window.setTimeout(() => this.run(false), 15000);
      this.registerInterval(window.setInterval(() => this.run(false), 15 * 60 * 1000));
    });
  }

  // Per-device storage, with a one-time read of the 1.x key names.
  local(key) {
    const v = this.app.loadLocalStorage(PREFIX + key);
    if (v !== null && v !== undefined) return v;
    const old = this.app.loadLocalStorage(OLD_PREFIX + key);
    return old === undefined ? null : old;
  }
  setLocal(key, v) { this.app.saveLocalStorage(PREFIX + key, v); }

  // Data folder: the user's setting; else wherever other devices already write
  // (so a new device joins them without being told); else the default.
  dataFolder() {
    if (this.settings.folder) return normalizePath(this.settings.folder);
    const found = this.app.vault.getMarkdownFiles().find(f => {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      return fm && fm.census_version && fm.device && Array.isArray(fm.plugins);
    });
    return found && found.parent ? found.parent.path : DEFAULT_FOLDER;
  }
  dashboardPath() {
    let p = (this.settings.dashboard || DEFAULT_DASHBOARD).trim();
    if (!p.endsWith('.md')) p += '.md';
    return normalizePath(p);
  }
  removedPath() {
    let p = (this.settings.removed || '').trim();
    if (!p) { const dir = this.dashboardPath().split('/').slice(0, -1).join('/'); p = (dir ? dir + '/' : '') + DEFAULT_REMOVED; }
    if (!p.endsWith('.md')) p += '.md';
    return normalizePath(p);
  }
  // Found by its census_removed_log property, wherever it was moved.
  findRemovedNote() {
    const f = this.app.vault.getAbstractFileByPath(this.removedPath());
    if (f instanceof TFile) return f;
    return this.app.vault.getMarkdownFiles().find(x => this.app.metadataCache.getFileCache(x)?.frontmatter?.census_removed_log) || null;
  }
  findDashboard() {
    const f = this.app.vault.getAbstractFileByPath(this.dashboardPath());
    if (f instanceof TFile) return f;
    return this.app.vault.getMarkdownFiles().find(x => this.app.metadataCache.getFileCache(x)?.frontmatter?.census_dashboard) || null;
  }
  linkTo(path) { return path.replace(/\.md$/, ''); }

  async logRemoved(device, gone) {
    let file = this.findRemovedNote();
    if (!file) {
      const path = this.removedPath(), dir = path.split('/').slice(0, -1).join('/');
      if (dir) await this.ensureFolder(dir);
      const dash = this.findDashboard();
      file = await this.app.vault.create(path, removedText(this.linkTo(dash ? dash.path : this.dashboardPath())));
    }
    const rows = gone.map(p => `| ${cell(p.name || p.id)}${p.desktop_only ? ' 🖥' : ''} | ${ghLink(p.url)} | ${cell(p.summary)} | ${cell(device)} | ${cell(p.version)} | ${today()} |  |`);
    await this.app.vault.process(file, text => {
      const lines = text.replace(/\n+$/, '').split('\n');
      let last = -1;
      for (let i = 0; i < lines.length; i++) if (/^\|/.test(lines[i])) last = i;
      if (last < 0) return lines.join('\n') + '\n\n' + REMOVED_HEADER + '\n' + rows.join('\n') + '\n';
      lines.splice(last + 1, 0, ...rows);
      return lines.join('\n') + '\n';
    });
    new Notice(`Device Plugin Census: logged ${gone.length} removed plugin${gone.length > 1 ? 's' : ''} in ${file.path}`, 8000);
  }

  async saveSetting(key, value) {
    if (value) this.settings[key] = value; else delete this.settings[key];
    await this.saveData(this.settings);
  }

  defaultName() {
    const m = this.app.vault.configDir.match(/^\.obsidian-(.+)$/);
    if (m) return slug(m[1]);
    if (this.fileName) return this.fileName;
    if (Platform.isDesktopApp) {
      try { const h = slug(require('os').hostname().split('.')[0]); if (h) return h; } catch (e) { /* ignore */ }
    }
    const s = this.syncNames();
    return s.set || s.auto || '';
  }
  // Obsidian Sync's "Device name" setting (and its default, e.g. the phone model).
  syncNames() {
    try {
      const inst = this.app.internalPlugins?.getPluginById?.('sync')?.instance;
      if (!inst) return {};
      let auto = '';
      try { auto = slug(inst.getDefaultDeviceName?.()); } catch (e) { /* ignore */ }
      return { set: slug(inst.deviceName), auto };
    } catch (e) { return {}; }
  }
  syncEnabled() {
    try { return !!this.app.internalPlugins?.getPluginById?.('sync')?.enabled; } catch (e) { return false; }
  }

  // Everything the vault already holds from other devices.
  survey() {
    const notes = [], dashboards = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm) continue;
      if (fm.census_dashboard) dashboards.push(f.path);
      if (fm.census_version && fm.device && Array.isArray(fm.plugins))
        notes.push({ device: String(fm.device), platform: fm.platform || '', last: fm.last_seen || '', folder: f.parent ? f.parent.path : '', path: f.path });
    }
    notes.sort((a, b) => a.device.localeCompare(b.device));
    const folders = [...new Set(notes.map(n => n.folder))];
    return { notes, dashboards, folders };
  }
  // A device counts as set up once it confirmed, or once its own note exists.
  isSetUp() {
    if (this.local(SETUP_KEY)) return true;
    const n = this.deviceName();
    return !!(n && this.app.vault.getAbstractFileByPath(normalizePath(`${this.dataFolder()}/${n}.md`)));
  }
  openSetup() { new SetupModal(this.app, this).open(); }
  deviceName() { return slug(this.local(NAME_KEY)) || this.defaultName(); }
  setDeviceName(v) { this.setLocal(NAME_KEY, slug(v) || null); }
  targetConfigDir() { const n = this.deviceName(); return n ? '.obsidian-' + n : ''; }

  async ensureFolder(path) {
    const parts = normalizePath(path).split('/');
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join('/');
      if (p && !this.app.vault.getAbstractFileByPath(p)) {
        try { await this.app.vault.createFolder(p); } catch (e) { /* exists */ }
      }
    }
  }

  // The dashboard is recognised by its census_dashboard property, wherever it is,
  // so renaming or moving it never leads to a second one.
  dashboardExists() {
    if (this.app.vault.getAbstractFileByPath(this.dashboardPath())) return true;
    return this.app.vault.getMarkdownFiles().some(f => this.app.metadataCache.getFileCache(f)?.frontmatter?.census_dashboard);
  }

  async autoDashboard(firstRun) {
    if (this.settings.autoDashboard === false || this.dashboardExists()) return;
    // Other devices already report: on this start, give Sync time to bring in their
    // dashboard before making one (the next check is 15 minutes later).
    const me = this.deviceName();
    const others = this.app.vault.getMarkdownFiles().some(f => {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      return fm && fm.census_version && fm.device && fm.device !== me;
    });
    if (firstRun && others) return;
    await this.createDashboard(false);
  }

  async createDashboard(open = true) {
    const path = this.dashboardPath();
    if (this.app.vault.getAbstractFileByPath(path)) {
      new Notice(`Device Plugin Census: ${path} already exists, so it was left alone. Rename or delete it to create a fresh one.`, 12000);
      return;
    }
    const dir = path.split('/').slice(0, -1).join('/');
    if (dir) await this.ensureFolder(dir);
    const rem = this.findRemovedNote();
    const file = await this.app.vault.create(path, dashboardText(this.linkTo(rem ? rem.path : this.removedPath())));
    if (!open) { new Notice(`Device Plugin Census: created the dashboard: ${path}`, 8000); return; }
    await this.app.workspace.getLeaf(true).openFile(file);
    if (!this.app.plugins.enabledPlugins.has('dataview')) {
      new Notice('Device Plugin Census: the dashboard needs the Dataview plugin, with JavaScript queries turned on.', 12000);
    }
  }

  async copyDir(src, dst) {
    const a = this.app.vault.adapter;
    if (!(await a.exists(dst))) await a.mkdir(dst);
    const { files, folders } = await a.list(src);
    for (const f of files) await a.writeBinary(dst + '/' + f.split('/').pop(), await a.readBinary(f));
    for (const d of folders) await this.copyDir(d, dst + '/' + d.split('/').pop());
  }

  // Copy the current config folder to .obsidian-<device>, point Obsidian at it
  // (the same setting as Settings > Files and links > Override config folder), restart.
  async moveConfig() {
    const a = this.app.vault.adapter, cur = this.app.vault.configDir, target = this.targetConfigDir();
    if (!target) { new Notice('Device Plugin Census: set a device name first (in its settings).', 10000); return; }
    if (cur === target) { new Notice(`Device Plugin Census: already using ${target}`); return; }
    if (await a.exists(target)) { new Notice(`Device Plugin Census: ${target} already exists, so nothing was copied. Delete it or choose another device name.`, 15000); return; }
    new Notice(`Device Plugin Census: copying ${cur} to ${target}…`, 8000);
    try { await this.copyDir(cur, target); }
    catch (e) { new Notice('Device Plugin Census: copy failed, nothing was switched. ' + e, 15000); return; }
    this.setLocal(OLD_DIR_KEY, cur);
    window.localStorage.setItem(this.app.appId + '-config', target);
    new Notice(`Device Plugin Census: restarting. The old config folder is kept until you delete it. Now using: ${target}`, 8000);
    window.setTimeout(() => window.location.reload(), 2500);
  }

  // The old config folder after a move (this device only); the census never deletes it.
  oldConfigDir() { const o = this.local(OLD_DIR_KEY); return o && o !== this.app.vault.configDir ? o : ''; }
  vaultPath() { try { return this.app.vault.adapter.getBasePath?.() || ''; } catch (e) { return ''; } }

  // ---- Community plugin list (cached on this device, refreshed weekly) ----
  loadCatalog() {
    try { const c = JSON.parse(this.local(CATALOG_KEY) || 'null'); if (c && c.l) this.catalog = c; } catch (e) { /* none */ }
  }
  async refreshCatalog() {
    if (!this.catalog) this.loadCatalog();
    if (this.catalog && Date.now() - this.catalog.t < REPOS_MAX_AGE) return this.catalog.l;
    try {
      const list = (await requestUrl({ url: REPOS_URL })).json;
      const l = {};
      for (const p of list) if (p.id && p.repo) l[p.id] = [p.repo, p.name || p.id, p.author || ''];
      this.catalog = { t: Date.now(), l };
      this.setLocal(CATALOG_KEY, JSON.stringify(this.catalog));
      this.setLocal(REPOS_KEY, null);
    } catch (e) { /* offline: keep the old list, or none */ }
    return this.catalog ? this.catalog.l : {};
  }
  async repoMap() {
    const l = await this.refreshCatalog(), m = {};
    for (const id in l) m[id] = 'https://github.com/' + l[id][0];
    return m;
  }
  // For the dashboard (synchronous): a plugin's entry in the community list, or null.
  catalogInfo(id) {
    const e = this.catalog && this.catalog.l[id];
    return e ? { id, name: e[1], author: e[2], url: 'https://github.com/' + e[0] } : null;
  }
  // What the device notes say about each plugin id (name, summary, url, desktop-only).
  reported() {
    const known = {};
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm || !fm.census_version || !Array.isArray(fm.plugins)) continue;
      for (const p of fm.plugins) if (p && p.id) {
        const k = known[p.id] || (known[p.id] = {});
        for (const key of ['name', 'summary', 'url']) if (!k[key] && p[key]) k[key] = p[key];
        if (p.desktop_only) k.desktop_only = true;
      }
    }
    return known;
  }
  // True when an id is in neither the community list nor any device's plugins: almost
  // always a typo. Unknown (false) until the community list has been downloaded once.
  isUnknownId(id, known) {
    if (!this.catalog || this.catalog.l[id] || (this.app.plugins.manifests || {})[id]) return false;
    return !(known || this.reported())[id];
  }
  // Display name for the dashboard: installed here, else community list, else the id.
  nameOf(id) {
    const m = (this.app.plugins.manifests || {})[id];
    return (m && m.name) || (this.catalogInfo(id) || {}).name || '';
  }
  async openWantPicker() {
    await this.refreshCatalog();
    new WantPickModal(this.app, this).open();
  }

  async bratRepos() {
    // BRAT (beta) plugins aren't in the community list; BRAT keeps "owner/repo" entries.
    const out = {};
    try {
      const raw = await this.app.vault.adapter.read(normalizePath(this.app.vault.configDir + '/plugins/obsidian42-brat/data.json'));
      for (const r of (JSON.parse(raw).pluginList || [])) out[String(r).split('/').pop()] = 'https://github.com/' + r;
    } catch (e) { /* BRAT not installed */ }
    return out;
  }

  // ---- Wanted plugins: the dashboard's want_everywhere list ----
  wantedList() {
    const d = this.findDashboard();
    const w = d && this.app.metadataCache.getFileCache(d)?.frontmatter?.want_everywhere;
    return Array.isArray(w) ? [...new Set(w.map(x => String(x == null ? '' : x).trim()).filter(Boolean))] : [];
  }
  declined() {
    try { const v = JSON.parse(this.local(DECLINED_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  setDeclined(list) { list = [...new Set(list)].sort(); this.setLocal(DECLINED_KEY, list.length ? JSON.stringify(list) : null); }
  isWanted(id) { return this.wantedList().includes(id); }
  // Adds or removes an id in the dashboard's want_everywhere property.
  async setWanted(id, on) {
    const d = this.findDashboard();
    if (!d) { new Notice('Device Plugin Census: there is no dashboard note yet; create it first.', 8000); return false; }
    await this.app.fileManager.processFrontMatter(d, fm => {
      const w = Array.isArray(fm.want_everywhere) ? fm.want_everywhere.map(x => String(x)) : [];
      fm.want_everywhere = on ? (w.includes(id) ? w : [...w, id]) : w.filter(x => x !== id);
    });
    await new Promise(r => window.setTimeout(r, 300));   // let the metadata cache catch up before redraws
    if (on && id !== this.manifest.id && (this.app.plugins.manifests || {})[id] && !this.sharedNotes().some(s => s.id === id)) {
      if (await this.shareSettings(id, { quiet: true, noRun: true }))
        new Notice(`Device Plugin Census: ${this.nameOf(id) || id} is wanted everywhere, and its settings on ${this.deviceName()} are now the shared copy. Other devices apply them on their next check.`, 10000);
    }
    return true;
  }
  async decline(id) { this.setDeclined([...this.declined(), id]); await this.run(false); }
  async undecline(id) { this.setDeclined(this.declined().filter(x => x !== id)); this.wantedShown.delete(id); await this.run(false); }

  // Each wanted id with its state here, plus name/url/desktop-only from other devices' notes.
  async wantedStatus() {
    const want = this.wantedList();
    if (!want.length) return [];
    const pm = this.app.plugins, en = pm.enabledPlugins || new Set(), dec = new Set(this.declined());
    const known = this.reported();
    const repos = await this.repoMap();
    return want.map(id => {
      const m = (pm.manifests || {})[id], k = known[id] || {}, c = this.catalogInfo(id) || {};
      const desk = m ? !!m.isDesktopOnly : !!k.desktop_only;
      return {
        id, name: (m && m.name) || k.name || c.name || id, summary: k.summary || (m ? summarize(m.description) : ''),
        installed: !!m, enabled: en.has(id), declined: dec.has(id), na: Platform.isMobile && desk,
        community: !!repos[id], url: repos[id] || k.url || '', unknown: this.isUnknownId(id, known),
      };
    });
  }
  // Unknown ids aren't offered (they can't be installed); settings shows them with a fix.
  async pendingWanted() { return (await this.wantedStatus()).filter(w => !w.enabled && !w.na && !w.declined && !w.unknown); }

  // ---- Shared plugin settings: <data folder>/Shared settings/<plugin id>.md ----
  sharedFolder() { return normalizePath(`${this.dataFolder()}/${SHARED_SUB}`); }
  sharedNotes() {
    const out = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (fm && fm.census_shared_settings && fm.plugin) out.push({ file: f, id: String(fm.plugin), name: String(fm.plugin_name || fm.plugin), from: String(fm.from_device || ''), saved: String(fm.saved || '') });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  async readShared(file) {
    const m = (await this.app.vault.cachedRead(file)).match(/```json\n([\s\S]*?)\n```/);
    try { const v = m && JSON.parse(m[1]); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (e) { return null; }
  }
  pluginDataPath(id) {
    const m = (this.app.plugins.manifests || {})[id];
    return normalizePath(`${(m && m.dir) || this.app.vault.configDir + '/plugins/' + id}/data.json`);
  }
  async readLocalData(id) {
    try { return JSON.parse(await this.app.vault.adapter.read(this.pluginDataPath(id))); } catch (e) { return null; }
  }
  // Per-device maps in local storage (never synced).
  localMap(key) { try { const v = JSON.parse(this.local(key) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; } }
  setLocalMap(key, id, val) {
    const d = this.localMap(key);
    if (val) d[id] = val; else delete d[id];
    this.setLocal(key, Object.keys(d).length ? JSON.stringify(d) : null);
  }
  optedOut(id) { return !!this.localMap(SETTINGS_DECLINED_KEY)[id]; }
  setOptOut(id, on) { this.setLocalMap(SETTINGS_DECLINED_KEY, id, on ? '1' : null); }
  syncedStamp(id) { return String(this.localMap(SETTINGS_SYNCED_KEY)[id] || ''); }
  setSynced(id, saved) { this.setLocalMap(SETTINGS_SYNCED_KEY, id, saved || null); }
  autoApply() { return this.settings.autoApplySettings !== false; }

  // ---- Settings history: <shared folder>/History/<plugin id> history.md, one section per push ----
  historyPath(id) { return normalizePath(`${this.sharedFolder()}/${HISTORY_SUB}/${id} history.md`); }
  async appendHistory(id, name, device, saved, data, note) {
    const path = this.historyPath(id);
    const entry = `\n## ${saved} · from ${device}${note ? ' · ' + note : ''}\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`\n`;
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) await this.app.vault.append(f, entry);
    else { await this.ensureFolder(path.split('/').slice(0, -1).join('/')); await this.app.vault.create(path, historyText(id, name) + entry); }
  }
  // Newest first: [{ saved, from, note, data }]
  async readHistory(id) {
    const f = this.app.vault.getAbstractFileByPath(this.historyPath(id));
    if (!(f instanceof TFile)) return [];
    const out = [], re = /^## (\S+) · from ([^·\n]+?)(?: · ([^\n]+))?\n\n```json\n([\s\S]*?)\n```/gm;
    const text = await this.app.vault.cachedRead(f);
    let m;
    while ((m = re.exec(text))) { try { out.push({ saved: m[1], from: m[2].trim(), note: m[3] || '', data: JSON.parse(m[4]) }); } catch (e) { /* skip a damaged entry */ } }
    return out.reverse();
  }

  // Makes data the shared copy for every device (and records it in the history).
  async writeShared(id, name, data, removed, note) {
    const saved = new Date().toISOString().replace(/\.\d+Z$/, 'Z'), device = this.deviceName();
    const text = sharedNoteText(id, name, device, saved, data, removed, this.linkTo(this.historyPath(id)));
    const existing = this.sharedNotes().find(s => s.id === id);
    if (existing) await this.app.vault.modify(existing.file, text);
    else { await this.ensureFolder(this.sharedFolder()); await this.app.vault.create(normalizePath(`${this.sharedFolder()}/${id}.md`), text); }
    await this.appendHistory(id, name, device, saved, data, note);
    this.setSynced(id, saved);   // this device already has these settings
    return saved;
  }

  // Pushes this device's settings for a plugin to every device (secrets left out).
  async shareSettings(id, opts = {}) {
    const m = (this.app.plugins.manifests || {})[id];
    if (!m) { if (!opts.quiet) new Notice(`Device Plugin Census: ${id} isn't installed here.`); return false; }
    if (id === this.manifest.id) { if (!opts.quiet) new Notice("Device Plugin Census: its own settings already sync with the vault's plugin settings."); return false; }
    const data = await this.readLocalData(id);
    if (!data || typeof data !== 'object' || Array.isArray(data)) { if (!opts.quiet) new Notice(`Device Plugin Census: ${m.name} has no saved settings here yet. Change one of its settings first.`, 10000); return false; }
    const { clean, removed } = stripSecrets(data);
    await this.writeShared(id, m.name || id, clean, removed, '');
    if (!opts.quiet) new Notice(`Device Plugin Census: pushed ${m.name}'s settings from ${this.deviceName()}. Other devices apply them on their next check.` + (removed.length ? ` Left out because they look like secrets: ${removed.join(', ')}` : ''), 10000);
    if (!opts.noRun) await this.run(false);
    return true;
  }
  // Pushes an earlier version from the history to every device, and applies it here.
  async restoreVersion(id, name, entry) {
    await this.writeShared(id, name, entry.data, [], `restored from ${entry.saved}`);
    if ((this.app.plugins.manifests || {})[id]) await this.applyData(id, entry.data);
    new Notice(`Device Plugin Census: pushed ${name}'s settings from ${entry.saved.replace('T', ' ').replace('Z', ' UTC')} to every device.`, 10000);
    await this.run(false);
  }

  // Each shared note with how this device compares to it.
  async settingsStatus() {
    const pm = this.app.plugins, en = pm.enabledPlugins || new Set();
    const out = [];
    for (const s of this.sharedNotes()) {
      const m = (pm.manifests || {})[s.id];
      const r = { ...s, name: (m && m.name) || s.name, installed: !!m, enabled: en.has(s.id), optedOut: this.optedOut(s.id) };
      r.synced = this.syncedStamp(s.id) === s.saved;   // this device has applied (or pushed) this push
      if (m) {
        r.data = await this.readShared(s.file);
        r.same = !!r.data && !settingsDiffer(await this.readLocalData(s.id), r.data);
        r.localEdit = !r.same && r.synced;               // changed here after the last push
      }
      out.push(r);
    }
    return out;
  }
  // Local changes made after the last push, not yet answered for that push (popup).
  async pendingLocal() {
    const ack = this.localMap(LOCAL_ACK_KEY);
    return (await this.settingsStatus()).filter(s => s.localEdit && !s.optedOut && ack[s.id] !== s.saved);
  }
  ackLocal(s) { this.setLocalMap(LOCAL_ACK_KEY, s.id, s.saved); }
  localRow(el, s, done) {
    wrapButtons(new Setting(el)).setName(`${s.name}: changed on this device`)
      .setDesc(`You changed ${s.name}'s settings here after the last push (from ${s.from}, ${s.saved.slice(0, 10)}). They stay as they are until someone pushes again; the next push replaces them.`)
      .addButton(b => b.setButtonText('Push to every device').setCta().onClick(async () => { await this.shareSettings(s.id); done(); }))
      .addButton(b => b.setButtonText("Keep mine (don't sync here)").onClick(async () => { this.setOptOut(s.id, true); await this.run(false); done(); }))
      .addButton(b => b.setButtonText('Undo my change').onClick(async () => { await this.applySettings(s); done(); }))
      .addButton(b => b.setButtonText('Leave for now').onClick(() => { this.ackLocal(s); done(); }));
  }
  // Offered in the popup only when automatic applying is off.
  async pendingSettings() {
    if (this.autoApply()) return [];
    return (await this.settingsStatus()).filter(s => s.installed && s.data && !s.same && !s.optedOut && !s.synced);
  }

  // Backs up data.json, writes the shared keys over it and reloads the plugin.
  async applyData(id, shared) {
    const a = this.app.vault.adapter, pm = this.app.plugins, path = this.pluginDataPath(id);
    let local = {};
    if (await a.exists(path)) { const raw = await a.read(path); await a.write(path + '.census-backup', raw); try { local = JSON.parse(raw) || {}; } catch (e) { local = {}; } }
    else { const dir = path.split('/').slice(0, -1).join('/'); if (!(await a.exists(dir))) await a.mkdir(dir); }
    await a.write(path, JSON.stringify(Object.assign({}, local, shared), null, 2));
    if (pm.enabledPlugins.has(id)) { await pm.disablePlugin(id); await pm.enablePlugin(id); }
  }
  async applySettings(s) {
    const shared = s.data || await this.readShared(s.file);
    if (!shared) { new Notice(`Device Plugin Census: couldn't read the settings in ${s.file.path}`, 10000); return; }
    try {
      await this.applyData(s.id, shared);
      this.setSynced(s.id, s.saved);
      new Notice(`Device Plugin Census: applied the shared settings to ${s.name} (old settings backed up first).`, 10000);
    } catch (e) { new Notice(`Device Plugin Census: couldn't apply ${s.name}'s settings. ${e}`, 12000); }
    await this.run(false);
  }
  // Called on every check: apply each push this device hasn't applied yet.
  async syncSettings() {
    if (!this.autoApply()) return;
    const done = [];
    for (const s of await this.settingsStatus()) {
      if (!s.installed || !s.data || s.optedOut || s.synced || s.id === this.manifest.id) continue;
      if (!s.same) {
        try { await this.applyData(s.id, s.data); done.push(s.name); }
        catch (e) { console.error('Device Plugin Census: could not apply shared settings for ' + s.id, e); continue; }
      }
      this.setSynced(s.id, s.saved);
    }
    if (done.length) new Notice(`Device Plugin Census: applied newly pushed settings to ${done.join(', ')} (old settings backed up first).`, 10000);
  }

  settingsRow(el, s, done) {
    const row = wrapButtons(new Setting(el).setName(`${s.name} settings`));
    const when = s.saved ? s.saved.slice(0, 10) : '?', src = `pushed from ${s.from} (${when})`;
    if (!s.installed) { row.setDesc(`Shared copy ${src}. Not installed here; it's applied once the plugin is.`); }
    else if (!s.data) { row.setDesc(`Shared copy ${src}, but its note has no readable settings block. Note: ${s.file.path}`); }
    else if (s.optedOut) row.setDesc(`Not synced on this device (you turned it off here). Shared copy ${src}.`);
    else if (s.same) row.setDesc(`Same as the shared copy ${src}.`);
    else if (s.localEdit) row.setDesc(`Changed on this device after the last push (${src}). Your change stays until someone pushes again; the next push replaces it. Push from here makes it every device's settings, Don't sync here keeps it on this device only, and Re-apply shared undoes it.`);
    else row.setDesc(`A newer shared copy is waiting: ${src}.` + (this.autoApply() ? ' It is applied on the next check.' : ''));
    if (s.installed && s.data && !s.same && !s.optedOut) row.addButton(b => b.setButtonText(s.localEdit ? 'Re-apply shared (undo the local change)' : 'Apply now').onClick(async () => { await this.applySettings(s); done(); }));
    if (s.installed) row.addButton(b => b.setButtonText('Push from here').onClick(async () => { await this.shareSettings(s.id); done(); }));
    row.addButton(b => b.setButtonText('History…').onClick(() => new HistoryModal(this.app, this, s.id, s.name, done).open()));
    if (s.installed) row.addButton(b => b.setButtonText(s.optedOut ? 'Sync here again' : "Don't sync here").onClick(async () => {
      this.setOptOut(s.id, !s.optedOut);
      if (s.optedOut) this.setSynced(s.id, null);   // turning sync back on applies the current push
      await this.run(false); done();
    }));
  }

  // Pop up once per session for each wanted plugin this device lacks (not declined).
  async checkWanted(force) {
    if (!force && this.settings.promptWanted === false) return;
    const keys = [...(await this.pendingWanted()).map(w => 'p:' + w.id), ...(await this.pendingSettings()).map(s => 's:' + s.id + s.saved), ...(await this.pendingLocal()).map(s => 'l:' + s.id + s.saved)];
    if (!force && !keys.some(k => !this.wantedShown.has(k))) return;
    for (const k of keys) this.wantedShown.add(k);
    new WantedModal(this.app, this).open();
  }

  // Opens the plugin's page in Community plugins, where the user installs it.
  openInstall(id) {
    const h = this.app.workspace?.protocolHandlers?.get?.('show-plugin');
    if (typeof h === 'function') { try { h({ action: 'show-plugin', id }); return; } catch (e) { /* fall back */ } }
    window.open('obsidian://show-plugin?id=' + encodeURIComponent(id));
  }
  async enableWanted(w) {
    const pm = this.app.plugins;
    try {
      if (typeof pm.enablePluginAndSave === 'function') await pm.enablePluginAndSave(w.id); else await pm.enablePlugin(w.id);
      new Notice(`Device Plugin Census: enabled ${w.name}.`);
    } catch (e) { new Notice(`Device Plugin Census: couldn't enable ${w.name}. ${e}`, 10000); }
    await this.run(false);
  }

  // One row with its buttons, for the popup and the settings tab. done() redraws;
  // leaving() runs before Community plugins opens on top.
  wantedRow(el, w, done, leaving) {
    const s = wrapButtons(new Setting(el)).setName(w.name + (w.name !== w.id ? ` (${w.id})` : ''));
    if (w.unknown) {
      s.setDesc("⚠ Unknown plugin ID: it isn't in the community list and no device has it, so it's probably mistyped. Remove it, then add the right plugin by name (★ on the dashboard or the Add command).");
      s.addButton(b => b.setButtonText('Remove from list').setWarning().onClick(async () => { await this.setWanted(w.id, false); done(); }));
      return;
    }
    if (w.declined) {
      s.setDesc('You declined it on this device, so it is not offered here.');
      s.addButton(b => b.setButtonText('Ask again').onClick(async () => { await this.undecline(w.id); done(); }));
      return;
    }
    if (w.installed) {
      s.setDesc((w.summary ? w.summary + '. ' : '') + 'Installed here but turned off.');
      s.addButton(b => b.setButtonText('Enable').setCta().onClick(async () => { await this.enableWanted(w); done(); }));
    } else if (w.community) {
      s.setDesc((w.summary ? w.summary + '. ' : '') + 'Not installed. Install opens it in Community plugins; install and enable it there.');
      s.addButton(b => b.setButtonText('Install…').setCta().onClick(() => { if (leaving) leaving(); this.openInstall(w.id); }));
    } else {
      s.setDesc('Not installed, and not in the community list: add it with BRAT' + (w.url && w.url.includes('github.com/') ? ` (${w.url.replace(/^https:\/\/github\.com\//, '')})` : '') + '.');
      if (w.url) s.addButton(b => b.setButtonText('Open page').onClick(() => window.open(w.url)));
    }
    s.addButton(b => b.setButtonText('Not on this device').onClick(async () => { await this.decline(w.id); done(); }));
  }

  async run(manual) {
    // A new device writes nothing until the user has seen what's already in the
    // vault and confirmed its name and folder.
    if (!this.isSetUp()) {
      if (manual || !this.setupShown) { this.setupShown = true; this.openSetup(); }
      return;
    }
    const device = this.deviceName();
    if (!device) {
      new Notice('Device Plugin Census: set a device name in its settings.', 10000);
      return;
    }
    const pm = this.app.plugins;
    const enabled = pm.enabledPlugins || new Set();
    const repos = await this.repoMap();
    const brat = await this.bratRepos();
    const plugins = Object.values(pm.manifests || {}).map(m => ({
      id: m.id,
      name: m.name || m.id,
      version: m.version || '',
      enabled: enabled.has(m.id),
      summary: summarize(m.description),
      url: repos[m.id] || brat[m.id] || brat[m.id.replace(/^obsidian-/, '')] || m.authorUrl || '',
      ...(m.isDesktopOnly ? { desktop_only: true } : {}),
    })).sort((a, b) => a.name.localeCompare(b.name));

    const on = plugins.filter(p => p.enabled), off = plugins.filter(p => !p.enabled);
    try { await this.syncSettings(); } catch (e) { console.error('Device Plugin Census: applying shared settings failed', e); }
    const sstat = {};
    try {
      for (const x of await this.settingsStatus()) if (x.installed && x.data) sstat[x.id] = x.same ? 'same' : x.optedOut ? 'declined' : x.localEdit ? 'local' : 'different';
    } catch (e) { console.error('Device Plugin Census: shared settings check failed', e); }
    const fm = [
      '---',
      'device: ' + JSON.stringify(device),
      'platform: ' + platformName(),
      'config_dir: ' + JSON.stringify(this.app.vault.configDir),
      'obsidian_api: ' + JSON.stringify(apiVersion),
      'census_version: ' + JSON.stringify(this.manifest.version),
      'enabled_count: ' + on.length,
      'installed_count: ' + plugins.length,
      ...(this.declined().length ? ['declined_wanted: ' + JSON.stringify(this.declined())] : []),
      ...(Object.keys(sstat).length ? ['settings_status: ' + JSON.stringify(sstat)] : []),
      'tags:',
      '  - device-plugin-census',
      'plugins:',
      ...plugins.map(p => '  - ' + JSON.stringify(p)),
    ];
    const table = ps => ['| Plugin | Summary | Version | GitHub |', '|---|---|---|---|',
      ...ps.map(p => `| ${cell(p.name)}${p.desktop_only ? ' 🖥' : ''} | ${cell(p.summary)} | ${cell(p.version)} | ${p.url ? `[link](${p.url})` : ''} |`)].join('\n');
    const body = [
      `# ${device}`, '',
      `Written automatically by Device Plugin Census on this device. Don't edit by hand: it's rewritten when something changes.`, '',
      `## Enabled (${on.length})`, '', table(on), '',
      `## Installed but off (${off.length})`, '', off.length ? table(off) : '_None._', '',
      ...(plugins.some(p => p.desktop_only) ? ['🖥 desktop only', ''] : []),
    ].join('\n');

    const folder = this.dataFolder();
    const path = normalizePath(`${folder}/${device}.md`);
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const content = (last) => [...fm, 'last_seen: ' + last, '---', '', body].join('\n');

    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      const old = await this.app.vault.read(existing);
      // Plugins in the last report that are no longer installed go to the history note.
      const before = this.app.metadataCache.getFileCache(existing)?.frontmatter?.plugins;
      if (Array.isArray(before) && plugins.length) {
        const now = new Set(plugins.map(p => p.id));
        const gone = before.filter(p => p && p.id && !now.has(p.id));
        if (gone.length) { try { await this.logRemoved(device, gone); } catch (e) { console.error('Device Plugin Census: could not log removed plugins', e); } }
      }
      const m = old.match(/^last_seen: (.+)$/m);
      const last = m ? m[1].trim() : '';
      const unchanged = last && old === content(last);
      const fresh = last && (Date.now() - Date.parse(last)) < STALE_HOURS * 3600 * 1000;
      if (!(unchanged && fresh && !manual)) await this.app.vault.modify(existing, content(stamp));   // else: avoid Sync churn
    } else {
      await this.ensureFolder(folder);
      await this.app.vault.create(path, content(stamp));
    }
    if (manual) new Notice(`Device Plugin Census: updated ${path}`);
    const firstRun = !this.ranOnce && !manual;
    this.ranOnce = true;
    await this.autoDashboard(firstRun);
    try { await this.checkWanted(false); } catch (e) { console.error('Device Plugin Census: wanted-plugin check failed', e); }
  }
};

// Read-only notes about config folders. The census never deletes a config folder.
class ConfigFolderModal extends Modal {
  constructor(app, plugin) { super(app); this.p = plugin; }
  onOpen() {
    const p = this.p, c = this.contentEl, cur = this.app.vault.configDir, old = p.oldConfigDir() || '.obsidian';
    const vault = p.vaultPath(), sep = vault.includes('\\') ? '\\' : '/', full = d => vault ? vault + sep + d : d;
    this.titleEl.setText('About config folders');
    const h = t => c.createEl('h4', { text: t }), para = t => c.createEl('p', { text: t });
    const list = items => { const ul = c.createEl('ul'); for (const i of items) ul.createEl('li', { text: i }); };
    const link = (t, url) => { const a = c.createEl('a', { text: t, href: url }); a.setAttr('target', '_blank'); return a; };

    h('What this is about');
    para("This only matters if you use this vault on more than one device, which means the vault is being synced. It's the same setting as Settings → Files and links → Override config folder.");
    para("Devices can share one config folder (for example .obsidian): then they all have the same plugins and settings, which some people want, and the census works fine. But the census compares config folders, so to see differences between devices, at least two devices have to use different config folders, otherwise there's nothing to compare. A folder per device (.obsidian-<device name>) is the simplest way.");
    list([
      `This vault: ${vault || '(the vault folder on this device)'}`,
      `Config folder in use on this device: ${full(cur)}`,
      `Old config folder on this device: ${full(old)}${old === cur ? ' (the same one: nothing has been moved yet)' : ''}`,
    ]);

    h('Moving is safe');
    para("Move copies the config folder to the new name, points Obsidian at the copy and restarts. Obsidian always finds its settings through that one setting, so nothing else in Obsidian needs to change. The old folder is not changed or deleted.");

    h('Syncing (and therefore backing up) the new folder');
    para("Config folders are hidden folders (their names start with a dot), and every sync method treats them differently. Check yours, and decide whether the new .obsidian-<device name> folder should be synced. If it isn't synced anywhere, it isn't backed up either.");
    list([
      'Obsidian Sync: has its own settings for syncing the vault configuration. Check them on each device after moving.',
      'Dropbox, iCloud Drive, OneDrive, Google Drive and similar: usually sync hidden folders like any other folder.',
      'Syncthing: syncs hidden folders unless they match a pattern in .stignore.',
      'git: depends on your .gitignore.',
    ]);
    para("Syncing every device's config folder to every device is harmless (each device only uses its own), it just takes some space.");

    h('Should I delete the old folder? Here be dragons!');
    para("Device Plugin Census will not delete it for you. You can delete it yourself once you're confident nothing needs it. Before you do:");
    list([
      'Make a backup of the whole vault first.',
      `Make sure no other device still uses ${old}. With syncing, deleting it here can delete it on every device.`,
      `Make sure nothing else on this computer uses the path ${full(old)}: scripts, backup jobs, other apps or shortcuts. If something does, keep the folder, or replace it with a link to the new folder (see below).`,
      `Check the folder name carefully. ${old} is a hidden folder inside your vault. It is NOT your vault: a vault is often itself called "Obsidian" (for example Documents/Obsidian), and deleting that deletes all your notes. If you can't see hidden folders, don't guess.`,
    ]);
    const lp = c.createEl('p'); lp.appendText('How to make a link instead: ');
    lp.appendChild(link('GNU ln (Linux, macOS)', 'https://www.gnu.org/software/coreutils/manual/html_node/ln-invocation.html'));
    lp.appendText(' · '); lp.appendChild(link('Microsoft mklink (Windows)', 'https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/mklink'));

    h('Write down this recovery step');
    para(`If Obsidian doesn't open, or opens looking as if you've lost your settings, plugins or theme: copy ${full(cur)} back to ${full('.obsidian')}, or set Settings → Files and links → Override config folder back to the folder you used before.`);

    h('No warranty');
    para('Device Plugin Census is provided as is, without warranty of any kind (MIT License). The author is not responsible for any data loss from using this plugin, including from moving, syncing or deleting config folders. Keep backups.');
    const qp = c.createEl('p'); qp.appendText('Questions or problems: '); qp.appendChild(link('GitHub issues', ISSUES_URL));
    new Setting(c).addButton(b => b.setButtonText('Close').setCta().onClick(() => this.close()));
  }
  onClose() { this.contentEl.empty(); }
}

class ConfirmModal extends Modal {
  constructor(app, title, text, onYes, yes = 'Delete') { super(app); this.t = title; this.x = text; this.onYes = onYes; this.yes = yes; }
  onOpen() {
    this.titleEl.setText(this.t);
    this.contentEl.createEl('p', { text: this.x });
    new Setting(this.contentEl)
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(b => b.setButtonText(this.yes).setWarning().onClick(async () => { this.close(); await this.onYes(); }));
  }
  onClose() { this.contentEl.empty(); }
}

// Command palette picker: plugins any device has (shown first), plus the whole
// community list by name, so ids never need typing.
class WantPickModal extends SuggestModal {
  constructor(app, plugin) {
    super(app); this.p = plugin;
    this.setPlaceholder('Type a plugin name to add to (★) or remove from want_everywhere');
    this.limit = 50;
    const all = new Map(), add = (id, name, author, seen) => {
      const e = all.get(id);
      if (e) { e.seen = e.seen || seen; if (!e.author && author) e.author = author; } else all.set(id, { id, name: name || id, author: author || '', seen });
    };
    for (const m of Object.values(app.plugins.manifests || {})) add(m.id, m.name, m.author, true);
    for (const [id, k] of Object.entries(plugin.reported())) add(id, k.name, '', true);
    for (const id of plugin.wantedList()) add(id, plugin.nameOf(id) || id, '', true);
    const l = plugin.catalog ? plugin.catalog.l : {};
    for (const id in l) add(id, l[id][1], l[id][2], false);
    this.items = [...all.values()].sort((a, b) => (b.seen - a.seen) || a.name.localeCompare(b.name));
  }
  getSuggestions(q) {
    q = q.toLowerCase().trim();
    if (!q) return this.items.filter(i => i.seen);
    return this.items.filter(i => (i.name + ' ' + i.id + ' ' + i.author).toLowerCase().includes(q));
  }
  renderSuggestion(i, el) {
    el.createDiv({ text: `${this.p.isWanted(i.id) ? '★' : '☆'} ${i.name}` });
    el.createEl('small', { text: [i.author && 'by ' + i.author, i.id, i.seen ? 'on a device' : 'community list'].filter(Boolean).join(' · ') });
  }
  async onChooseSuggestion(i) {
    const on = !this.p.isWanted(i.id);
    if (await this.p.setWanted(i.id, on)) new Notice(`Device Plugin Census: ${i.name} ${on ? 'added to' : 'removed from'} want_everywhere.`);
  }
}

// Command palette picker: a plugin installed here whose settings to share.
class SharePickModal extends SuggestModal {
  constructor(app, plugin) {
    super(app); this.p = plugin;
    this.setPlaceholder("Plugin whose settings this device pushes to every device");
    this.items = Object.values(app.plugins.manifests || {}).filter(m => m.id !== plugin.manifest.id)
      .map(m => ({ id: m.id, name: m.name || m.id })).sort((a, b) => a.name.localeCompare(b.name));
  }
  getSuggestions(q) { q = q.toLowerCase(); return this.items.filter(i => (i.name + ' ' + i.id).toLowerCase().includes(q)); }
  renderSuggestion(i, el) { el.setText(`${i.name} (${i.id})`); }
  onChooseSuggestion(i) { this.p.shareSettings(i.id); }
}

// Every push of one plugin's settings; any of them can be pushed to every device again.
class HistoryModal extends Modal {
  constructor(app, plugin, id, name, done) { super(app); this.p = plugin; this.id = id; this.name = name; this.done = done; }
  async onOpen() {
    const c = this.contentEl;
    this.titleEl.setText(`Settings history: ${this.name}`);
    const list = await this.p.readHistory(this.id);
    if (!list.length) { c.createEl('p', { text: 'No pushes recorded yet (history starts with 2.6.1).' }); return; }
    c.createEl('p', { text: 'Newest first. Push this version makes it the shared copy again; every device applies it on its next check, this one right away.' });
    list.forEach((e, i) => {
      const keys = Object.keys(e.data || {});
      new Setting(c).setName(`${e.saved.replace('T', ' ').replace('Z', ' UTC')} · from ${e.from}${i === 0 ? ' (current)' : ''}`)
        .setDesc((e.note ? e.note + '. ' : '') + `${keys.length} setting${keys.length === 1 ? '' : 's'}: ${keys.slice(0, 6).join(', ')}${keys.length > 6 ? '…' : ''}`)
        .addButton(b => b.setButtonText('Push this version').setDisabled(i === 0).onClick(() => {
          new ConfirmModal(this.app, `Push the settings from ${e.saved.replace('T', ' ').replace('Z', ' UTC')}?`, `Every device with ${this.name} will switch to these settings on its next check, backing up its own first.`, async () => {
            this.close(); await this.p.restoreVersion(this.id, this.name, e); if (this.done) this.done();
          }, 'Push').open();
        }));
    });
  }
  onClose() { this.contentEl.empty(); }
}

class WantedModal extends Modal {
  constructor(app, plugin) { super(app); this.p = plugin; }
  onOpen() { this.render(); }
  async render() {
    const p = this.p, c = this.contentEl, items = await p.pendingWanted(), sets = await p.pendingSettings(), locals = await p.pendingLocal();
    c.empty();
    this.titleEl.setText('Device Plugin Census');
    if (!items.length && !sets.length && !locals.length) {
      c.createEl('p', { text: `Every plugin on the want_everywhere list is enabled on ${p.deviceName()} (or declined here), and shared settings match.` });
    }
    if (items.length) {
      c.createEl('p', { text: `The dashboard's want_everywhere list has ${items.length} plugin${items.length > 1 ? 's' : ''} that ${items.length > 1 ? "aren't" : "isn't"} enabled on ${p.deviceName()}. Nothing is installed for you. "Not on this device" stops this device asking about it. Close this to decide later in Device Plugin Census settings.` });
      for (const w of items) p.wantedRow(c, w, () => this.render(), () => this.close());
    }
    if (sets.length) {
      c.createEl('p', { text: `Shared settings that differ on ${p.deviceName()}. Apply copies them over this device's settings (keys not shared are kept, the old file is backed up). Nothing changes unless you press Apply.` });
      for (const s of sets) p.settingsRow(c, s, () => this.render());
    }
    if (locals.length) {
      c.createEl('p', { text: `Settings you changed on ${p.deviceName()} after the last push. Nothing is lost if you close this; the census asks again next time.` });
      for (const s of locals) p.localRow(c, s, () => this.render());
    }
    new Setting(c).addButton(b => b.setButtonText(items.length || sets.length || locals.length ? 'Later' : 'Close').onClick(() => this.close()));
  }
  onClose() { this.contentEl.empty(); }
}

class SetupModal extends Modal {
  constructor(app, plugin) { super(app); this.p = plugin; this.name = ''; this.folder = ''; }
  onOpen() { this.render(); }
  render() {
    const p = this.p, c = this.contentEl, s = p.survey();
    c.empty();
    this.titleEl.setText('Device Plugin Census: set up this device');
    c.createEl('p', { text: "Before writing anything, here is what's already in this vault." });

    if (s.notes.length) {
      c.createEl('p', { text: `Devices already reporting (${s.notes.length}):` });
      const ul = c.createEl('ul');
      for (const n of s.notes) ul.createEl('li', { text: `${n.device} (${n.platform || '?'}), last seen ${n.last || '?'}, in ${n.folder || '/'}` });
    } else {
      const w = c.createEl('p');
      w.createEl('strong', { text: 'No other devices found. ' });
      w.appendText(p.syncEnabled()
        ? "Obsidian Sync is on but may not have finished downloading. Wait until it's done, then press Check again."
        : 'If this vault is synced some other way, wait for it to finish, then press Check again. Otherwise this device starts a new census.');
    }
    c.createEl('p', { text: s.dashboards.length ? `Dashboard: ${s.dashboards.join(', ')}` : `Dashboard: none yet${p.settings.autoDashboard === false ? '' : ` (one will be created at ${p.dashboardPath()})`}.` });

    // Name: suggestions from what this device and the vault already know.
    if (!this.name) this.name = p.deviceName();
    const sn = p.syncNames();
    const sugg = [...new Set([p.deviceName(), p.defaultName(), p.fileName, sn.set, sn.auto, ...s.notes.map(n => n.device)].filter(Boolean))];
    const nameSet = new Setting(c).setName('Device name')
      .setDesc('Used for the note name and the config folder (.obsidian-<name>). Pick an existing device only if this is that device reinstalled.')
      .addText(t => t.setPlaceholder('e.g. my-android-phone').setValue(this.name).onChange(v => { this.name = slug(v); warn(); }));
    const sg = c.createDiv();
    for (const n of sugg) {
      const b = sg.createEl('button', { text: n });
      b.style.marginRight = '6px';
      b.onclick = () => { this.name = n; this.render(); };
    }
    const warnEl = c.createEl('p');
    const warn = () => {
      const taken = s.notes.find(n => n.device === this.name);
      warnEl.setText(taken ? `Note: ${this.name} already reports from ${taken.platform || 'another device'}; this device would take over its note.` : '');
    };
    warn();

    // Folder: the setting, else where others write, else the default.
    if (!this.folder) this.folder = p.settings.folder || s.folders[0] || DEFAULT_FOLDER;
    const opts = [...new Set([this.folder, ...s.folders, DEFAULT_FOLDER])];
    new Setting(c).setName('Data folder')
      .setDesc(s.folders.length > 1 ? 'Devices are writing to more than one folder; pick one.' : 'Where each device writes its note.')
      .addDropdown(d => { for (const o of opts) d.addOption(o, o); d.setValue(this.folder).onChange(v => { this.folder = v; }); });

    new Setting(c)
      .addButton(b => b.setButtonText('Check again').onClick(() => this.render()))
      .addButton(b => b.setButtonText('Not now').onClick(() => this.close()))
      .addButton(b => b.setButtonText('Confirm and write').setCta().onClick(async () => {
        if (!this.name) { new Notice('Device Plugin Census: enter a device name.'); return; }
        if (this.name !== p.defaultName()) p.setDeviceName(this.name);
        await p.saveSetting('folder', this.folder);
        p.setLocal(SETUP_KEY, '1');
        this.close();
        await p.run(true);
      }));
  }
  onClose() { this.contentEl.empty(); }
}

class CensusSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this, p = this.plugin;
    containerEl.empty();
    // Warning first: shared settings change other plugins' settings on this device.
    const co = containerEl.createDiv({ cls: 'callout', attr: { 'data-callout': 'warning' } });
    co.createDiv({ cls: 'callout-title' }).createDiv({ cls: 'callout-title-inner', text: "Heads up: this plugin can change other plugins' settings on this device" });
    const cb = co.createDiv({ cls: 'callout-content' });
    cb.createEl('p', { text: "When a plugin installed here has shared settings (someone pressed Push for it, or starred it as wanted everywhere from a device that has it), each new push replaces this device's settings for that plugin on the next check: when Obsidian starts, every 15 minutes, or Check now. The old settings are backed up first, beside the plugin's own settings file." });
    cb.createEl('p', { text: "Changes you make here are not overwritten right away: they stay until someone pushes again, and the census asks you what to do when it notices them (push them to every device, keep them only on this device, or undo them). To always keep this device's own settings for a plugin, use Don't sync here under Shared plugin settings below; the dashboard then shows ✖ for this device." });
    cb.createEl('p', { text: 'Before moving or deleting a config folder, read the config folder notes (Config folder → Please read first).' });
    if (!p.isSetUp()) new Setting(containerEl)
      .setName('Set up this device')
      .setDesc("This device hasn't written its note yet. Setup shows what's already in the vault before anything is written.")
      .addButton(b => b.setButtonText('Set up').setCta().onClick(() => p.openSetup()));
    new Setting(containerEl)
      .setName('Device name')
      .setDesc(`Stored on this device only. If empty, it comes from the config folder (.obsidian-<name>), a device-plugin-census-name.txt file in it, the computer's hostname, or Obsidian Sync's device name. Now: ${p.deviceName() || '(none, please set one)'}`)
      .addText(t => t.setPlaceholder(p.defaultName() || 'e.g. my-android-phone')
        .setValue(p.local(NAME_KEY) || '')
        .onChange(v => p.setDeviceName(v)));
    new Setting(containerEl)
      .setName('Data folder')
      .setDesc(`Where each device writes its note. If empty, a new device uses the folder other devices already write to, or "${DEFAULT_FOLDER}". Now: ${p.dataFolder()}`)
      .addText(t => t.setPlaceholder(p.dataFolder()).setValue(p.settings.folder || '')
        .onChange(v => p.saveSetting('folder', v.trim())));
    new Setting(containerEl)
      .setName('Dashboard note')
      .setDesc('Path of the dashboard note that compares devices (needs Dataview). Create makes it if it doesn\'t exist; an existing note is never overwritten.')
      .addText(t => t.setPlaceholder(DEFAULT_DASHBOARD).setValue(p.settings.dashboard || '')
        .onChange(v => p.saveSetting('dashboard', v.trim())))
      .addButton(b => b.setButtonText('Create').onClick(() => p.createDashboard()));
    new Setting(containerEl)
      .setName('Removed plugins note')
      .setDesc(`Where plugins removed from a device are logged, with a column for why. Created the first time a removal is seen. Now: ${p.findRemovedNote()?.path || p.removedPath()}`)
      .addText(t => t.setPlaceholder(p.removedPath()).setValue(p.settings.removed || '')
        .onChange(v => p.saveSetting('removed', v.trim())));
    new Setting(containerEl)
      .setName('Create the dashboard automatically')
      .setDesc('If no dashboard note exists anywhere in the vault, create one. It is recognised by its census_dashboard property, so renaming or moving it is fine.')
      .addToggle(t => t.setValue(p.settings.autoDashboard !== false)
        .onChange(async v => { p.settings.autoDashboard = v; await p.saveData(p.settings); }));
    const target = p.targetConfigDir(), cur = this.app.vault.configDir;
    new Setting(containerEl)
      .setName('Config folder')
      .setDesc(`The hidden folder in your vault where Obsidian keeps settings, themes and plugins. It's the same setting as Settings → Files and links → Override config folder. Devices that share one config folder have the same plugins, which is fine if that's what you want; to compare plugins between devices, at least two devices have to use different config folders (one per device, .obsidian-<device name>, is simplest). Move copies the current folder to the new name, switches Obsidian to it and restarts; Obsidian finds its settings through that setting, so moving is safe, and the old folder is left exactly as it was. In use: ${cur}` + (cur === target ? '' : ` · Move to: ${target || '(set a device name first)'}`))
      .addButton(b => b.setButtonText('Please read first').onClick(() => new ConfigFolderModal(this.app, p).open()));
    if (target && cur !== target) new Setting(containerEl)
      .setName(`Move to ${target}`)
      .setDesc('Asks first, then copies, switches and restarts. Nothing is deleted.')
      .addButton(b => b.setButtonText('Move and restart').onClick(() =>
        new ConfirmModal(this.app, `Move the config folder to ${target}?`, `Obsidian copies ${cur} to ${target}, switches to the copy and restarts. ${cur} isn't changed or deleted. If you haven't yet, read "Please read first" about how your sync handles the new folder.`, () => p.moveConfig(), 'Move and restart').open()));
    new Setting(containerEl)
      .setName('The old config folder')
      .setDesc("The census never deletes a config folder. This explains when it's safe to delete the old one yourself.")
      .addButton(b => b.setButtonText('Should I delete the old folder?').onClick(() => new ConfigFolderModal(this.app, p).open()));
    new Setting(containerEl).setName('Wanted plugins').setHeading();
    new Setting(containerEl)
      .setName('Offer missing wanted plugins')
      .setDesc("When a plugin on the dashboard's want_everywhere list isn't enabled here, show a popup offering to install or enable it. Declined plugins are remembered on this device and never offered again.")
      .addToggle(t => t.setValue(p.settings.promptWanted !== false)
        .onChange(async v => { p.settings.promptWanted = v; await p.saveData(p.settings); }));
    const wantEl = containerEl.createDiv();
    // Redraw in place: keep the scroll position (parts of the page fill in a moment later).
    const redraw = () => {
      const top = containerEl.scrollTop;
      this.display();
      containerEl.scrollTop = top;
      window.setTimeout(() => { containerEl.scrollTop = top; }, 150);
    };
    p.wantedStatus().then(list => {
      if (!list.length) { wantEl.createEl('p', { text: 'The want_everywhere list is empty (or there is no dashboard note yet).', cls: 'setting-item-description' }); return; }
      const ok = list.filter(w => w.enabled || w.na);
      if (ok.length) wantEl.createEl('p', { text: `Enabled here (or n/a): ${ok.map(w => w.name).join(', ')}`, cls: 'setting-item-description' });
      for (const w of list.filter(w => !w.enabled && !w.na)) p.wantedRow(wantEl, w, redraw, null);
    });
    new Setting(containerEl)
      .setName('Add a plugin to the list')
      .setDesc('Search every plugin on your devices and in the community list by name.')
      .addButton(b => b.setButtonText('Add…').onClick(() => p.openWantPicker()));
    const det = containerEl.createEl('details');
    det.createEl('summary', { text: 'Mark plugins installed here as wanted on every device' });
    const wanted = new Set(p.wantedList());
    for (const m of Object.values(this.app.plugins.manifests || {}).sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id)))
      new Setting(det).setName(m.name || m.id).setDesc(m.id)
        .addToggle(t => t.setValue(wanted.has(m.id)).onChange(v => p.setWanted(m.id, v)));
    new Setting(containerEl).setName('Shared plugin settings').setHeading();
    containerEl.createEl('p', { cls: 'setting-item-description', text: `Push a plugin's settings from this device to every device. Each device applies a new push on its next check (when Obsidian starts, every 15 minutes, or Check now), backing up its own settings first. Changes you make on one device stay until the next push. Starring a plugin as wanted everywhere pushes its settings from that device if none are shared yet. Every push is kept in a history, so an earlier version can be pushed again. Keys that look like secrets (passwords, tokens, API keys) are never shared. Notes folder: ${p.sharedFolder()}` });
    new Setting(containerEl)
      .setName('Apply pushed settings automatically')
      .setDesc('On: this device applies each new push on its next check. Off: it only offers them, in the popup and here.')
      .addToggle(t => t.setValue(p.autoApply()).onChange(async v => { p.settings.autoApplySettings = v; await p.saveData(p.settings); redraw(); }));
    const shEl = containerEl.createDiv();
    p.settingsStatus().then(list => {
      if (!list.length) shEl.createEl('p', { text: 'Nothing shared yet.', cls: 'setting-item-description' });
      for (const s of list) p.settingsRow(shEl, s, redraw);
    });
    let pick = '';
    new Setting(containerEl)
      .setName('Push settings from this device')
      .addDropdown(d => {
        d.addOption('', 'Choose a plugin…');
        for (const m of Object.values(this.app.plugins.manifests || {}).filter(m => m.id !== p.manifest.id).sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id))) d.addOption(m.id, m.name || m.id);
        d.onChange(v => { pick = v; });
      })
      .addButton(b => b.setButtonText('Push').onClick(async () => { if (pick) { await p.shareSettings(pick); redraw(); } }));
    new Setting(containerEl).setName('This device').setHeading();
    new Setting(containerEl)
      .setName('Check now')
      .setDesc(`Runs this device's regular check right now instead of waiting for the next one (it runs when Obsidian starts and every 15 minutes). The check rewrites this device's census note so the dashboard shows its current plugins, offers wanted plugins this device lacks, and applies newly pushed settings. Handy right after installing or removing a plugin. It never installs a plugin by itself. Note: ${p.dataFolder()}/${p.deviceName() || '<device>'}.md`)
      .addButton(b => b.setButtonText('Check now').onClick(async () => { await p.run(true); redraw(); }));
  }
}
