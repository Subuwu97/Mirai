// Outgoing account email (recovery codes, verification links, security alerts).
// Points at Mirai Mail's submission port by default; any SMTP provider works (SMTP_URL).
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { esc } from './util.js';

const transport = config.smtpUrl ? nodemailer.createTransport(config.smtpUrl, { tls: { rejectUnauthorized: false } }) : null;

export const mailConfigured = () => !!transport;

function layout({ title, intro, body = '', code, button, footer }) {
  const brand = esc(config.brand);
  return `<!doctype html><html><body style="margin:0;background:#eef3ff;font-family:Montserrat,Segoe UI,Helvetica,Arial,sans-serif;color:#1A1F3D">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #e2e6f3;overflow:hidden" cellpadding="0" cellspacing="0">
<tr><td style="background:#1A1F3D;padding:20px 36px;text-align:center;border-bottom:3px solid #B49CFF">
  <img src="${esc(config.issuer)}/static/brand/emblem-64.png" width="40" height="40" alt="" style="vertical-align:middle;border:0">
  <span style="vertical-align:middle;margin-left:10px;font-size:18px;letter-spacing:6px;color:#F5F7FF;text-transform:uppercase">${brand}</span>
  <span style="vertical-align:middle;font-size:16px;color:#aab3d6">&nbsp;Account</span>
</td></tr>
<tr><td style="padding:24px 36px 8px;text-align:center">
  <h1 style="font-size:22px;font-weight:400;margin:20px 0 4px">${esc(title)}</h1>
</td></tr>
<tr><td style="padding:12px 36px 28px;font-size:14px;line-height:22px;border-top:1px solid #e2e6f3">
  <p>${intro}</p>${body}
  ${code ? `<div style="font-size:36px;letter-spacing:8px;font-weight:500;text-align:center;margin:24px 0">${esc(code)}</div>` : ''}
  ${button ? `<p style="text-align:center;margin:28px 0"><a href="${esc(button.href)}" style="background:#B49CFF;background-image:linear-gradient(100deg,#5CC8FF,#B49CFF 55%,#FF7EB6);color:#1A1F3D;text-decoration:none;padding:11px 26px;border-radius:22px;font-weight:600">${esc(button.label)}</a></p>` : ''}
  <p style="color:#4c5275;font-size:12px">${footer || `You received this email to let you know about important changes to your ${brand} Account and services.`}</p>
</td></tr></table>
<p style="font-size:11px;color:#4c5275">${brand} Account · ${esc(config.issuer)}</p>
</td></tr></table></body></html>`;
}

/** Sends an email; returns true on success. Without SMTP configured, the message is printed to the console. */
export async function sendMail({ to, subject, text, ...tpl }) {
  const recipients = [].concat(to).filter(Boolean);
  if (!recipients.length) return false;
  const html = layout({ title: subject, ...tpl });
  if (!transport) {
    console.log(`\n[mail] (SMTP_URL not set — printing instead of sending)\n  To: ${recipients.join(', ')}\n  Subject: ${subject}\n  ${text}\n`);
    return false;
  }
  try {
    await transport.sendMail({ from: { name: config.brand, address: config.smtpFrom }, to: recipients, subject, text, html });
    return true;
  } catch (e) {
    console.error(`[mail] failed to send "${subject}" to ${recipients.join(', ')}: ${e.message}`);
    return false;
  }
}
