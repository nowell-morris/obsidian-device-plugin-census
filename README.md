# Device Plugin Census for Obsidian

See which plugins are installed and enabled on each of your devices, side by side, and what's missing where. Works on desktop, Android and iOS, with any sync method (built for Obsidian Sync).

![The dashboard: devices, plugins wanted on every device, and every plugin](images/plugin-view-1.png)

![Every plugin, one column per device: ✅ enabled, ⏸ installed but off, — not installed](images/plugin-view-2.png)

## How it works

- **A new device checks first.** Until a device has written its note, the plugin writes nothing. It opens a setup window listing the devices already reporting, the folder they use and the dashboard, suggests a name (from the config folder, hostname or Obsidian Sync's device name), and waits for you to confirm. If it finds nothing, it says so, so you can wait for sync to finish and press *Check again*. Devices that already have a note skip this.
- **Each device writes its own note** into a data folder (default `Device Plugin Census/`), named after the device: every installed plugin with its version, whether it's enabled, a short summary and its GitHub link. It runs on every start and every 15 minutes while Obsidian is open, and only rewrites the note when something changed (or every 6 hours to refresh `last_seen`). Devices never edit the same file, so sync never conflicts.
- **A dashboard note compares the devices.** The plugin creates it the first time it runs, at the path in settings (default `Device Plugin Census.md`): a devices table, a "wanted on every device" checklist, and a table of every plugin with one column per device. It needs the **Dataview** plugin with JavaScript queries enabled. It's recognised by its `census_dashboard` property, so you can rename, move and edit it freely; the plugin never overwrites it or makes a second one. (When other devices already report, a newly installed device waits 15 minutes before creating one, so sync can bring the existing dashboard in first.) *Create dashboard note* makes one on demand, and the automatic creation can be turned off.
- **Wanted plugins are offered on every device.** List plugin ids in the dashboard's `want_everywhere` property. When a device finds one it hasn't enabled, a popup offers **Install…** (opens the plugin's page in Community plugins, where you install and enable it yourself), **Enable** (if it's installed but off), or **Not on this device**. Nothing is installed automatically. Close the popup and the same choices wait in the plugin's settings under *Wanted plugins*. A decline is remembered on that device only, so it isn't asked again (*Ask again* undoes it), and shows as ✖ on the dashboard. Desktop-only plugins aren't offered on phones and tablets, and plugins outside the community list (BRAT ones) get a link to their page instead. To put a plugin on the list, press **Add plugin…** on the dashboard (or in settings, or run *Add or remove a plugin on the want_everywhere list*) and search by name: it covers every plugin on your devices and the whole community list, so you never type an id. ☆ beside a plugin in the dashboard's *Every plugin* table also adds it (★ means wanted; ✕ in the wanted table removes it). The list stores plugin ids, and the dashboard shows each plugin's own name, even for plugins no device has yet. An id that matches no plugin (not in the community list, not on any device) shows as ⚠ *unknown plugin ID*; devices don't offer it, and settings has a button to remove it. The popup can be turned off in settings; the *Check wanted plugins* command shows it on demand.
- **Plugin settings can be shared.** In settings under *Shared plugin settings* (or the command *Share a plugin's settings from this device*), pick a plugin and press **Share**: its settings (`data.json`) go into a note in `<data folder>/Shared settings/`. Every other device with that plugin installed then offers **Apply** in the same popup and in settings. Applying backs up the device's own file to `data.json.census-backup`, writes the shared keys over it (keys that aren't shared stay as they were) and reloads the plugin. **Not on this device** stops the offer until the settings are shared again. Keys whose names look like secrets (`apiKey`, `token`, `password`, …) are never written to the note. The dashboard's *Shared plugin settings* table shows which devices match (✅), differ (≠) or declined (✖). Delete the note to stop sharing.
- The plugin list is also in each device note's properties (`plugins:`), if you'd rather build your own views.
- **Desktop-only plugins** are flagged (`desktop_only: true` in the device note, 🖥 on the dashboard). Phones and tablets show *n/a* for them instead of counting them as missing.
- **Removed plugins are logged.** When a plugin disappears from a device's list, the device appends a row to a *Removed Plugins* note (default next to the dashboard; recognised by its `census_removed_log` property, so it can be moved). The last column, *Why I removed it*, is for you; rows are never rewritten.

## Settings

| Setting | Stored | Default |
|---|---|---|
| Device name | on this device only | config folder `.obsidian-<name>`, a `device-plugin-census-name.txt` file in it, the hostname (desktop), or Obsidian Sync's device name |
| Data folder | plugin settings | the folder other devices already write to, else `Device Plugin Census` |
| Dashboard note | plugin settings | `Device Plugin Census.md` |
| Removed plugins note | plugin settings | `Removed Plugins.md` next to the dashboard |

Phones and tablets confirm a device name once, in the setup window. A new device finds an existing data folder by itself, even if plugin settings don't sync.

## Per-device config folders (optional)

With Obsidian Sync every device can keep its own settings in its own config folder (*Files and links → Override config folder*). **Move and restart** does that safely: it copies the current config folder to `.obsidian-<device name>`, switches Obsidian to the copy and restarts. **Delete old folder** removes the original once you've checked everything came across. Also available as commands.

![Device Plugin Census settings](images/plugin-view-3.png)

## Install with BRAT

1. Install **BRAT** from Community plugins.
2. BRAT → *Add beta plugin* → `nowell-morris/obsidian-device-plugin-census`.
3. Enable **Device Plugin Census**. After sync has finished, confirm the name and folder in the setup window (or Settings → Device Plugin Census → *Set up*).

## Network use

Once a week it downloads Obsidian's public plugin list (`obsidianmd/obsidian-releases`, `community-plugins.json`) to find each plugin's name and GitHub link and to spot mistyped ids. Nothing is sent anywhere.

## Upgrading from Device Census 1.x

The id changed from `device-census` to `device-plugin-census`. Install this one, then disable and remove the old one. Device names and the remembered old config folder carry over. Set *Data folder* if you used a custom one (1.x defaulted to `syncd-plugins/devices`); otherwise it's found from the existing notes.

## License

MIT
