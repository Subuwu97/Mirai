# Tsunami + Mirai Mail + Mirai Account

Three self-hosted apps that share one Google-style account:

- **Mirai Account** — single sign-on, with 2-Step Verification and password reset by email
- **Tsunami** — a YouTube-style video platform
- **Mirai Mail** — a Gmail-style email server and webmail; every account's `you@mirai.net` is a real mailbox

Sign in once and you're signed into all of them (and any other app you register — Mirai, Tohoku, Aria…).

```
tsunami-suite/
├── accounts/          Mirai Account — OpenID Connect provider, 2SV, recovery (Node/Express/SQLite)
├── tsunami/server/    Tsunami API — uploads, ffmpeg HLS, social, playlists, RTMP live
├── tsunami/web/       Tsunami web app — React + Vite + Tailwind + hls.js
├── mail/server/       Mirai Mail — SMTP in/out, delivery queue, DKIM, webmail API
├── mail/web/          Mirai Mail web app — Gmail-style React UI
└── scripts/setup.mjs  one-shot setup (deps, secrets, app registration, DKIM key, builds)
```

## Requirements

Runs on **Linux** (Ubuntu/Debian and others), **Windows 10/11 / Server**, and macOS.

- **Node.js 22 or 24 LTS** (20.19+ works) — https://nodejs.org
  Ubuntu: `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs`
  Windows: `winget install OpenJS.NodeJS.LTS`
- **ffmpeg** (for video) — Ubuntu: `sudo apt install ffmpeg` · Windows: `winget install Gyan.FFmpeg` (open a new terminal afterwards)
- Ports (defaults): 4000 accounts · 4100 Tsunami · 4200 Mail · 1935 RTMP · mail 2525 SMTP-in, 2587/1465 SMTP for apps, 1143/1993 IMAP
  (`--standard-ports` uses 25, 587/465, 143/993 instead)

## Quick start

**Linux / macOS**
```bash
./setup.sh         # installs everything, writes .env files, creates keys/certificates, builds the web apps
./start.sh         # runs accounts, Tsunami and Mail together (same as: npm start)
```

**Windows** — double-click `setup.cmd`, then `start.cmd` (or run `npm run setup` and `npm start` in a terminal).

Open http://localhost:4100 (Tsunami) or http://localhost:4200 (Mail), click **Sign in**, then **Create account**. The same account works in both, and the 9-dot apps menu jumps between them.

**From other machines (LAN / Tailscale):** URLs must match what browsers use, so pass the host at setup:

```bash
npm run setup -- --host fukuoka            # or a Tailscale IP like 100.x.y.z
npm run setup -- --tsunami-url https://tsunami.example.com --accounts-url https://accounts.example.com
```

Re-running setup is safe: it keeps existing secrets and anything you added to the `.env` files by hand, and just updates URLs.

### Run at boot (as a service)

- **Linux (systemd):** `sudo ./scripts/install-service-linux.sh` — starts at boot, restarts on crash, can use ports 25/143/465/587/993 without root. Logs: `journalctl -u mirai -f`. Remove with `--remove`.
- **Windows:** in an **Administrator** PowerShell: `powershell -ExecutionPolicy Bypass -File .\scripts\install-service-windows.ps1` — a startup task running as SYSTEM that restarts on failure, plus Windows Firewall rules for the configured ports. Logs: `logs\server.log`. Remove with `-Remove`.

**Development (hot reload):** set `PUBLIC_URL=http://localhost:5173` in `tsunami/server/.env` (and `http://localhost:5174` in `mail/server/.env`), then `npm run dev`. Setup already registered those redirect URIs.

## What's in Tsunami

| Area | Features |
|---|---|
| Watching | HLS adaptive streaming (240p–1080p, up to 4K via `MAX_RENDITION`), custom player with quality/speed menus, theater mode, keyboard shortcuts (k j l f m t, 0–9), resume where you left off, autoplay next, timestamp links in descriptions/comments |
| Home & discovery | Trending feed, category chips, Shorts shelf, Live now row, Continue watching, search (videos + channels), related videos |
| Shorts | Vertical swipe feed with snap scrolling, arrow-key nav, like/dislike/comments drawer; vertical uploads ≤ 3 min become Shorts automatically |
| Social | Likes/dislikes, threaded comments (reply, edit, delete, like, creator pin & heart, sort top/new), subscriptions with feed |
| Library | History (per day, remove/clear), Watch later, Liked videos, playlists (public/unlisted/private, play all, shuffle) |
| Channels | `/@handle` pages with banner, Home/Videos/Shorts/Live/Playlists tabs, About dialog |
| Studio | Dashboard stats, drag-and-drop upload with live progress, edit details/thumbnail/visibility, channel customization, Go live |
| Live | RTMP ingest from OBS → HLS, live chat (SSE), viewer counts, rolling thumbnails, recordings auto-published as "past live streams" |
| Look | YouTube-style layout (collapsible guide, overlay drawer on watch), light/dark/device theme, mobile layout |

## What's in Mirai Account

- Google-style two-step sign-in, sign-up with a `name@mirai.net` address, account chooser (`Switch account`)
- **Passkeys** (fingerprint, face, screen lock, security keys) for passwordless sign-in and as a second step
- **2-Step Verification** with passkeys, an authenticator app, **SMS codes**, and backup codes; password reset by recovery email or SMS
- **App passwords** for mail apps (IMAP/SMTP)
- My Account: personal info + photo, recovery email, password change, signed-in devices with remote sign-out, **Connected apps** with *Remove access*
- Apps launcher grid (the 9-dot menu) in both the account pages and Tsunami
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

Everything lives in `accounts/.env`, `tsunami/server/.env` and `mail/server/.env` (see the `.env.example` files). Common knobs:

- `VIDEO_ENCODER=h264_nvenc` — GPU transcoding on NVIDIA
- `TRANSCODE_CONCURRENCY`, `MAX_RENDITION`, `MAX_UPLOAD_MB`, `SHORTS_MAX_SECONDS`
- `ALLOW_SIGNUP=false` — invite-only (create accounts yourself, then turn it off)
- `BRAND_NAME`, `EMAIL_DOMAIN` — rename the account system
- `SPAM_THRESHOLD` (default 5), `DNSBL` — spam sensitivity and blocklists (Spamhaus refuses lookups through big public DNS resolvers like 8.8.8.8; use your ISP's or a local resolver, or set `DNSBL=` to skip)
- `SMS_PROVIDER` and friends — text messages (see Account security)

Data (SQLite databases, signing key, media) lives in each package's `data/` folder — back those up.

## Branding

The look comes from the Mirai brand sheet (`brand/source/mirai-brand-sheet.png`):

- **Colours:** Sky Blue `#5CC8FF` → Lavender `#B49CFF` → Sakura Pink `#FF7EB6` (gradient for buttons and Compose), Deep Indigo `#1A1F3D` (dark mode, email header), Moonlight `#E6EFFF`.
- **Type:** Montserrat for headings and the spaced-out wordmark, Zen Maru Gothic for body text (loaded from Google Fonts; the system font is used if they can't load).
- **Assets** in `brand/`: `svg/emblem.svg` (torii crescent with sakura), `svg/wordmark*.svg`, app icons for Mail / Video / ID / Cloud, PNG app icons (512/192/180), and the night-sky artwork used on the sign-in pages. Copies live in `accounts/public/brand`, `mail/web/public/brand` and `tsunami/web/public/brand`; replace files there to restyle.
- `BRAND_NAME` changes the name shown everywhere (the wordmark is set in Montserrat, so any name works). Tsunami keeps its own name and uses the Mirai video icon.

**Upgrading from Hy:Rain or Minami:** re-run `npm run setup`. It renames the brand to Mirai, and re-running the service installer replaces the old `hyrain`/`minami` service or `HyRain Servers`/`Minami Servers` task, but keeps your existing email domain, DKIM selector and data, so addresses and DNS records keep working. Use `--email-domain` to move to a new domain on purpose.

## Production notes

- **Linux ports below 1024** (25, 143, 465, 587, 993): the systemd installer grants this; when running by hand use `sudo setcap 'cap_net_bind_service=+ep' "$(readlink -f "$(which node)")"`, or keep the default high ports and forward them.
- **Windows:** allow the ports in Windows Defender Firewall (the service installer does this) and, for internet mail, forward them on your router. Windows doesn't restrict low ports.

- Put both servers behind HTTPS (Caddy/nginx), set `COOKIE_SECURE=true` and `TRUST_PROXY=true`. Separate subdomains (e.g. `tsunami.` and `accounts.`) work out of the box.
- Allow large request bodies on the proxy for uploads, and disable buffering for `/api/live/*/events` (SSE).
- Media URLs aren't access-controlled: private/unlisted videos are hidden from listings, but anyone with a direct segment URL could fetch it.

## Not built yet

- Mail: POP3, scheduled send, Exchange ActiveSync/CardDAV contacts sync, server-side Sieve scripts.
- Accounts: phone-call codes and "tap Yes on your phone" prompts.
- Tsunami: notifications, captions, moderation/reporting tools, analytics graphs. Recommendations are deliberately simple.
