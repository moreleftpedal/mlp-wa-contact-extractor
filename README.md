# MLP WA Contact Extractor

A **More Left Pedal** Chrome extension that extracts contacts and group members from **WhatsApp Web** and exports them to **Excel (.xlsx), CSV, vCard (.vcf), or JSON**. All processing happens locally in your browser — no data is ever sent anywhere.

📄 **Install page (live):** **https://moreleftpedal.github.io/mlp-wa-contact-extractor/** — share this link. It has a one-click download and step-by-step instructions for non-technical users.

⬇️ **Direct download:** [latest release ZIP](https://github.com/moreleftpedal/mlp-wa-contact-extractor/releases/latest/download/mlp-wa-contact-extractor.zip)

## Features

- **Data sources**: all contacts, saved contacts only, contacts you have chats with, or group members.
- **Multi-group selection**: choose **Group members** and a searchable, checkbox list of your groups appears. Search by name, tick as many groups as you want (or "Select all"), and their members are pooled and de-duplicated into one export.
- **Group name in every export**: each contact row carries a **Groups** column listing which group(s) it came from (a `groups` array in JSON, `CATEGORIES` in vCard).
- **Filters**: live search by name/number, filter by country, and a "saved contacts only" toggle — all compose on top of the selected groups.
- **Selection**: per-row checkboxes plus select-all, so you export exactly who you want.
- **Four export formats**: Excel, CSV (UTF-8 with BOM, opens cleanly in Excel), vCard 3.0, and JSON.
- **Country detection**: every number is tagged with its country from its calling code.
- **Zero dependencies**: the `.xlsx` writer is hand-rolled; nothing is loaded from a CDN.

## Install (unpacked)

1. Download this repo as a ZIP (green **Code** button → **Download ZIP**, or the button on the install page) and unzip it.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the unzipped folder (the one containing `manifest.json`).
5. Pin the extension so its icon is visible.

Works in any Chromium browser (Chrome, Edge, Brave).

## Use

1. Open [web.whatsapp.com](https://web.whatsapp.com/) and log in (scan the QR code). Let your chats finish syncing.
2. Click the extension icon.
3. Pick a data source, apply filters if you like, then click a format button to download.

If the popup says WhatsApp Web isn't open, use the **Open WhatsApp Web** button, wait for it to sync, then reopen the popup.

## How it works

WhatsApp Web caches your contacts, chats, and group metadata in a local IndexedDB database (`model-storage`) in your browser. The extension's content script reads that database directly on the page, normalizes phone numbers and names, and hands the result to the popup for filtering and export. Because the data is already on your machine, nothing needs to be fetched or transmitted.

## Notes & limitations

- You only see contacts/groups that WhatsApp Web has actually synced into its local cache. Scroll through your chat list once to warm the cache for best coverage.
- Newer WhatsApp accounts use privacy-preserving `@lid` identifiers for some group members; a phone number is only shown when WhatsApp has cached the mapping locally. Members without a resolvable number are skipped.
- Export names come from your address book / WhatsApp; contacts with no saved name fall back to their public "push name" or show as Unknown.

## Hosting

Already live:

- **Repo:** https://github.com/moreleftpedal/mlp-wa-contact-extractor
- **Install page:** https://moreleftpedal.github.io/mlp-wa-contact-extractor/ (GitHub Pages, served from `/docs`)
- **Releases:** https://github.com/moreleftpedal/mlp-wa-contact-extractor/releases

The install page detects its own repo from the URL, so its **Download** button always points at the latest release's `mlp-wa-contact-extractor.zip`.

### Publishing an update

1. Make your changes and bump `"version"` in `manifest.json`.
2. Bump the displayed version label in `docs/index.html` (the `Latest version:` line) if you want it to match.
3. Commit and push to `main` — GitHub Pages redeploys automatically.
4. Build a clean extension ZIP (extension files only, no `docs/`) and cut a release so the download button serves it:
   ```bash
   gh release create v1.1.0 mlp-wa-contact-extractor.zip \
     --title "MLP WA Contact Extractor v1.1.0" --notes "What changed…"
   ```
   Keep the asset named `mlp-wa-contact-extractor.zip` so the `releases/latest/download/…` link stays stable.

## Files

| File | Purpose |
|------|---------|
| `manifest.json` | MV3 manifest |
| `content.js` | Reads WhatsApp's IndexedDB, normalizes contacts/groups |
| `popup.html` / `popup.css` / `popup.js` | The dashboard UI, filtering, and exports |
| `countries.js` | Calling-code → country lookup |
| `xlsx-writer.js` | Dependency-free `.xlsx` (OpenXML ZIP) generator |
| `icons/` | Extension icons |
| `docs/index.html` | GitHub Pages install page |
