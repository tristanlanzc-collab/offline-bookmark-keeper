# Offline Bookmark Keeper for X

A Chrome/Edge/Brave extension that saves your X (Twitter) bookmarks, including text, images and video files, to your own computer. It keeps them searchable in a local library and flags tweets that are later deleted.

> **Status:** personal project, unofficial, and not affiliated with X Corp. X changes its site often, so parts of this may break. See the version history in [CHANGELOG.md](CHANGELOG.md).


## What it does
- **Saves bookmarks** by reading the data X's own page already loads, either with "Fast load" (no scrolling) or by scrolling the page and reading what is on screen
- **Downloads media** (photos and video files) into the browser's storage so they survive deletions
- **Library page** with search, `from:handle` search, filters (deleted, has media, untagged), sorting, and pagination
- **Tags and tag groups**, with bulk add/remove and one-level undo
- **Deleted-tweet checker** that flags tweets X reports as gone
- **"Save" button on every tweet** you see on X, to save a single tweet
- **Backups** to a normal folder (images, videos, `bookmarks.json` and a standalone `index.html` viewer), plus import for moving to another computer
- **Multiple accounts** via a label you set in the popup

## Privacy
Everything is stored in your browser (IndexedDB) and in the backup folders you choose. The extension has no server and sends nothing anywhere except to X's own domains and the public embed service used to look up missing pictures.

## Install (developer mode)
1. Download or clone this repo.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick this folder.
5. Open `x.com/i/bookmarks`, click the extension icon, and choose **Fast load** or **Scroll and save instead**.

To update, replace the files in the same folder, click the reload arrow on the extensions page, then reload the X tab with Ctrl+Shift+R. Loading from a different folder creates a new extension with an empty library.

## How it works
| File | Role |
|---|---|
| `manifest.json` | Manifest V3 config and permissions |
| `inject.js` | Runs in the page context; watches the bookmark requests X's page makes and can repeat them to load the next page |
| `content.js` | Bridge between page and extension; reads tweets from the page; adds the Save buttons |
| `background.js` | Service worker: parses X's responses, stores tweets, downloads media, checks for deleted tweets |
| `db.js` | Small IndexedDB wrapper (tweets and media stores) |
| `popup.*` | Toolbar popup: start/stop, stats, diagnostics |
| `library.*` | Full-page library: search, tags, export/import |

## Limitations and responsibility
- X's internal data format changes without notice, so scraping logic needs maintenance (the changelog shows how often).
- Automated access may be against X's terms of service. This tool is meant for backing up **your own** bookmarks at a gentle pace. Use it at your own risk.
- Tweets that are sensitive, protected or deleted may need your logged-in page to be read, which is why the "Scroll and save" path exists.

## License
MIT. See [LICENSE](LICENSE).
