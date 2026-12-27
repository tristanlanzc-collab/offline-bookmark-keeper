# Feature guide and version history

Original notes from the project, kept as written. See the README for a short overview.

```text
OFFLINE BOOKMARK KEEPER FOR X
=============================
Install (Chrome, Edge, Brave, Opera):
  1. Unzip this folder somewhere permanent (don't delete it afterwards).
  2. Go to chrome://extensions  (or edge://extensions)
  3. Turn on "Developer mode" (top right).
  4. Click "Load unpacked" and pick the unzipped folder.

Use:
  1. Log in to the X account you want to back up.
  2. Click the extension icon, type a label for the account (e.g. "alt").
  3. Go to x.com/i/bookmarks, click the icon -> "Scroll and save my bookmarks".
     Keep the tab open until scrolling stops by itself.
  4. Repeat for each account (switch accounts, change the label).
  5. "Open library" to browse/search. "Check for deleted" flags tweets that vanished.
  6. In the library, "Export full backup to Downloads" writes media + JSON + index.html
     to Downloads/X-Bookmarks-Backup/ so you have a copy outside the browser too.

Everything stays on your computer (browser storage). Nothing is uploaded anywhere.
Tip: do the export now and then. If you clear browser data or remove the extension, the saved copies go with it.

Moving to another PC (v1.1+):
  1. On the old PC: library -> "Export full backup to Downloads". Wait for "Done".
  2. Copy Downloads/X-Bookmarks-Backup to the new PC (USB stick, cloud drive...).
  3. Install the extension on the new PC, open the library -> "Import backup folder", pick that folder.
     Anything that had not finished downloading is fetched again from X automatically.
  4. Open x.com/i/bookmarks and run "Scroll and save" again; already-saved tweets are skipped.

Fast load (v1.2+):
  On x.com/i/bookmarks, let the page load once, then click the icon -> "Fast load (no scrolling)".
  It asks X for the next page of bookmarks every few seconds using your logged-in session,
  and keeps going until the list ends. Keep the tab visible while it runs.
  "Scroll and save instead" is still there as a fallback.

Incremental backup (v1.4+):
  Library -> "Update backup folder". Pick your X-Bookmarks-Backup folder once (not the Downloads folder itself).
  Each later click only writes images/videos that are not in the folder yet, and refreshes bookmarks.json and index.html.
  "Change folder..." lets you pick a different folder (e.g. on a USB drive).

Tags (v1.5+):
  Each saved tweet has a "+ tag" box: type a tag and press Enter; click x on a tag to remove it.
  Use the tag dropdown at the top to filter (or "Untagged"). Tags are also searched and included in exports/imports.
  The red "No longer on X" flag has an x: remove it if the tweet is still there. The checker then leaves that tweet alone.

Backup viewer (v1.6+):
  index.html in the backup folder is now a small viewer: search, filter by tag / account / deleted / has media.
  Click a tag chip to filter by it. Tags are read-only there; edit them in the extension, then click
  "Update backup folder" (no need to redo the media). Refresh the index.html tab afterwards.

Tag browser (v1.7+):
  The tag filter is now a type-ahead box (type part of a tag, or pick a suggestion). "Tags..." opens a page listing
  every tag with its count, searchable and sortable, with Rename (typing an existing name merges) and Delete.
  "Untagged" is in the filter dropdown. The backup index.html has the same search, read-only.

Multi-tag search (v1.8+):
  In the tag filter box, separate tags with commas to see only tweets that have ALL of them (e.g. "recipes, vegetarian").
  Commas can't be typed into a tag. On the Tags page, tick "Add to filter" to add a tag to the current filter instead of replacing it.

Bulk tagging (v1.9+):
  Whatever the library is showing (a search, a tag filter, or from:handle) is what the bulk buttons act on.
  "Add a tag to these..." / "Remove a tag from these..." ask for confirmation with the number of tweets.
  "Undo: ..." reverses the most recent bulk change (one level, survives closing the page).
  Click an @handle on a card to show everything saved from that account.

Tag groups (v1.10+):
  Tags page: tags are listed under their group (or "Ungrouped"). Use "Group..." on a tag, tick several tags and use
  "Move selected to group...", or search and use "Move all shown to group...". Group headers have Show tweets / Rename group / Ungroup.
  Filter by group by typing group:Name in the tag box (combine with other tags using commas). A tweet matches a group if it has ANY tag in it.
  Bulk-adding a brand-new tag offers to put it in a group. Groups are stored in bookmarks.json and the backup viewer understands them.

Fixes (v1.10.1):
  The popup no longer shows an old "Check finished" result in place of Fast load progress.
  "Check for deleted" now flags only tweets X reports as not found (404). Tweets it refuses to show (403: private/restricted)
  are left alone. "Recheck tweets flagged as missing" in the popup re-tests flagged tweets and removes flags that were wrong.

v1.10.2: the extension now recognises any "bookmark" request from X's page (not just one fixed name), and when Fast load
can't find it, the message lists the request names the page made, to show what X is doing. After updating the extension,
reload the X tab (Ctrl+Shift+R) so the page picks up the new version.

v1.11.0: unreadable tweet data is no longer mistaken for a deleted tweet. The popup has a Diagnostics section
(what the page requested, whether the bookmarks request and login details were captured, and what the last save contained).

v1.12.0 - page reader: while "Scroll and save instead" runs on the History > Bookmarks screen, the tweets that are on screen are read
and saved (text, author, date, images, link). If the page also fetches those tweets one by one, the full data (including video files)
replaces the page-read copy. Tweets saved from the page view are marked "Saved from page view" in the library.

v1.12.1: tweets are now found inside X's responses wherever they sit (the entry names no longer matter), the page reader copes with
links that have no handle or no <time> element, and Diagnostics can show a key-names-only outline of anything that could not be read.

v1.12.2: the downloader now tries several address forms for each image and spare files for each video, and records why a download
failed (shown in Diagnostics). Old failed downloads are re-queued once automatically. Videos that only exist as a streaming (HLS)
version are marked "skipped" instead of "failed", since there is no file to fetch.

v1.13.0: fixes for X's late-2026 changes. (1) Fast load now repeats the page's request exactly as the page made it (GET or POST),
and when X refuses it (X now checks a one-time code that only its own page can make) it switches to scrolling by itself.
(2) Tweets are read even when X leaves out the old "legacy" parts: author name/handle are looked for in user.core, user.legacy and
the top level; the date comes from the tweet id if missing; long tweets get their links expanded. (3) One unreadable tweet no longer
stops the rest of a page from being saved; Diagnostics shows "errors N (message)" if that happens.
Update in place: replace the files in the SAME folder, then click the reload arrow for the extension at chrome://extensions
(a different folder counts as a new extension with an empty library), and reload the X tab with Ctrl+Shift+R.

v1.13.1: X now sends bookmark pages with renamed keys (entry_id / cursor_type), which made Fast load stop after the first page (40 bookmarks).
Both spellings are now understood, so Fast load keeps going to the end of the list. Per-tweet responses are also read wherever the tweet sits.
Note: when everything on screen is already saved, the popup says "new 0, already saved N". That means nothing was missing, not that it failed.

v1.13.2: Fast load no longer fails right after a page reload: it nudges the page to load the list and waits up to ~12 seconds.
Diagnostics now shows the date range of the tweets in the last save and "Last time a NEW tweet was saved".
An already-open library tab refreshes itself when you switch back to it if new tweets were saved meanwhile.

v1.14.0: every tweet on X now has a small "Save" button (top right of the tweet, left of X's own icons). Click it to save just that tweet.
It turns green and says "Saved" for tweets already in your library, so you can see at a glance what the extension has. It saves text, author,
date and images from the page, and when the page also loaded the tweet's full data (video files) that replaces the page copy. Open a tweet's own
page (click it) if you want to save one that is not in your bookmarks. Saved-this-way tweets are marked "Saved from page view" in the library.

v1.14.1: (1) X's new picture format no longer turns pictures into "videos that were not saved": anything with a picture address and no video data is
a photo, and a video with no downloadable file now keeps its preview picture. (2) Upgrading a page copy to the full data can no longer lose the text or
pictures the page copy had. (3) Tweets that were saved with missing pictures are repaired the next time they are seen (Diagnostics shows "repaired N").
(4) Click a green "Saved" button to open the library on exactly that tweet. The library also has "Recently saved first" and search "id:123456".
A saved tweet that cannot be drawn now shows an error card instead of silently disappearing. Text-only tweets are saved like any other.

v1.14.2: pictures and video files are now found wherever X keeps their addresses (the data is searched, not just three fixed field names;
media lists are found even when the old "extended_entities" part is missing; videos with a differently named variants list or only loose .mp4
addresses are handled). A picture with no address anywhere now says "no picture address found in the data" and Diagnostics outlines it
(key names and the host/path pattern of any addresses inside, never content). Tweets saved earlier with missing pictures are repaired the next
time they are seen, either from X's data (Fast load / Scroll and save) or from the pictures visible on screen (Scroll and save reads them).

v1.15.0: X's bookmark list stopped including picture and video details for recent tweets (the data only had a stub), so tweets saved from it
showed blank cards. The extension now looks those tweets up one at a time on X's public embed service (no login, nothing sent to your account),
fills in pictures, video files and text that were missing, and downloads them. It runs by itself a few tweets per minute; the popup shows
"Waiting for pictures" and has a "Look up missing pictures now" button. The extension asks for one more site permission (cdn.syndication.twimg.com),
so click the reload arrow at chrome://extensions after updating. Diagnostics shows how many look-ups worked and why any failed.

v1.15.1: X's slim bookmark lists leave only a link like ".../photo/1" or ".../video/1" in each media item. The extension now reads that link to tell photos
from videos, and collects the real picture/video addresses from elsewhere in the same tweet (your logged-in list data, so sensitive tweets work too;
the public embed look-up cannot see those). Profile pictures and link-card images are ignored, and a quoted tweet's pictures are never given to the tweet
that quotes it. Tweets the embed service could not see are listed in the popup as "Need your X page": run Fast load or Scroll and save on your Bookmarks tab
to fill them. Diagnostics outlines any picture that still has no address (key names only). The leftover short link is removed from picture tweets' text.
```
