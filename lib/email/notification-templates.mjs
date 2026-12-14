import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { buildMobileAppSetup, createMobileSetupQrPng, MOBILE_SETUP_QR_FILENAME } from "../mobile-app-setup.mjs";

const defaultName = "Telnyx Contact Center";
const clean = value => String(value || "").replace(/[\r\n\t]+/g, " ").trim();
const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
const image = (data, filename) => ({ data, filename, contentId: filename, contentType: "image/png" });

function ink(background) {
  const [r, g, b] = background.slice(1).match(/../g).map(pair => {
    const n = parseInt(pair, 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}

function uploadedImage(value) {
  if (typeof value !== "string" || value.length > 7_000_000) return null;
  const match = /^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml);base64,([A-Za-z0-9+/=]+)$/i.exec(value);
  return match && Buffer.from(match[1], "base64");
}

async function png(input, width, height) {
  return sharp(input, { limitInputPixels: 16_000_000 }).resize(width, height, { fit: "inside" })
    .png().toBuffer({ resolveWithObject: true });
}

async function logoFor(settings, name) {
  const uri = settings.brand_logo_uri || settings.sidebar_logo_uri;
  const custom = uploadedImage(uri);
  if (!custom && (uri || name !== defaultName)) return null;
  try {
    const input = custom || await readFile(join(process.cwd(), "public", "auth_brand_logo.png"));
    const { data, info } = await png(input, 340, 88);
    return { file: image(data, "brand.png"), width: Math.round(info.width / 2), height: Math.round(info.height / 2), custom: !!custom };
  } catch {
    // A deleted or invalid brand image must not block password recovery.
    return null;
  }
}

const templates = {
  otp: {title:"Your verification code",subject:"Your verification code for",description:"Enter this code in the window where you requested it. Never share it, even with support.",expiry:"This code expires in 5 minutes."},
  approved: {title:"Registration approved",subject:"Registration approved at",description:"Your account is ready. Sign in to finish setup.",action:"Sign in"},
  rejected: {title:"Registration update",subject:"Registration update from",description:"Your registration was declined. Contact your administrator for help."},
  password: {title:"Password changed",subject:"Password changed at",description:"Your password changed. Contact your administrator immediately if this was unexpected."},
  factor: {title:"Verification methods changed",subject:"Security update from",description:"Your verification settings changed. If this was unexpected, contact your administrator immediately."},
  test: {title:"Email configuration test",subject:"Email configuration test for",description:"You received this message because an administrator tested system notifications."},

  invite: {
    title: "Set up your account", subject: "You’re invited to", action: "Set my password",
    description: "Your administrator created an account for you. Choose a password to sign in for the first time.",
    expiry: "This invitation expires in 7 days.", mobile: true,
  },
  reset: {
    title: "Reset your password", subject: "Reset your password for", action: "Reset my password",
    description: "We received a request to reset your password. Use the button below to choose a new one.",
    expiry: "This link expires in 1 hour.",
  },
  activate: {
    title: "Activate your account", subject: "Activate your account at", action: "Activate my account",
    description: "Confirm your email address to finish setting up your account and start working with your team.",
    expiry: "This link expires in 24 hours.", mobile: true,
  },
  visitorActivate: {
    title: "Verify your email", subject: "Verify your email for", action: "Verify my email",
    description: "Confirm your email address to complete your demo registration.",
    expiry: "This link expires in 24 hours.",
  },
  visitor: {
    title: "Your demo is ready", subject: "Your demo is ready at", action: "Open my demo",
    description: "Your email address is verified. Use your personal link to open the demo.",
  },
};

function table(content, attrs = "") {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" ${attrs}>${content}</table>`;
}

async function extraContent({ template, setup, visitor, attachments, muted }) {
  let title, description, links = "", text;
  if (template.mobile) {
    attachments.push(image(await createMobileSetupQrPng(setup.setupLink), MOBILE_SETUP_QR_FILENAME));
    title = "Connect the mobile app";
    description = `Scan with your iPhone or enter <strong style="word-break:break-word">${escape(setup.address)}</strong> in NovumCX for Telnyx.`;
    links = `<a style="color:inherit" href="${escape(setup.setupLink)}">Connect the app</a>`;
    if (setup.installUrl) links += ` &nbsp; <a style="color:inherit" href="${escape(setup.installUrl)}">Install the app</a>`;
    text = [title, setup.address, setup.setupLink, setup.installUrl].filter(Boolean).join("\n");
  } else if (visitor?.qr_code_data_url) {
    const input = uploadedImage(visitor.qr_code_data_url);
    if (!input) return {};
    const qr = await png(input, 400, 400).catch(() => null);
    if (!qr) return {};
    attachments.push(image(qr.data, "demo-qr.png"));
    title = "Open on your phone";
    description = "Scan this code to continue on your mobile device.";
    text = "";
  } else return {};
  const html = table(`<tr>
    <td class="stack" style="padding:20px 0 20px 20px;color:#192124;font-size:14px;line-height:21px">
      <strong style="font-size:16px">${title}</strong><br>${description}
      ${links && `<div style="margin-top:8px;font-weight:bold">${links}</div>`}
    </td>
    <td class="stack" align="center" width="152" style="padding:10px">
      <img width="132" height="132" style="display:block;border-radius:6px" alt="${title}" src="cid:${attachments.at(-1).contentId}">
    </td></tr>`, `bgcolor="${muted}" style="border-radius:12px"`);
  return { html, text };
}

export async function renderNotification({ kind, code, settings = {}, name, url, baseUrl, visitor, installUrl }) {
  const template = templates[kind];
  if(kind==="otp"&&!/^\d{6}$/.test(code))throw Error("Invalid confirmation code");
  const target = new URL(url);
  if (!template || !["https:", "http:"].includes(target.protocol) || target.username || target.password) {
    throw new Error("Invalid account notification link");
  }
  const brand = clean(settings.brand_name).slice(0, 100) || defaultName;
  const colors = settings.theme_colors_hex?.light || {};
  const accent = color(colors["brand-primary"], "#02e3aa");
  const muted = color(colors.muted, "#f2f5f6");
  const background = ink(muted) === "#000000" ? muted : "#f2f5f6";
  const logo = await logoFor(settings, brand);
  const attachments = logo ? [logo.file] : [];
  const setup = template.mobile && buildMobileAppSetup({ baseUrl, organizationName: brand, installUrl });
  const extra = await extraContent({ template, setup, visitor, attachments, muted: background });
  const subject = template.subject + " " + brand;
  const hello = clean(name) ? "Hi " + clean(name) + "," : "Hello,";
  const expiry = kind === "visitor" && Number.isFinite(Date.parse(visitor?.expires_at))
    ? "Access expires on " + new Date(visitor.expires_at).toUTCString() + "." : template.expiry;
  const notice = kind === "reset" ? "If you didn’t request a reset, ignore this email. Your password will stay the same."
    : "If you weren’t expecting this email, you can safely ignore it.";
  const text = [brand, hello, template.description, template.action, template.action && target.href, kind==="otp" && code, expiry, extra.text, notice].filter(Boolean).join("\n\n");
  const logoHtml = logo ? `<img alt="${escape(brand)}" width="${logo.width}" height="${logo.height}" style="display:block;max-width:100%;height:auto" src="cid:brand.png">` : "";
  const header = table(`<tr><td>${logoHtml || `<strong style="font-size:19px">${escape(brand)}</strong>`}</td>
    ${logo && !logo.custom ? '<td align="right" style="color:#ffffff;font-size:14px;font-weight:bold">Contact Center</td>' : ""}</tr>`);
  const card = table(`<tr><td class="pad" bgcolor="${logo && !logo.custom ? "#101b1c" : "#ffffff"}" style="padding:24px 36px;border-bottom:4px solid ${accent};border-radius:16px 16px 0 0">${header}</td></tr>
    <tr><td class="pad" style="padding:34px 36px 30px">
      <h1 style="font-size:28px;line-height:34px;letter-spacing:-0.8px;margin:0 0 22px">${template.title}</h1>
      <p style="font-size:16px;margin:0 0 10px">${escape(hello)}</p>
      <p style="font-size:16px;line-height:25px;margin:0 0 24px;color:#384348">${template.description}</p>
      ${kind==="otp"?`<div style="font:700 32px monospace;letter-spacing:6px;padding:20px;text-align:center;background:${background};border-radius:8px">${code}</div>`:""}
      ${template.action?`<table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="${accent}" style="border-radius:9px;mso-padding-alt:15px 24px">
        <a href="${escape(target.href)}" style="display:inline-block;font-size:16px;font-weight:bold;text-decoration:none;padding:15px 24px;color:${ink(accent)}">${template.action}</a>
      </td></tr></table>`:""}
      ${expiry ? `<p style="font-size:14px;line-height:21px;color:#515e62;margin:14px 0 0">${escape(expiry)}</p>` : ""}
      ${extra.html ? `<div style="margin-top:26px">${extra.html}</div>` : ""}
      <p style="border-top:1px solid #dfe5e6;margin:26px 0 0;padding-top:20px;color:#515e62;font-size:14px;line-height:21px">${notice}</p>
    </td></tr>`, 'bgcolor="#ffffff" style="max-width:568px;border-radius:16px;border:1px solid #dfe5e6;text-align:left"');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escape(subject)}</title><style>@media only screen and (max-width:500px){.pad{padding:22px!important}.stack{display:block!important;width:auto!important;padding:14px!important}.stack+.stack{padding-top:0!important}}</style></head>
    <body style="margin:0;background:${background};color:#142124;font-family:Arial,Helvetica,sans-serif">
      <div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${template.description}</div>
      ${table(`<tr><td align="center" style="padding:32px 12px">
        <!--[if mso]><table role="presentation" width="568"><tr><td><![endif]-->${card}<!--[if mso]></td></tr></table><![endif]-->
        <p style="margin:20px 0 0;color:#515e62;font-size:13px">${escape(brand)} &nbsp;·&nbsp; ${escape(target.host)}</p>
      </td></tr>`, `bgcolor="${background}"`)}
    </body></html>`;
  return { subject, html, text, fromName: brand, attachments };
}
