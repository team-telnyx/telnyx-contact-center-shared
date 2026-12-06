import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'next-intl';
import { ArrowRight, Cable, ChevronDown, Globe, KeyRound, LockKeyhole, ShieldCheck, UserRound } from 'lucide-react';
import { loadUiMessages } from '@/lib/i18n/messages';
import { messageId, normalizeUiLocale } from '@/lib/i18n/locales.mjs';

export const scopeLabels = {
  'cc.help.read': 'Read Contact Center documentation',
  'cc.self.read': 'Read your performance and schedule',
  'cc.supervisor.read': 'View queue activity within your monitoring scope',
  'cc.assistant.analytics.read': 'Read aggregate Telnyx assistant analytics',
  'cc.reports.read': 'Read reports within your scope',
  'cc.reports.export': 'Download report charts and documents',
  'cc.images.generate': 'Generate illustrations with the configured image provider',
  'cc.config.read': 'Read configuration',
  'cc.admin.read': 'Read configuration directories',
  'cc.diagnostics.read': 'Read interaction traces and delivery records',
  'cc.config.propose': 'Propose configuration changes for review',
  'cc.provider.manage': 'Propose changes to connected Telnyx services',
  'cc.admin.propose': 'Propose queue description changes',
  offline_access: 'Keep access between sessions',
  openid: 'Identify your Contact Center account',
};

function logoSource(uri, origin) {
  if (uri && /^data:image\/[^;,]+[;,]/i.test(uri)) return uri;
  if (uri) {
    try {
      const url = new URL(uri, origin);
      if (!url.username && !url.password && (url.origin === origin || url.protocol === 'https:')) return url.href;
    } catch { /* Use the standard sign-in logo. */ }
  }
  return '/auth_brand_logo.png';
}

function darkTheme(settings) {
  const tokens = {};
  for (const name of ['background', 'foreground', 'card', 'muted', 'muted-foreground', 'border', 'brand-primary']) {
    const color = settings?.theme_colors?.dark?.[name] || settings?.theme_colors_hex?.dark?.[name];
    if (typeof color === 'string' && /^(?:#[\da-f]{3,8}|oklch\([\d.\s%/+\-]+\))$/i.test(color)) {
      tokens['--' + name] = color;
    }
  }
  return tokens;
}

export async function sendMcpAuthorization(res, { db, origin, account, client, requested, login, selected, error, redirectUri }) {
  const locale = normalizeUiLocale(account.ui_locale);
  const [settings, messages] = await Promise.all([
    db.query("SELECT brand_name, brand_logo_uri, theme_colors, theme_colors_hex FROM app_settings WHERE id = 'default'"),
    loadUiMessages(locale),
  ]);
  const brand = settings.rows[0];
  const src = logoSource(brand?.brand_logo_uri, origin);
  const translate = createTranslator({ locale, messages, namespace: 'ui' });
  const tUi = (source, values) => translate(messageId(source), values);
  const tools = requested.filter(scope => scope.startsWith('cc.'));
  const sessionScopes = requested.filter(scope => !scope.startsWith('cc.'));
  const title = tUi('Connect {value0}', { value0: client });
  const formHeading = login ? tUi('Confirm your account') : tUi('Choose permissions');
  const imgOrigin = src.startsWith('https://') ? ' ' + new URL(src).origin : '';
  const callbackOrigin = new URL(redirectUri).origin;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('content-security-policy', `default-src 'none'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:${imgOrigin}; form-action 'self' ${callbackOrigin}; frame-ancestors 'none'; base-uri 'none'`);
  const page = (
    <html lang={locale} className="dark" style={darkTheme(brand)}>
      <head>
        <meta charSet="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="dark" /><title>{title + ' · Contact Center'}</title>
        <link rel="stylesheet" href="/mcp-authorization.css" />
      </head>
      <body>
        <header className="masthead">
          <div className="bar">
            <div className="brand"><img src={src} alt={brand?.brand_name || tUi('Brand Logo')} referrerPolicy="no-referrer" /><span>Contact Center</span></div>
            <div className="protocol"><LockKeyhole size={15} />{tUi('MCP authorization')}</div>
          </div>
        </header>
        <main>
          <div className="context">
            <div className="connector-icon"><Cable size={25} strokeWidth={1.7} /></div>
            <h1>{title}</h1>
            <p className="lede">{tUi('This application is requesting access to your Contact Center account.')}</p>
            <dl className="identity">
              <div><dt><UserRound />{tUi('Signed in as')}</dt><dd>{account.username}</dd></div>
              <div><dt><Globe />{tUi('Server')}</dt><dd>{new URL(origin).host}</dd></div>
            </dl>
          </div>
          <form method="post" className="panel" aria-labelledby="form-title">
            <div className="panel-head">
              <h2 id="form-title">{formHeading}</h2>
              <p>{login ? tUi('Continue with this account to choose what the application can access.') : tUi('Enable the permissions you want to grant to {value0}.', { value0: client })}</p>
            </div>
            {error && <p className="error" role="alert">{tUi(error)}</p>}
            {login ? (
              <details className="preview"><summary><ShieldCheck size={18} />{tUi('Requested permissions')}<ChevronDown size={16} className="chevron" /></summary>
                <ul>{requested.map(scope => <li key={scope}>{tUi(scopeLabels[scope])}</li>)}</ul>
              </details>
            ) : (
              <>
                <fieldset className="choices" aria-label={tUi('Tool permissions')}>
                  {tools.map(scope => (
                    <label className="choice" key={scope}>
                      <span>{tUi(scopeLabels[scope])}{scope === 'cc.diagnostics.read' && <small>{tUi('Requires permission to read configuration.')}</small>}</span>
                      <input type="checkbox" role="switch" name="scope" value={scope} defaultChecked={selected ? selected.has(scope) : true} />
                    </label>
                  ))}
                </fieldset>
                {sessionScopes.length > 0 && <div className="session">
                  <h3><KeyRound size={15} />{tUi('Session access')}</h3>
                  <ul>{sessionScopes.map(scope => <li key={scope}>{tUi(scopeLabels[scope])}</li>)}</ul>
                </div>}
              </>
            )}
            <div className="actions">
              <button id="submit" className="primary" name="decision" value="allow">{login ? tUi('Continue as this account') : tUi('Allow access')}<ArrowRight size={16} /></button>
              <button className="secondary" name="decision" value="deny">{tUi('Cancel')}</button>
            </div>
          </form>
        </main>
      </body>
    </html>
  );
  res.status(error ? 400 : 200).end('<!doctype html>' + renderToStaticMarkup(page));
}
