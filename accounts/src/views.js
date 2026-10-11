import { config } from './config.js';
import { esc, fullName, emailOf, pictureOf } from './util.js';

/** The emblem (torii crescent) plus the brand name set as a spaced Montserrat wordmark. */
export const brandMark = (size = 24) => `<img class="mark" src="/static/brand/emblem.svg" width="${size}" height="${size}" alt="">`;
const kanji = () => (config.brandKanji ? `<span class="wm-kanji" lang="ja">${[...config.brandKanji].map(esc).join('<br>')}</span>` : '');
export const wordmark = (suffix = '') =>
  `<span class="wm">${esc(config.brand)}</span>${suffix ? `<span class="wm-sub">${esc(suffix)}</span>` : kanji()}`;

const head = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/brand/app-icon-180.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@300;400;500;600&family=Zen+Maru+Gothic:wght@400;500;700&display=swap">
<link rel="stylesheet" href="/static/accounts.css"></head>`;

/** Centered sign-in style card (sign in, sign up, consent, chooser). */
export function cardPage({ title, heading, sub, body, wide = false }) {
  return `${head(title)}<body class="auth">
<main class="card${wide ? ' wide' : ''}">
  <div class="card-left">
    <div class="brand">${brandMark(44)}${wordmark()}</div>
    <h1>${esc(heading)}</h1>
    ${sub ? `<p class="sub">${sub}</p>` : ''}
  </div>
  <div class="card-right">${body}</div>
</main>
<footer class="auth-foot"><span>${esc(config.brand)} Account</span><span>Help</span><span>Privacy</span><span>Terms</span></footer>
</body></html>`;
}

export const field = ({ name, label, type = 'text', value = '', autocomplete = '', autofocus = false, required = true, error = '' }) => `
<div class="field${error ? ' invalid' : ''}">
  <input id="f-${name}" name="${name}" type="${type}" value="${esc(value)}" placeholder=" "
    ${autocomplete ? `autocomplete="${autocomplete}"` : ''} ${autofocus ? 'autofocus' : ''} ${required ? 'required' : ''}>
  <label for="f-${name}">${esc(label)}</label>
  ${error ? `<div class="err">${errIcon}${esc(error)}</div>` : ''}
</div>`;

export const errIcon = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>`;

export const userChip = (u) => `
<div class="chip"><img src="${esc(pictureOf(u))}" alt=""><span>${esc(emailOf(u))}</span></div>`;

export const continueTo = (clientName) =>
  clientName ? `to continue to <b>${esc(clientName)}</b>` : `with your ${esc(config.brand)} Account`;

// ---------------------------------------------------------------- My Account

const NAV = [
  ['/myaccount', 'Home', 'M12 3 2 12h3v8h6v-6h2v6h6v-8h3z'],
  ['/myaccount/personal-info', 'Personal info', 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4z'],
  ['/myaccount/security', 'Security', 'M12 1 3 5v6c0 5.5 3.8 10.7 9 12 5.2-1.3 9-6.5 9-12V5l-9-4zm0 10.99h7c-.53 4.12-3.28 7.79-7 8.94V12H5V6.3l7-3.11v8.8z'],
  ['/myaccount/connections', 'Connected apps', 'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7a5 5 0 0 0 0 10h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4a5 5 0 0 0 0-10z'],
];

export function accountPage({ user, active, title, body, apps = [], flash = '' }) {
  const nav = NAV.map(([href, label, d]) =>
    `<a href="${href}" class="${href === active ? 'active' : ''}"><svg viewBox="0 0 24 24" width="22" height="22"><path d="${d}"/></svg>${label}</a>`).join('');
  const launcher = apps.map((a) =>
    `<a class="app" href="${esc(a.homepage)}">${a.icon ? `<img src="${esc(a.icon)}" alt="">` : `<span class="app-ph">${esc(a.name[0])}</span>`}<span>${esc(a.name)}</span></a>`).join('');
  return `${head(`${title} – ${config.brand} Account`)}<body class="acct">
<header class="topbar">
  <a class="logo" href="/myaccount">${brandMark(34)}${wordmark('Account')}</a>
  <div class="top-right">
    <details class="pop"><summary title="${esc(config.brand)} apps"><svg viewBox="0 0 24 24" width="24" height="24"><path d="M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm-6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0-6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm4-8a2 2 0 1 0 4 0 2 2 0 0 0-4 0zm-4 2a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/></svg></summary>
      <div class="pop-body apps">${launcher || '<p class="muted">No apps registered yet.</p>'}</div></details>
    <details class="pop"><summary><img class="avatar" src="${esc(pictureOf(user))}" alt="Account"></summary>
      <div class="pop-body acct-menu">
        <div class="em">${esc(emailOf(user))}</div>
        <img class="avatar big" src="${esc(pictureOf(user))}" alt="">
        <div class="hi">Hi, ${esc(user.first_name)}!</div>
        <a class="btn outline" href="/myaccount/personal-info">Manage your account</a>
        <form method="post" action="/signout"><input type="hidden" name="_csrf" value="__CSRF__"><button class="btn text">Sign out</button></form>
      </div></details>
  </div>
</header>
<div class="layout">
  <nav class="side">${nav}</nav>
  <main class="content">${flash ? `<div class="flash">${esc(flash)}</div>` : ''}${body}</main>
</div>
<script>
document.addEventListener('click', e => { document.querySelectorAll('details.pop[open]').forEach(d => { if (!d.contains(e.target)) d.removeAttribute('open'); }); });
</script>
</body></html>`;
}

export const greeting = (user) => `
<section class="hero">
  <div class="hero-art" aria-hidden="true"></div>
  <img class="avatar huge" src="${esc(pictureOf(user))}" alt="">
  <h1>Welcome, ${esc(fullName(user))}</h1>
  <p class="muted">Manage your info, privacy and security to make ${esc(config.brand)} work better for you.</p>
</section>`;
