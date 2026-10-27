# Mirai suite: Account, Tsunami, Mail, Minami Cloud, Photos, Calendar, Contacts

Self-hosted apps that share one Google-style account:

- **Mirai Account** — single sign-on, with 2-Step Verification and password reset by email
- **Tsunami** — a YouTube-style video platform, with an admin panel, memberships, subtitles and 4K
- **Mirai Mail** — a Gmail-style email server and webmail; every account's `you@mirai.net` is a real mailbox
- **Minami Cloud** — a Google Drive–style file store with folders, sharing links, previews and WebDAV
- **Mirai Photos** — phone backup, timeline, albums, people and places, stored in Minami Cloud
- **Mirai Calendar** and **Mirai Contacts** — with CalDAV/CardDAV sync for iPhone, Android and Thunderbird
- **Hikari by Mirai** (optional, [its own repo](https://github.com/Subuwu97/hikari)) — Discord-style chat with servers, voice, video and screen share
- **SoraLab by Mirai Creative Suite** (optional, [its own repo](https://github.com/Subuwu97/soralab)) — creative apps in the browser: photo, illustration, video, motion, layout, UI/UX, animation, audio and PDF

Sign in once and you're signed into all of them (and any other app you register — Mirai, Tohoku, Aria…).

```
tsunami-suite/
├── accounts/          Mirai Account — OpenID Connect provider, 2SV, recovery (Node/Express/SQLite)
├── tsunami/server/    Tsunami API — uploads, ffmpeg HLS, social, playlists, RTMP live
├── tsunami/web/       Tsunami web app — React + Vite + Tailwind + hls.js
├── mail/server/       Mirai Mail — SMTP in/out, delivery queue, DKIM, webmail API
├── mail/web/          Mirai Mail web app — Gmail-style React UI
├── cloud/server/      Minami Cloud + Mirai Photos API — files, sharing, WebDAV, photo indexing
├── cloud/web/         Minami Cloud web app
├── photos/web/        Mirai Photos web app (face grouping runs in the browser)
├── calendar/server/   Mirai Calendar + Contacts API — CalDAV/CardDAV, invitations through Mail
├── calendar/web/      Mirai Calendar web app
├── contacts/web/      Mirai Contacts web app
├── shared/            ffmpeg thumbnails and WebDAV XML helpers used by several servers
└── scripts/setup.mjs  one-shot setup (deps, secrets, app registration, admin account, DKIM key, builds)
```

## Requirements

Runs on **Linux** (Ubuntu/Debian and others), **Windows 10/11 / Server**, and macOS.

- **Node.js 22 or 24 LTS** (20.19+ works) — https://nodejs.org
  Ubuntu: `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs`
  Windows: `winget install OpenJS.NodeJS.LTS`
- **ffmpeg** (for video) — Ubuntu: `sudo apt install ffmpeg` · Windows: `winget install Gyan.FFmpeg` (open a new terminal afterwards)
- Ports (defaults): 4000 accounts · 4100 Tsunami · 4200 Mail · 4300 Cloud · 4400 Photos · 4500 Calendar (+ CalDAV/CardDAV) · 4600 Contacts · 1935 RTMP · mail 2525 SMTP-in, 2587/1465 SMTP for apps, 1143/1993 IMAP
  (`--standard-ports` uses 25, 587/465, 143/993 instead)

## Quick start

**Linux / macOS**
```bash
./setup.sh         # installs everything, writes .env files, creates keys/certificates, builds the web apps
./start.sh         # runs every app together (same as: npm start)
```

**Windows** — double-click `setup.cmd`, then `start.cmd` (or run `npm run setup` and `npm start` in a terminal).

Setup prints the addresses to open, for example http://192.168.1.50:4100 (Tsunami) or http://192.168.1.50:4200 (Mail). Use the same address on this computer and on your phone or other computers. Click **Sign in**, then **Create account**. The same account works in every app, and the 9-dot apps menu jumps between them.

### The admin account

The first time setup runs, it creates a server admin account named **admin** with a random password. It prints the username and password at the end and saves them to `ADMIN_CREDENTIALS.txt` in the suite folder. Only your user can read that file, and git ignores it. Sign in as `admin` (or `admin@mirai.net`), change the password under **Security**, then delete the file. Re-running setup never creates a second admin or changes the password.

```bash
cd accounts
node scripts/admin.js list-admins
node scripts/admin.js make-admin <username>      # give someone admin rights (they sign in to Tsunami again to pick it up)
node scripts/admin.js remove-admin <username>
node scripts/admin.js reset-password admin       # lost the password: prints a new one
node scripts/admin.js create-admin <username>    # another admin account with a generated password
```

Admins get the **Admin panel** in Tsunami (account menu and guide, or `/admin`). They're Tsunami's **server owners**: always Tsunami admins, and they can't be demoted from Tsunami. In the panel's **Roles** section they make other people Tsunami **Admins** (everything) or **Moderators** (reports, the 18+ queue, taking videos down and restoring them, hiding comments, suspending channels; no settings, roles or people). Every role change is logged there with who, what and when, and the person gets a notification.

**From other devices on your network:** this works out of the box. Setup uses this computer's network IP (for example `192.168.1.50`), so phones and other computers can open the apps and sign in.

If the IP changes (new router, or your router hands out a different address), `npm start` notices. It checks when it starts and every minute while it's running, then updates every app's address and restarts the apps. Just sign in again on each device. Giving the computer a fixed IP in your router avoids even that.

To choose the address yourself instead:

```bash
npm run setup -- --host fukuoka            # a hostname, or a Tailscale IP like 100.x.y.z (fixed; never auto-updated)
npm run setup -- --host localhost          # only this computer can connect
npm run setup -- --host auto               # back to following this computer's network IP
npm run setup -- --tsunami-url https://tsunami.example.com --accounts-url https://accounts.example.com
```

Setup remembers the choice in `suite-settings.json`, so re-running it later keeps it. Re-running setup is safe: it keeps existing secrets and anything you added to the `.env` files by hand, and just updates URLs.

Browsers only allow the microphone, camera, screen sharing, push notifications and installing the apps on `https://` addresses (or `localhost`).

### HTTPS on your home network (automatic)

Without a domain, setup gives the apps that need it HTTPS on your network itself. These apps listen on a second, secure port:

| App | Secure address |
|---|---|
| Mirai Account | `https://<ip>:4043` |
| Hikari | `https://<ip>:4743` |
| SoraLab | `https://<ip>:4843` |

The old `http://` addresses explain and send people to the secure ones. That's what makes Hikari calls (mic, camera, screen share) and SoraLab recording work on every phone and PC. The other apps stay on `http://` and work as before.

The certificate comes from the suite's own little certificate authority. Setup creates it once and keeps it with Mirai Account's data, so backups include it. Each device trusts it once:

1. Open `https://<ip>:4043/certificate`. The first time, the browser warns that the connection isn't private: choose *Advanced → Continue*.
2. Download the certificate and follow the steps for that device (iPhone, Android, Windows, Mac, Firefox).
3. The warning is gone for good, and installing the apps and notifications work too.

Good to know:
- Until a device trusts the certificate, clicking past the warning still lets calls work.
- The certificate follows your computer's address: when the IP changes, `npm start` makes a new one automatically, and devices that trust the authority don't need to do anything.
- It renews itself before it expires.
- To turn this off: `npm run setup -- --lan-https off`.

### HTTPS with your own domain

Phones need HTTPS for passkeys, CalDAV/CardDAV and WebDAV over the internet, and browsers need it for notifications and installing the apps. Setup can do it all with [Caddy](https://caddyserver.com), which gets free certificates and renews them automatically:

1. Point these DNS names at your server (A/AAAA records, or one wildcard `*.example.com`): `accounts`, `tsunami`, `mail`, `cloud`, `photos`, `calendar`, `contacts` `.example.com`. Open ports **80** and **443**.
2. Install Caddy: Ubuntu/Debian `sudo apt install caddy` (or see caddyserver.com/docs/install) · Windows `winget install CaddyServer.Caddy`.
3. Run setup with your domain, then the service installer (it configures and starts Caddy):
   ```bash
   npm run setup -- --domain example.com            # optional: --acme-email you@example.com
   sudo ./scripts/install-service-linux.sh          # Windows: the install-service-windows.ps1 command below
   ```

Setup writes a `Caddyfile`, moves every app to `https://<app>.example.com`, and turns on secure cookies and proxy headers. The apps keep listening on their local ports (4000–4600), so those can stay closed in the firewall. Different names work too: pass `--accounts-url https://id.example.com`, `--tsunami-url https://video.example.com` and so on. Every `https://` URL gets a Caddy site.

**No public domain (home network / Tailscale)?** `npm run setup -- --domain home.lan --tls internal` makes Caddy use its own certificate authority. Install Caddy's root certificate on each device once (`caddy trust` on the server; the file is under Caddy's data folder in `pki/authorities/local/root.crt`). With Tailscale you can instead use real certificates for your `*.ts.net` name with `tailscale serve`.

Other proxies (nginx, Traefik, Cloudflare Tunnel) work as well: pass the `https://` URLs to setup and forward each one to the app's local port. The *Production notes* below list what the proxy must allow.

### Run at boot (as a service)

- **Linux (systemd):** `sudo ./scripts/install-service-linux.sh` — starts at boot, restarts on crash, can use ports 25/143/465/587/993 without root, sets up Caddy when there's a `Caddyfile`, and adds a daily backup at 03:30 (`--no-backup` to skip). Logs: `journalctl -u mirai -f`. Remove with `--remove`.
- **Windows:** in an **Administrator** PowerShell: `powershell -ExecutionPolicy Bypass -File .\scripts\install-service-windows.ps1` — a startup task running as SYSTEM that restarts on failure, Windows Firewall rules for the configured ports, Caddy when there's a `Caddyfile`, and a daily backup at 03:30 (`-NoBackup` to skip). Logs: `logs\server.log`, `logs\backup.log`. Remove with `-Remove`.

## Backups

```bash
npm run backup                      # snapshot into ./backups while everything keeps running
npm run backup -- --list            # what's there
npm run backup -- --verify          # check the newest snapshot (sizes, checksums, database integrity)
npm run restore -- latest           # stop the servers first; puts everything back
npm run restore -- backups/mirai-20261010-033000 --only cloud,mail
```

- **What's included:** every app's database (copied with SQLite's online backup, so it's consistent even while people are using the apps), Tsunami videos, Cloud and Photos files, mail, avatars, the account signing key, DKIM key, and each app's `.env` (secrets). Temporary files are skipped.
- **Space:** each snapshot is a normal folder you can browse. Files that haven't changed since the last snapshot are hard links, so a daily snapshot of a big video library only uses the space of what's new.
- **Kept:** the 3 newest, plus one per day for 7 days, one per week for 4 weeks and one per month for 6 months.
- **Schedule:** the service installers run it every night at 03:30. Results are in `backups/last-backup.json` and the backup log.
- **Restore:** `npm run restore` checks the snapshot first and changes nothing if it's damaged. It moves the current data aside to `data.before-restore-<time>` instead of deleting it, so you can go back. Moving to a new machine: copy the snapshot over, install the suite, then `npm run restore -- <snapshot> --env` and `npm run setup` with your URLs.
- **Keep a copy somewhere else.** A backup on the same disk doesn't survive that disk dying. Either back up to another disk or a mounted NAS share, or have [rclone](https://rclone.org) upload each snapshot to S3, Backblaze B2, Google Drive, an SFTP server and others. Create `backup.json` in the suite folder:
  ```json
  { "dest": "/mnt/backup-disk/mirai", "rclone": "b2:my-bucket/mirai", "keep": { "daily": 14 } }
  ```
  rclone keeps `current/` matching the newest snapshot and moves replaced files into `archive/<snapshot>/`. Run `rclone config` once to add the remote. Backups contain secrets, so use a private bucket (rclone's `crypt` remote encrypts them).

**Development (hot reload):** set `PUBLIC_URL=http://localhost:5173` in `tsunami/server/.env` (and `http://localhost:5174` in `mail/server/.env`), then `npm run dev`. Setup already registered those redirect URIs.

## What's in Tsunami

| Area | Features |
|---|---|
| Watching | HLS adaptive streaming from 240p up to **2160p 4K** (renditions never upscale; lower the cap with `MAX_RENDITION`), YouTube-style player (see *The player* below): chapters, seek-bar previews, speed up to 4×, loop and sleep timer, theater/ambient/miniplayer, Stats for nerds, caption styling, the full set of keyboard shortcuts, phone gestures, autoplay with an end screen, resume where you left off, **Enhanced bitrate** (see below), timestamp links in descriptions/comments and `?t=` links |
| Subtitles | Upload SRT, WebVTT or ASS per language in Studio or the upload dialog. Text subtitle tracks inside MKV/MP4 uploads (SRT, ASS/SSA, MP4 text, WebVTT) become captions automatically, named from the track's language and title, with the file's default and forced flags; the default track shows until the viewer picks captions themselves. Picture-based tracks (Blu-ray PGS, DVD, DVB) can't become text without OCR: Studio says the video has them. Creators rename or delete tracks in Studio, and **Check the video file for subtitles again** re-reads the original upload. CC button, a Subtitles/CC menu, the `c` key, and the viewer's choice is remembered |
| 18+ videos | See *Age-restricted videos* below |
| Music | Music files (MP3, FLAC, M4A, WAV, OGG…) upload like videos and play over the album art, or over a waveform if the file has none. The **Music** section in the description lists song, artist, album and year. It's filled from the file's tags, and creators can add or edit songs in Studio. There's no audio fingerprinting, so music inside ordinary videos is only listed if the creator adds it |
| Live counts | Likes, dislikes, views, comment count and subscribers update live on the watch page for everyone watching |
| Memberships | YouTube-style **Join** button: up to 6 levels per channel with perks, badge colours and a displayed price; member badges ("Wave Rider · 5 months") in comments and live chat; **members-only videos** (by level), a Membership tab on the channel, members-only live chat; Studio → Memberships lists levels and members. **No payments are taken** — joining is free unless you put a payment provider in front of `POST /api/channels/:id/join` |
| Brand channels | Admins create extra channels owned by a user; the owner switches to them from the account menu (**Switch channel**) and uploads, streams and customizes as that channel |
| Home & discovery | Trending feed, category chips, Shorts shelf, Live now row, Continue watching, search (videos + channels), related videos |
| Shorts | Vertical swipe feed with snap scrolling, arrow-key nav, like/dislike/comments drawer; vertical uploads ≤ 3 min become Shorts automatically |
| Social | Likes/dislikes, threaded comments (reply, edit, delete, like, creator pin & heart, sort top/new), subscriptions with feed |
| Library | History (per day, remove/clear), Watch later, Liked videos, playlists (public/unlisted/private, play all, shuffle) |
| Channels | `/@handle` pages with banner, Home/Videos/Shorts/Live/Playlists tabs, About dialog |
| Studio | Dashboard stats, drag-and-drop upload with live progress, edit details/thumbnail/visibility (incl. members only), chapters, music and subtitles, Memberships, channel customization, Go live; import from Minami Cloud |
| Admin panel | `/admin` for admins and moderators: **Overview** (users, channels, uploads today, views, open reports, live now, processing queue, storage incl. Enhanced bitrate, the 18+ queue); **Reports** queue from viewers' *Report* button (dismiss, resolve, take down); **18+ review** (borderline results and creators' review requests); **Videos** (filter by status/visibility/reports/18+, take down with a reason, restore, age-restrict or clear with a note, retry failed processing, delete); **Comments** (search, hide, restore, delete); **Channels** (search, filter, create brand channels for any user, verify, suspend with a reason, reinstate, transfer, delete); **Live** (watch or end any stream); **Users**; **Roles** (give or remove Admin/Moderator, activity log); **Settings** (18+ detection, Enhanced bitrate, jobs for older videos). Moderators only see Reports, 18+ review, Videos, Comments and Channels (suspend/reinstate), and the server refuses everything else to them. Suspended channels disappear from listings, can't upload or stream, and their videos stop playing; taken-down videos stop playing even from saved links |
| Live | RTMP ingest from OBS → HLS, live chat (SSE), viewer counts, rolling thumbnails, recordings auto-published as "past live streams"; **Go live from SoraLab** (a Sora Ningyō avatar straight from the browser) with its own title, Public/Unlisted/Private, chat on/off and members-only chat per stream |
| Look | YouTube-style layout (collapsible guide, overlay drawer on watch), light/dark/device theme, mobile layout |

### The player

- **Chapters:** timestamps in the description become chapters the way YouTube does it ("0:00 Intro" on its own line, or "Intro - 0:00"): the first must be 0:00, there must be at least 3, and each must be at least 10 seconds long. The seek bar splits into chapter segments, the current chapter's name shows next to the time, and a Chapters panel on the watch page lists them with a preview frame (click the name in the player, or *View all*). Creators can also set chapters in Studio, which then replace the description's.
- **Seek-bar previews:** while processing, Tsunami saves a small frame every 5 seconds (spread over at most 600 for long videos) into sprite sheets with a WebVTT map (`storyboard/storyboard.vtt`). Hovering the seek bar, or dragging it on a phone, shows the frame, the time and the chapter. Older videos: **Admin panel → Settings → Make seek-bar previews for existing videos**.
- **Speed:** 0.25× to 2× in the settings menu, plus a slider up to 4×; `<` and `>` step through them. The choice is remembered in this browser.
- **Loop** (settings menu or right-click) and a **sleep timer** (10, 15, 20, 30, 45 or 60 minutes, or the end of the video; it carries on into the next video).
- **Viewing modes:** theater mode (`t`, remembered), **ambient mode** (a soft glow of the video's colours behind the player; a switch in the settings menu, and off when the device asks for reduced motion), the miniplayer (`i`), picture-in-picture and full screen.
- **Right-click menu:** loop, copy the video's URL, copy it at the current time, Stats for nerds (video ID, viewport and frames, current and optimal resolution, dropped frames, codecs, connection speed, network activity, buffer health, whether Enhanced bitrate is on), and the keyboard shortcuts. Right-click again for the browser's own menu.
- **Captions** are drawn by the player, so viewers choose the font, size, colour, background, opacity and edge style (settings → Subtitles/CC → Options; remembered). `c` turns them on and off, `+` and `−` change the size.
- **Keyboard:** Space/`k` play and pause, `j`/`l` ±10 s, arrows ±5 s, `,`/`.` one frame while paused, `0`–`9` jump to 0–90%, Home/End, ↑/↓ volume (when the player is selected), `m`, `f`, `t`, `i`, `c`, `+`/`−`, `<`/`>`, Shift+N/Shift+P next and previous (in a playlist), and `?` for the list. Keys never reach the player while you're typing in a box, or while a dialog is open.
- **Autoplay:** a switch in the player (and above Up next). At the end, an *Up next* card counts down from 8 to the next playlist item or top related video (Cancel or Play now); with autoplay off, or after Cancel, an end screen offers up to 4 related videos and Replay.
- **Phones:** tap to show or hide the controls, double-tap the left or right side to skip 10 seconds (each further tap adds 10, with a counter), press and hold for 2× while held, drag along the seek bar for previews, and swipe down to leave full screen.
- **Resume:** Tsunami remembers where you stopped: on the server when you're signed in (so it follows you to other devices), in this browser otherwise. Thumbnails show a red progress bar, and the player says *Resumed at 3:21* with **Start over**. Share links can start at the current time (*Start at* in the Share dialog), and `?t=` accepts `90`, `90s`, `1m30s`, `1h2m3s` and `1:30`.

### Age-restricted videos (18+)

After a video is published, Tsunami checks it for sexual content **on your server**: about one frame every 5 seconds (up to 60) plus the thumbnail, classified with [NSFWJS](https://github.com/infinitered/nsfwjs) (MobileNetV2, MIT licence; the ~2.6 MB model ships inside the npm package, so nothing is downloaded and it works offline). It runs on TensorFlow.js's WebAssembly backend, one frame at a time on low-resolution keyframes from the smallest stored rendition (about 0.1 s a frame), in the background, so it never holds up publishing.

- **Clearly explicit** (by default: at least 2 frames scoring 90% or more) → the video is age-restricted automatically and the creator gets a notification saying why.
- **Borderline** (a frame at 60% or more) → the moderators' **18+ review** queue.
- The thresholds, and switching the check off, are in **Admin panel → Settings**. Per-frame scores are kept, and the queue shows the highest-scoring frames.
- Creators can mark their own video 18+ in Studio and take their own mark off again. They can't remove a restriction from the check or a moderator; they can **Ask for a review** instead. Moderators and admins set or clear the restriction with a note for the creator, and a later check never overrides their decision.
- Older videos: the server checks videos that were never checked a little after it starts (turn that off in Settings), and Settings has **Check videos not checked yet** and **Check all videos again**.

Who can watch: viewers verified as **18 or over**. Age comes from the birthday in Mirai Account (personal info), which Tsunami receives as the standard `birthdate` claim when people sign in and every 15 minutes. Signed-out viewers see *Sign in to confirm your age*; people with no birthday get a link to add it in Mirai Account, and Tsunami checks again as soon as they come back to the tab; under-18s see *This video is age-restricted*. The server enforces this: the video API, HLS playlists, segments, subtitles and thumbnails are refused (only a blurred thumbnail is served), and restricted videos are left out of Home, Shorts, search, related videos, subscriptions and channel pages for anyone not verified 18+. They're never embeddable: their media needs a signed-in, verified session. The creator and moderators can always see them.

### Enhanced bitrate

Videos that are 1080p or more get an extra **Enhanced bitrate** copy of each of their 1080p, 1440p and 2160p renditions at about twice the usual bitrate, made from the original upload with the same GPU encoder as everything else, after the video is published. Viewers pick **1080p Enhanced bitrate** in the quality menu; it lives in its own playlist (not in `master.m3u8`), so automatic quality never chooses it. In **Admin panel → Settings** you can turn it off, limit it to signed-in viewers, see how much storage it uses (also on the Overview), and **Add enhanced bitrate to existing videos** (videos whose original upload is kept). Settings also has **Check existing videos for subtitles**.

### Music recognition

When a video finishes processing, Tsunami works out what music is in it and fills in **Music in this video** in the description. Each song shows its title, artist and album, plus the time it starts (click it to jump there).

There are two services to choose from, and you can use either or both:

| Service | Good at | What leaves your server | Cost |
|---|---|---|---|
| **AcoustID** (MusicBrainz) | Music videos and song uploads: videos that are essentially one track | An audio fingerprint, not the audio itself | Free: get a key at [acoustid.org/new-application](https://acoustid.org/new-application) |
| **AudD** | Shazam-style: songs anywhere in a video, including background music | Up to `AUDD_MAX_SAMPLES` (default 8) twelve-second clips per video | Free trial, then paid per lookup ([audd.io](https://audd.io)) |

To turn it on, put the keys in `tsunami/server/.env` and restart:

```
ACOUSTID_KEY=your-acoustid-key
AUDD_API_TOKEN=your-audd-token      # optional
```

How it behaves:
- AcoustID is tried first. If it identifies the whole video as one song, AudD isn't asked, which saves lookups.
- It never overwrites music the creator entered, or music that came from a file's own tags.
- In Studio, the video details dialog has a **Recognize music** button to run it again, for example for older videos. You can still edit or remove anything it finds.
- `MUSIC_RECOGNITION=off` turns it off without removing the keys. `ACOUSTID_URL` points at your own AcoustID server if you run one.

## What's in Minami Cloud

| Area | Features |
|---|---|
| Files | My Drive with folders, drag-and-drop upload (folders too), rename, move, copy, star, trash (emptied after `TRASH_DAYS`, default 30), search, list/grid views, storage quota (`QUOTA_GB`, default 15) |
| Previews | Images, video (ffmpeg thumbnails), audio, PDF and text in the browser; download single files or folders as zip |
| Sharing | Share with other users (viewer/editor) or with a link (anyone with the link, optional password and expiry); "Shared with me" |
| WebDAV | `http://<host>:4300/dav/` — mount it in Windows Explorer, macOS Finder (*Connect to Server*), Linux file managers, and phone apps (Files, Solid Explorer, FolderSync). Username: your address · Password: an **app password** |
| Suite | Mail: **Save to Cloud** on attachments and **Insert from Cloud** in Compose. Tsunami: **Pick from Minami Cloud** when uploading |

## What's in Mirai Photos

Photos lives in the `Photos` folder of Minami Cloud and counts toward the same storage.

- **Backup:** upload from the web app (works on phones, can be added to the home screen), or point a WebDAV backup app (PhotoSync, FolderSync…) at `http://<host>:4300/dav/Photos/`. Duplicates are skipped.
- **Timeline** grouped by day and month, using the date from EXIF. Video thumbnails come from the same ffmpeg code as Tsunami.
- **Albums**, plus **shared albums** that others can view or add to with a link.
- **Places:** GPS coordinates from EXIF are matched to the nearest city offline (no map service is called). `GEOCODE=false` turns it off.
- **People:** faces are found and compared **in your browser** (`@vladmandic/human`) as photos are viewed, and the server groups matching faces. Nothing is sent to an outside service. Grouping is approximate: the same person can end up in two groups, so merge or rename groups as needed.

## What's in Mirai Calendar and Contacts

- **Calendar:** day, week, 4-day, month and schedule views, drag to create events, multiple calendars with colours, repeating events (correct across time zones and daylight-saving changes), all-day events, notifications, a birthdays calendar from Contacts, guests, and .ics import/export.
- **Invitations:** adding guests emails them a standard invitation (iMIP) through Mirai Mail. In Mail, invitations show **Yes / Maybe / No** and **Add to calendar**, and the reply updates the organizer's calendar. Gmail, Outlook and Apple Calendar invites work the same way.
- **Contacts:** a Google Contacts–style address book with labels, photos, birthdays and vCard import/export. Mail can **Add to Contacts** from a message, and Compose autocompletes from it.
- **Sync with phones and desktop apps (CalDAV / CardDAV):** server `http://<host>:4500`, username = your full address, password = an **app password**.
  - **iPhone/iPad:** Settings → Calendar → Accounts → Add Account → Other → *Add CalDAV Account* (and *Add CardDAV Account* under Contacts).
  - **Android:** DAVx⁵ → *Login with URL and user name*.
  - **Thunderbird:** New Calendar → *On the Network*, and Address Book → *Add CardDAV Address Book*. Both find everything from the server address.
  - macOS Calendar / Contacts: Internet Accounts → *Add Other Account*.
  Over plain http, sign-in from outside your own network/Tailscale is refused (`ALLOW_INSECURE_AUTH`). Use HTTPS for phones on the internet.

## Notifications and installable apps

**The bell** sits in the top bar of every app and lists notifications from all of them:

| From | When |
|---|---|
| Tsunami | A channel you subscribe to uploads or goes live; comments on your videos; replies to your comments; ❤ from a creator; someone joins your membership; an admin takes down a video or suspends/reinstates your channel |
| Mail | A new message lands in your Inbox (not spam or filtered away). Messages in one conversation replace each other |
| Minami Cloud | Someone shares a file or folder with you |
| Calendar | Event reminders (each event's *Notification* times) |
| Hikari | Direct messages, @mentions (following each server's and channel's notification settings), friend requests and incoming calls |

Invitations and replies to them arrive as email, so they show up as Mail notifications rather than twice. Mirai Account keeps the list for 90 days.

**Pop-up notifications on your devices:** open the bell → ⚙ → turn on *This device*. They then show up even when the app is closed (Web Push, with keys that setup generates; nothing goes through a third-party notification service except the browser's own push relay). Turning it on in one app covers all of them on that device, and the per-app switches choose which apps may pop up. Browsers allow this only over **HTTPS** (or on `localhost`), and on iPhone/iPad only for apps added to the Home Screen (iOS 16.4+).

**Install the apps:** every app can be installed from the browser: *Install app* in Chrome/Edge, *Add to Home Screen* on phones. Installed apps get their own icon and window, start even without a connection (your mail, files and videos still need one), and show the unread count on the app icon where the system supports it. On Android, the installed **Photos**, **Minami Cloud** and **Tsunami** appear in the share sheet: share photos to back them up, any file to save it to My Drive, or a video to upload it.

## Hikari by Mirai (chat, voice and video)

Hikari lives in its own repo: [github.com/Subuwu97/hikari](https://github.com/Subuwu97/hikari). It's a Discord-style app with:
- servers, channels, roles and permissions, threads, forums and polls;
- DMs and group calls, voice channels and stages, camera and screen share;
- bots with slash commands, and webhooks.

You sign in with your Mirai Account, and its notifications show up in the bell.

To add it, clone it **next to** this folder and run setup again:

```
cd ..  &&  git clone https://github.com/Subuwu97/hikari  &&  cd mirai
npm run setup          # registers Hikari, writes hikari/server/.env, installs and builds it
npm start              # now also starts Hikari on http://localhost:4700
```

Once it's set up, the rest of the suite picks it up:
- `npm start` and `npm run dev` start it.
- `npm run backup` includes it.
- `--domain` adds a `hikari.<domain>` site to the Caddyfile (or use `--hikari-url`).
- It appears in every app's launcher.

Small calls go directly between browsers. Bigger ones (5+ people) move to the media server (SFU) built into Hikari, which needs its ports open on the computer running the suite, **UDP and TCP 40000–40100**:

```
sudo ufw allow 40000:40100/udp
sudo ufw allow 40000:40100/tcp
```

Setup writes `SFU=on`, `RTC_MIN_PORT`/`RTC_MAX_PORT` and `RTC_ANNOUNCED_IP` (this computer's network IP) into `hikari/server/.env`. For callers outside your network, forward those ports on your router and run `npm run setup -- --rtc-ip <your public IP>`; for strict networks, also set up a TURN server (see Hikari's README). `SFU=off` keeps every call peer-to-peer. Use `--hikari-dir` if you cloned it somewhere else.

## SoraLab by Mirai Creative Suite

SoraLab lives in its own repo: [github.com/Subuwu97/soralab](https://github.com/Subuwu97/soralab). It's a set of creative apps in the browser:
- **Sora Kōsaku** (image crafting), **Sora Eshi** (illustration) and **Sora Hikari** (photo/light management);
- **Sora Eizō** (video editing), **Sora Ugoki** (motion graphics) and **Sora ANI** (animation);
- **Sora Keishiki** (layout/publishing) and **Sora UI/UX** (interface design);
- plus **Sora Paint**, **Sora Express**, **Sora PDF**, **Sora Audio** and **Sora Encoder**.

Sign in on SoraLab's own screen with your Mirai Account. Projects are saved with version history and can be shared and commented on. You can open and save files in Minami Cloud, and video exports can go straight to Tsunami. Video renders use the same GPU encoder detection as Tsunami.

To add it, clone it **next to** this folder and run setup again:

```
cd ..  &&  git clone https://github.com/Subuwu97/soralab  &&  cd mirai
npm run setup          # registers SoraLab, writes soralab/server/.env, installs and builds it
npm start              # now also starts SoraLab on http://localhost:4800
```

Like Hikari, the suite then picks it up:
- `npm start`, `npm run dev` and `npm run backup` include it.
- `--domain` adds a `soralab.<domain>` site to the Caddyfile (or use `--soralab-url`).
- It appears in every app's launcher.

Use `--soralab-dir` if you cloned it somewhere else.

**Your avatar as your Hikari camera.** When both Hikari and SoraLab are installed, Hikari's Settings → Voice & Video can send a Sora Ningyō avatar instead of your webcam. Your webcam only drives the avatar's face tracking on your device. Setup wires the two apps together:
- **Hikari:** `hikari/server/.env` gets `SORALAB_URL`, SoraLab's address as browsers reach it. With the network HTTPS on, that's `https://<ip>:4843`, so it also works from Hikari's `https://<ip>:4743`.
- **SoraLab:** `soralab/server/.env` gets `SUITE_ORIGINS`, the Hikari addresses allowed to load the avatar module and its files and to list your avatars. These are Hikari's public address, its `http://<ip>:4700` address, and `http://localhost:4700` and `:5179` on the server itself. Other sites are refused.
- **Signing in:** Hikari lists your avatars with your SoraLab sign-in. That works because setup puts both apps on the same site: the same IP with different ports, or subdomains of your `--domain`. If the list asks you to sign in, open SoraLab once in the same browser. Pasting an avatar's output link always works.

## What's in Mirai Account

- Google-style two-step sign-in, sign-up with a `name@mirai.net` address, account chooser (`Switch account`)
- **Passkeys** (fingerprint, face, screen lock, security keys) for passwordless sign-in and as a second step
- **2-Step Verification** with passkeys, an authenticator app, **SMS codes**, and backup codes; password reset by recovery email or SMS
- **App passwords** for mail apps (IMAP/SMTP)
- My Account: personal info + photo, recovery email, password change, signed-in devices with remote sign-out, **Connected apps** with *Remove access*
- Apps launcher grid (the 9-dot menu) in the account pages and every app
- **Server admins** (`is_admin`, managed with `scripts/admin.js`) — first-party apps receive a `mirai_admin` claim, and the person's birthday as the standard `birthdate` claim (when they've added one) so apps can check age
- Standard OpenID Connect: `/authorize` (code + PKCE), `/token` (refresh rotation), `/userinfo`, `/jwks.json` (RS256), `/logout`, `/.well-known/openid-configuration`
- Removing Tsunami under Connected apps signs you out of Tsunami everywhere within ~15 minutes; name/photo changes sync automatically

## What's in Mirai Mail

| Area | Features |
|---|---|
| Look | Gmail layout: Compose button, Inbox/Starred/Important/Sent/Drafts/All Mail/Spam/Trash, labels with colors, hover row actions, conversation view, light/dark/device theme, density, two-line mobile layout with floating Compose |
| Reading | Threaded conversations, collapsed older messages, trimmed quoted text (⋯), HTML mail in a locked-down sandbox, remote images blocked until you allow them, attachments with previews, "Show original", print, SPF/DKIM/DMARC result in message details with a warning on failures |
| Writing | Floating compose windows (minimize / full screen, up to 3), inline reply / reply all / forward, recipient chips with autocomplete from your contacts and the account directory, Cc/Bcc, rich text, attachments (drag & drop, paste, 25 MB), signature, auto-saved drafts, **Undo Send** |
| Organizing | **Snooze** (later today / tomorrow / weekend / next week / pick a time; returns to the top of the inbox, or sooner if someone replies), **filters** (from/to/subject/words/attachment/size → skip inbox, mark read, star, label, forward, never spam, delete; apply to existing mail; "Filter messages like these"), **vacation responder** (date range, contacts-only or domain-only, once per sender every 4 days, never to lists/bulk/auto mail), **block sender**, star, important, archive, spam, trash with Undo, labels and "move to", drag rows onto sidebar labels, bulk select, search operators (`from:` `to:` `subject:` `has:attachment` `is:unread` `in:sent` `label:` `newer_than:7d`…), advanced search panel, keyboard shortcuts (`c` `/` `j` `k` `e` `#` `r` `a` `f` `s` `!`, `?` for the list) |
| Mail apps | **IMAP** (IDLE push, MOVE, UIDPLUS, special-use folders; labels show up as folders) and **SMTP submission** for Outlook, Thunderbird, Apple Mail, iOS and Android mail apps, signed in with app passwords; STARTTLS and SSL ports with a self-signed or your own certificate |
| Spam | Scores every message: SPF/DKIM/DMARC results, DNS blocklists (Spamhaus, SpamCop), spoofed display names, link text that points elsewhere, links to bare IPs, dangerous/macro attachments, spammy phrases and formatting, missing headers — plus a **learning filter** that trains on your *Report spam* / *Not spam* clicks (and on moving mail in/out of Spam in mail apps). Spam shows Gmail's **"Why is this message in spam?"** banner with the reasons |
| Server | Inbound SMTP for `@mirai.net`, `name+tag@` addressing, `postmaster@`/`abuse@` routing, outbound delivery direct-to-MX or via a relay with DKIM signing, retries for 3 days, Gmail-style bounce messages threaded with what you sent, live updates and desktop notifications, Trash/Spam auto-empty after 30 days |

Account emails (recovery codes, verification links, "new sign-in" and other security alerts) are sent through Mirai Mail, so alerts land in the user's own inbox and recovery codes go out to their outside recovery address.

### Using a mail app (Outlook, Thunderbird, Apple Mail, phone)

1. In your Mirai Account → **Security → App passwords**, create one (e.g. "iPhone"). It's a 16-letter code shown once.
   While 2-Step Verification is off, your normal password also works.
2. In the mail app choose **Other / IMAP** and enter (Mail → Settings → *Forwarding and POP/IMAP* shows the exact values for your server):

| | Server | Port | Security |
|---|---|---|---|
| Incoming (IMAP) | your server name | 993 (or 1993) | SSL/TLS — or 143 / 1143 with STARTTLS |
| Outgoing (SMTP) | your server name | 465 (or 1465) | SSL/TLS — or 587 / 2587 with STARTTLS |

   Username: your full address (`you@mirai.net`) · Password: the app password.
3. Setup makes a self-signed certificate, so the app asks you to trust it once. For no warnings, point `TLS_KEY`/`TLS_CERT` in `mail/server/.env` at a real certificate (e.g. Let's Encrypt for `mx.yourdomain.com`), or re-run setup with `--tls-key … --tls-cert …`.

Password sign-in over unencrypted connections is refused except from your own network/Tailscale (`ALLOW_INSECURE_AUTH`).

### Sending and receiving internet email

Out of the box, mail works between your own accounts. To exchange mail with Gmail, Outlook and everyone else you need a domain you control:

1. Re-run setup with your domain and server name, e.g.
   `npm run setup -- --email-domain example.com --mail-hostname mx.example.com --mail-url https://mail.example.com`
2. Add the DNS records setup prints: **MX** → your server, **SPF**, **DKIM** (`mirai._domainkey`) and **DMARC**.
3. Open port **25** inbound to the server (set `SMTP_PORT=25`, or forward 25 → 2525).
4. Outbound: many home ISPs block port 25 *outgoing*. If so, use a relay — any SMTP provider works (Resend, Mailgun, SES, SMTP2GO, or your Gmail with an app password):
   `OUTBOUND=smtp://user:password@smtp.provider.com:587` in `mail/server/.env`. Keep `OUTBOUND=direct` if your server can reach port 25. `OUTBOUND=off` limits mail to your own domain.
5. Set a reverse DNS (PTR) record for your server's IP to `MAIL_HOSTNAME` if your host allows it — big providers check it.

The submission ports need a sign-in (app password or the internal system account), so they're safe to expose for mail apps.

## Account security

- **Passkeys** (My Account → Security → Passkeys): create one on each device; then "Sign in with a passkey" on the sign-in page skips the password entirely. Passkeys also count as a second step.
  Browsers only allow passkeys on **https** or **localhost** — for other machines, put the accounts server behind HTTPS (Caddy, nginx, or `tailscale serve --https=443 4000` on your tailnet).
- **2-Step Verification** (My Account → Security → 2-Step Verification): pick any mix of passkeys, an authenticator app (QR code), and a phone for SMS codes; you get 10 backup codes. "Don't ask again on this device" lasts 30 days; "Try another way" lets you pick a different method at sign-in.
- **SMS codes**: set `SMS_PROVIDER` in `accounts/.env` — `twilio` (with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`) or `webhook` (POSTs `{"to","message"}` to `SMS_WEBHOOK_URL`, so any SMS gateway works, including an old Android phone running an SMS-gateway app). Phones are verified with a code before use.
- **Password reset**: "Forgot password?" sends a 6-digit code to the *verified* recovery email, or by text to the verified phone. 2-Step Verification still applies after a reset, and all devices are signed out.
- **App passwords** for IMAP/SMTP; once 2-Step Verification is on, mail apps must use them.
- **Recovery email** must be verified via a link before it can be used, and must be outside your own mail domain.
- **Security Checkup, recent security activity and alerts** for new sign-ins, password changes, 2SV changes, passkeys, phones, app passwords, backup code use and recovery email changes.
- **Locked-out users** — run on the server:
  ```bash
  cd accounts
  node scripts/admin.js list-users
  node scripts/admin.js reset-password <username>    # prints a new random password
  node scripts/admin.js disable-2sv <username>
  ```

## Going live with OBS

Tsunami Studio → **Go live** shows the server URL and your stream key. In OBS: *Settings → Stream → Service: Custom*, paste both, start streaming. The stream appears on Home and your channel; when you stop, the recording is transcoded into a normal video. If your encoder isn't sending H.264/AAC, set `LIVE_TRANSCODE=true`.

### Going live from SoraLab (no OBS)

SoraLab's Sora Ningyō can stream an avatar to Tsunami Live straight from the browser (Perform → **Go live on Tsunami**; see the SoraLab README). SoraLab's server encodes the stream and pushes it to Tsunami's RTMP ingest on this machine (`TSUNAMI_RTMP_URL`, written by setup), using the same `SUITE_SECRET` bridge as video publishing:

- `GET /internal/live`: the person's channels, whether each can go live (and why not), and what's live now.
- `POST /internal/live/start { channel_id, title, description?, visibility, members_only?, chat? }`: Tsunami checks that the person owns the channel, that it isn't suspended or live already, and that live streaming is on (`LIVE_ENABLED`). It returns the RTMP address and a **one-time stream key** for this stream only. The key works once, within 2 minutes, and the channel's own OBS key is never handed out. The push then goes through the same ingest as OBS, so HLS, chat, viewer counts and the recording work the same.
- `POST /internal/live/stop { channel_id? }`: ends the stream that app started (it never ends an OBS stream unless asked with `any: true`).

The per-stream settings: an **Unlisted** stream stays out of Home, Subscriptions, the channel page and the live list, and subscribers aren't told. A **Private** stream plays only for its owner and staff; its live page, chat and HLS return "not found" to everyone else. **Chat off** closes the chat box for that stream. **Members-only** overrides the channel's members-only chat setting for that stream. The recording becomes a video with the stream's visibility. A channel can only have one stream at a time, whether it comes from OBS or SoraLab.

## Connecting your other apps to the same account

Register each app, then use any OpenID Connect client library (or the ~150 lines in `tsunami/server/src/auth.js`):

```bash
cd accounts
# Web app with a backend (gets a client secret):
node scripts/register-client.js --id mirai --name Mirai --redirect http://fukuoka:3000/auth/callback \
  --homepage http://fukuoka:3000 --icon http://fukuoka:3000/logo.svg --first-party
# Native/TV app (no secret, PKCE required):
node scripts/register-client.js --id akashic-launcher --name "Akashic Launcher" --redirect akashic://auth --public --first-party
```

Discovery document: `http://<accounts-host>:4000/.well-known/openid-configuration`. Scopes: `openid profile email offline_access`. The `sub` claim is the stable user id to key your own users table on. `--first-party` skips the consent screen; leave it off for third-party apps.

## Configuration

Everything lives in `accounts/.env`, `tsunami/server/.env`, `mail/server/.env`, `cloud/server/.env` (Cloud + Photos) and `calendar/server/.env` (Calendar + Contacts). Setup writes them all. The apps sign requests to each other with a shared `SUITE_SECRET`. Common knobs:

- `VIDEO_ENCODER` — `auto` (default) uses the fastest GPU that works, for both encoding and decoding: NVIDIA NVENC, Intel Quick Sync, AMD (AMF on Windows, VAAPI on Linux) or Apple VideoToolbox. Otherwise it uses the CPU. Force one with `nvenc`, `qsv`, `amf`, `vaapi`, `videotoolbox` or `cpu`.
  - Tsunami tests the GPU with a tiny encode at startup. The result shows in the log (`[transcode] video encoder: …`) and in the Admin panel's *Processing queue* card.
  - If a GPU job fails (an unusual format, or too many encodes at once), that video is redone on the CPU.
  - You need graphics drivers and an ffmpeg built with GPU support. Ubuntu's ffmpeg package includes NVENC, Quick Sync and VAAPI. On Linux, also install `intel-media-va-driver` (Intel) or `mesa-va-drivers` (AMD), and add your user to the `render` group. On Windows, the gyan.dev builds (`winget install Gyan.FFmpeg`) include NVENC, Quick Sync and AMF.
- `TRANSCODE_CONCURRENCY`, `MAX_RENDITION` (default 2160; 4K transcoding is slow on a CPU, so use `1080` on small machines), `MAX_UPLOAD_MB`, `SHORTS_MAX_SECONDS`
- Cloud: `QUOTA_GB`, `MAX_UPLOAD_MB`, `TRASH_DAYS`, `CLOUD_NAME`, `PHOTOS_ENABLED=false`, `GEOCODE=false`
- Calendar: `DEFAULT_TIMEZONE` (otherwise the server's time zone)
- `ALLOW_SIGNUP=false` — invite-only (create accounts yourself, then turn it off)
- `BRAND_NAME`, `EMAIL_DOMAIN` — rename the account system
- `SPAM_THRESHOLD` (default 5), `DNSBL` — spam sensitivity and blocklists (Spamhaus refuses lookups through big public DNS resolvers like 8.8.8.8; use your ISP's or a local resolver, or set `DNSBL=` to skip)
- `SMS_PROVIDER` and friends — text messages (see Account security)

Data (SQLite databases, signing key, media) lives in each package's `data/` folder — back those up.

## Branding

The look comes from the Mirai brand sheet (`brand/source/mirai-brand-sheet.png`):

- **Colours:** Sky Blue `#5CC8FF` → Lavender `#B49CFF` → Sakura Pink `#FF7EB6` (gradient for buttons and Compose), Deep Indigo `#1A1F3D` (dark mode, email header), Moonlight `#E6EFFF`.
- **Type:** Montserrat for headings and the spaced-out wordmark, Zen Maru Gothic for body text (loaded from Google Fonts; the system font is used if they can't load).
- **Assets** in `brand/`: `svg/emblem.svg` (torii crescent with sakura), `svg/wordmark*.svg`, app icons for Mail / Video / ID / Cloud / Photos / Calendar / Contacts, PNG app icons (512/192/180), and the night-sky artwork used on the sign-in pages. Setup copies them into each app's `public/brand` folder; edit `brand/` and re-run setup to restyle. The installable-app icons in `brand/png/` are rendered from `brand/svg/icon-*.svg` with `node scripts/make-app-icons.mjs`.
- `BRAND_NAME` changes the name shown everywhere (the wordmark is set in Montserrat, so any name works). Tsunami keeps its own name and uses the Mirai video icon, and Minami Cloud keeps its name (`CLOUD_NAME`).

**Upgrading from Hy:Rain or Minami:** re-run `npm run setup`. It renames the brand to Mirai, and re-running the service installer replaces the old `hyrain`/`minami` service or `HyRain Servers`/`Minami Servers` task, but keeps your existing email domain, DKIM selector and data, so addresses and DNS records keep working. Use `--email-domain` to move to a new domain on purpose.

## Production notes

- **Linux ports below 1024** (25, 143, 465, 587, 993): the systemd installer grants this; when running by hand use `sudo setcap 'cap_net_bind_service=+ep' "$(readlink -f "$(which node)")"`, or keep the default high ports and forward them.
- **Windows:** allow the ports in Windows Defender Firewall (the service installer does this) and, for internet mail, forward them on your router. Windows doesn't restrict low ports.

- Use HTTPS (see *HTTPS with your own domain*). With `https://` URLs, setup sets `COOKIE_SECURE=true` and `TRUST_PROXY=true` for you.
- If you use your own proxy instead of the generated Caddyfile: allow large request bodies on the proxy for uploads (Tsunami and Cloud), allow WebDAV methods (PROPFIND, MKCOL, MOVE, COPY, LOCK, REPORT…) through to Cloud and Calendar, and disable buffering for Tsunami's `/api/live/*/events` and `/api/videos/*/live-stats` (SSE).
- Tsunami media URLs aren't tied to a sign-in: private, unlisted and members-only videos are hidden from listings and their pages, but someone given a direct segment URL could fetch it. Taken-down videos and suspended channels are blocked at the media URL too, and so are age-restricted videos for anyone not signed in and verified 18+ (those responses are marked `private, no-store`, so a shared proxy never caches them).

## Not built yet

- Mail: POP3, scheduled send, Exchange ActiveSync, server-side Sieve scripts.
- Accounts: phone-call codes and "tap Yes on your phone" prompts.
- Tsunami: analytics graphs, auto-generated captions, OCR for picture-based subtitles, payments for memberships. Recommendations are deliberately simple. The 18+ check is a small model: it catches clearly explicit imagery, misses some, and occasionally flags art or swimwear, so moderators make the final call.
- Cloud/Photos: desktop sync client (use WebDAV), office-document editing, server-side face recognition.
