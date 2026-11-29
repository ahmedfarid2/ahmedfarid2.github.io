// scripts/build.mjs
//
// Turns the raw Claude-design export (index.html — a React app that ships React,
// ReactDOM and a 3 MB in-browser Babel compiler and renders client-side) into a
// fast, crawlable, fully static site in dist/.
//
// Strategy: render the export in a real headless browser, then snapshot the
// rendered DOM. Because we capture *output*, this does not depend on Claude
// design's internal bundle format — only on the rendered HTML/CSS — so it keeps
// working across re-exports. The script:
//   • drops React / ReactDOM / Babel-standalone / editor scaffolding entirely
//   • converts <image-slot> custom elements to plain <img> (keeps the photos)
//   • re-embeds blob: fonts as data: URLs so they survive as static assets
//   • fills the placeholder GitHub block with live data fetched at build time
//     (contribution calendar, repo count, pinned repos)
//   • adds a tiny vanilla-JS layer for the nav menu, FAQ accordion, scroll
//     reveal and the Calendly popup (no framework)
//
// The build fails closed: if it cannot produce the full page set and pass every
// gate it exits 1 and writes nothing deployable, so the workflow skips the Pages
// deploy and the last good deploy stays live. There is no raw-export fallback.

import { mkdir, writeFile, copyFile, rm, readdir, readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SITE_URL, LOCATION, LOCATION_LABEL, CONTACT, YEARS_PROSE, SEO, NAV, FLAGSHIP, DRIFT_GUARDS, ANALYTICS, METRICS, CLIENT_QUOTES, CASE_PROVENANCE, PROVENANCE_LABEL, CAPACITY, STUDIO, STUDIO_FOOT } from './site-facts.mjs';
import { inspectPdf, pdfProblems, textFingerprint, PDF_REQUIRED_URIS } from './pdf-check.mjs';
import { faviconSvg, appleIconSvg, badgeSvg, ICON_LINKS } from './brand-mark.mjs';
import { renderChecklist, CHECKLIST_PDF, CHECKLIST_REQUIRED_URIS, CHECKLIST_REQUIRED_TEXT } from './build-checklist.mjs';
import { INSIGHTS, INSIGHTS_INDEX } from './insights.mjs';
import { STUDIO_VOICE } from './studio-voice.mjs';
import { COMPANY } from './company-copy.mjs';
import { BUYER_COPY } from './buyer-copy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'index.html');
const DIST = path.join(ROOT, 'dist');
const GH_USER = 'ahmedfarid2';

// OpenAI / ChatGPT Ads measurement pixel — behind consent, and off unless
// ANALYTICS.adPixelId is set in site-facts.mjs. Off means no pixel and no
// banner anywhere, the standalone pages included (applyShellToStandalonePages
// strips their copy of the loader), and a forbidden-string gate holds it.
//
// It has to be injected here, not just in the export, because this build
// rebuilds the <head> from an explicit allowlist (see `pick(...)` below) —
// anything not on that list is dropped, and a tracking script that silently
// disappears at build time is worse than one that was never installed.
//
// Nothing loads until the visitor says yes. Three of the five locales target
// the EU, where a pixel that sets a first-party cookie needs opt-in consent,
// not opt-out — so the default is off for everyone rather than a guess at
// where the reader is sitting. Declining is one click and is remembered.
//
// The Ads Manager snippet's `debug: true` is deliberately dropped: it logs SDK
// chatter to the console, and the people most likely to open devtools here are
// the engineers this site is meant to impress.
// Pinterest domain verification: lets Pinterest attribute Pins from this site to
// his account. Public by design (it only proves control of the domain). Lives
// here, not in the export, because the head is rebuilt below from an
// allowlist that would drop an unknown <meta>.
const PINTEREST_VERIFY_TAG = '<meta name="p:domain_verify" content="08bdb959e921275dc5041af6f822622a"/>';

const AD_PIXEL_ID = ANALYTICS.adPixelId || '';
if (AD_PIXEL_ID && !/^[A-Za-z0-9_-]{8,64}$/.test(AD_PIXEL_ID)) {
  throw new Error(`[build] ANALYTICS.adPixelId "${AD_PIXEL_ID}" is not a pixel id`);
}
// Where the loader comes from; also what the gate looks for when it is off.
const AD_PIXEL_SRC = 'https://bzrcdn.openai.com/sdk/oaiq.min.js';
// Banner copy per locale. The page language decides; consent behaviour is the
// same everywhere (opt-in, nothing loads until "Allow", choice remembered).
const CONSENT_COPY = {
  en: { label: 'Measurement consent', text: "I'd like to load one advertising-measurement pixel to see which referrals reach this site. Nothing loads unless you agree.", no: 'No thanks', yes: 'Allow' },
  ar: { label: 'الموافقة على القياس', text: 'أودّ تحميل بكسل واحد لقياس الإعلانات لمعرفة مصادر الزيارات التي تصل إلى هذا الموقع. لن يُحمَّل أي شيء ما لم توافق.', no: 'لا، شكرًا', yes: 'أوافق' },
  de: { label: 'Einwilligung zur Messung', text: 'Ich würde gern ein Werbe-Messpixel laden, um zu sehen, über welche Verweise Besucher hierherkommen. Es wird nichts geladen, solange Sie nicht zustimmen.', no: 'Nein, danke', yes: 'Erlauben' },
  es: { label: 'Consentimiento de medición', text: 'Me gustaría cargar un píxel de medición publicitaria para ver qué referencias traen visitas a este sitio. No se carga nada a menos que aceptes.', no: 'No, gracias', yes: 'Permitir' },
  fr: { label: 'Consentement à la mesure', text: "J'aimerais charger un pixel de mesure publicitaire pour voir quelles sources amènent des visiteurs sur ce site. Rien ne se charge sans votre accord.", no: 'Non merci', yes: 'Autoriser' },
};
const adPixel = (lang) => {
  if (!AD_PIXEL_ID) return '';
  const c = CONSENT_COPY[lang] || CONSENT_COPY.en;
  return `<style>
.cbar{position:fixed;left:16px;right:16px;bottom:16px;z-index:9999;margin:0 auto;max-width:640px;
display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;
padding:14px 16px;border-radius:14px;font:400 13.5px/1.5 ui-sans-serif,system-ui,sans-serif;
background:rgba(16,18,22,.94);color:#e7e2d8;border:1px solid rgba(255,255,255,.14);
box-shadow:0 10px 40px rgba(0,0,0,.45)}
.cbar p{margin:0;flex:1 1 300px;min-width:0}
.cbar button{font:inherit;font-weight:600;cursor:pointer;border-radius:99px;padding:8px 16px;
border:1px solid rgba(255,255,255,.18);background:transparent;color:#e7e2d8}
.cbar button.y{background:#E6C8A0;color:#0B0D10;border-color:#E6C8A0}
</style>
<script>(function(){
  var KEY='af-measure-consent';
  function load(){
    if(window.oaiq)return;
    !function(w,d,s,u){var q=function(){q.q.push(arguments)};q.q=[];w.oaiq=q;
      var j=d.createElement(s);j.async=1;j.src=u;var f=d.getElementsByTagName(s)[0];
      f.parentNode.insertBefore(j,f)}(window,document,"script","${AD_PIXEL_SRC}");
    oaiq("init",{pixelId:"${AD_PIXEL_ID}"});
  }
  var saved=null;
  try{saved=localStorage.getItem(KEY)}catch(e){}
  if(saved==='yes'){load();return}
  if(saved==='no')return;
  function ask(){
    var b=document.createElement('div');
    var C=${JSON.stringify(c).replace(/</g, '\\u003c')};
    b.className='cbar';b.setAttribute('role','dialog');b.setAttribute('aria-label',C.label);
    b.lang=document.documentElement.lang||'en';b.dir=document.documentElement.dir||'ltr';
    var p=document.createElement('p');
    p.textContent=C.text;
    function pick(v){try{localStorage.setItem(KEY,v)}catch(e){}b.remove();if(v==='yes')load()}
    var no=document.createElement('button');no.textContent=C.no;no.onclick=function(){pick('no')};
    var yes=document.createElement('button');yes.className='y';yes.textContent=C.yes;yes.onclick=function(){pick('yes')};
    b.appendChild(p);b.appendChild(no);b.appendChild(yes);document.body.appendChild(b);
  }
  if(document.readyState!=='loading')setTimeout(ask,900);
  else document.addEventListener('DOMContentLoaded',function(){setTimeout(ask,900)});
})();</script>`;
};

// Visitor analytics — Umami Cloud, cookieless, so it needs no consent banner
// (unlike the ad pixel above). Nothing loads until ANALYTICS.umamiWebsiteId is
// set in site-facts.mjs. A malformed id stops the build instead of shipping a
// script that silently records nothing.
const UMAMI_ID = ANALYTICS.umamiWebsiteId || '';
if (UMAMI_ID && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(UMAMI_ID)) {
  throw new Error(`[build] ANALYTICS.umamiWebsiteId "${UMAMI_ID}" is not an Umami website id (a UUID)`);
}
const analyticsTag = UMAMI_ID
  ? `<script defer src="https://cloud.umami.is/script.js" data-website-id="${UMAMI_ID}" data-domains="${new URL(SITE_URL).hostname}"></script>`
  : '';

// Source attribution and confirmed-submission events (docs/MEASUREMENT.md),
// on every page, with or without Umami. No cookies and no new service:
//  - The page a visitor arrives on records its campaign tags (utm_*), the
//    referring site and the landing path in sessionStorage (af_src), which
//    the browser clears when the tab closes. A later arrival from outside
//    (tagged link or another site) replaces it; moving between the site's
//    own pages never does, and neither does coming back from FormSubmit or
//    Calendly, which would otherwise overwrite the real source on ?sent=1.
//  - Booking links get those as Calendly's own utm_* parameters (plus where
//    the link sat, from data-umami-event-where), so a booked call shows its
//    source in Calendly. Changed at runtime only: the HTML keeps the plain
//    link the gates check.
//  - Each FormSubmit form's hidden "Source" field gets a one-line summary,
//    which arrives in the enquiry email. It never goes to analytics.
//  - FormSubmit only sends a visitor back to ?sent=1 once it has accepted
//    the message, so that landing is the confirmed submission: it counts
//    once (project-form-sent, demo-sent, checklist-sent), and only if this
//    tab sent that form in the last two hours: the form's submit event
//    (fired only once the browser's validation passes) leaves a note in
//    sessionStorage (af_pending) naming the event, and the return uses it
//    up. Opening a ?sent=1 link directly (a bookmark, a shared thank-you
//    URL) or reloading the thank-you counts nothing. Analytics gets the
//    event name, the page language and the source label, never a name, an
//    address or a message.
//  - A booking made in the Calendly popup is confirmed by the widget itself:
//    it posts calendly.event_scheduled to this page (origin calendly.com
//    only). That counts call-booked with the source label and where the
//    booking link sat. Calendly's payload (event and invitee URIs) is never
//    read or forwarded. A booking made on calendly.com in a new tab (the
//    click before the widget loaded) can't report back; Calendly's own UTM
//    details cover those.
// Values are cut to letters, digits and . _ / - so a tag cannot carry
// anything else into Calendly or the email.
const ATTRIBUTION_JS = `(function(){
var K='af_src',s=null,q=new URLSearchParams(location.search);
function c(v){return String(v||'').replace(/[^A-Za-z0-9._\\/-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60)}
try{s=JSON.parse(sessionStorage.getItem(K)||'null')}catch(e){}
var r='';try{var h=document.referrer&&new URL(document.referrer).hostname;if(h&&h!==location.hostname&&!/(^|\\.)(formsubmit\\.co|calendly\\.com)$/.test(h))r=h.replace(/^www\\./,'')}catch(e){}
var tagged=['utm_source','utm_medium','utm_campaign','utm_content'].some(function(k){return q.get(k)});
if(!s||typeof s!=='object'||tagged||r){
s={src:c(q.get('utm_source')),med:c(q.get('utm_medium')),cmp:c(q.get('utm_campaign')),cnt:c(q.get('utm_content')),ref:c(r),land:c(location.pathname)};
try{sessionStorage.setItem(K,JSON.stringify(s))}catch(e){}
}
var label=s.src||s.ref||'direct';
function track(n,d,done,t){t=t||0;if(window.umami&&typeof window.umami.track==='function'){try{window.umami.track(n,d);if(done)done()}catch(e){}return}if(t<40)setTimeout(function(){track(n,d,done,t+1)},250)}
function run(){
document.querySelectorAll('a[href*="calendly.com/"]').forEach(function(a){
try{var u=new URL(a.getAttribute('href'));
var p={utm_source:label,utm_medium:s.med||(s.src?'':(s.ref?'referral':'none')),utm_campaign:s.cmp,utm_content:c(a.getAttribute('data-umami-event-where')),utm_term:s.land};
for(var k in p)if(p[k])u.searchParams.set(k,p[k]);
a.setAttribute('href',u.toString())}catch(e){}
});
var line=['source: '+label,s.med&&'medium: '+s.med,s.cmp&&'campaign: '+s.cmp,s.cnt&&'content: '+s.cnt,s.ref&&'referrer: '+s.ref,'landed on: '+(s.land||'/'),'sent from: '+c(location.pathname)].filter(Boolean).join(' · ');
document.querySelectorAll('form input[name="Source"]').forEach(function(i){i.value=line});
var path=location.pathname,n=/\\/contact\\/$/.test(path)?'project-form-sent':/\\/demo\\.html$/.test(path)?'demo-sent':/\\/get-checklist\\.html$/.test(path)?'checklist-sent':'';
if(n)document.querySelectorAll('form').forEach(function(f){if(f.querySelector('input[name="Source"]'))f.addEventListener('submit',function(){try{sessionStorage.setItem('af_pending',n+'|'+Date.now())}catch(e){}})});
if(n&&/[?&]sent=1(&|$)/.test(location.search)){
var pend='';try{pend=sessionStorage.getItem('af_pending')||''}catch(e){}
var pp=pend.split('|');
if(pp[0]===n&&Date.now()-(+pp[1]||0)<72e5)track(n,{source:label,lang:document.documentElement.lang||'en'},function(){try{sessionStorage.removeItem('af_pending')}catch(e){}});
}
}
var bookedFrom='';
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href*="calendly.com/"]');if(a)bookedFrom=c(a.getAttribute('data-umami-event-where'))},true);
addEventListener('message',function(e){
if(e.origin!=='https://calendly.com'||!e.data||e.data.event!=='calendly.event_scheduled')return;
track('call-booked',{source:label,where:bookedFrom||'other',lang:document.documentElement.lang||'en'});
});
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run);else run();
})();`;
const attributionTag = `<script>${ATTRIBUTION_JS}</script>`;

// Names the clicks that matter, so analytics can count them: every way to
// book, message or hire, and every project card. Umami reads data-umami-event
// on click; without the script the attributes are inert. Matched on the link
// target, so it survives copy changes and works in every locale.
const CLICK_EVENTS = [
  [/calendly\.com\//, 'book-call'],
  [/^https:\/\/wa\.me\//, 'whatsapp'],
  [/^mailto:/, 'email'],
  [/Ahmed-Farid-CV\.pdf$/, 'cv'],
  [/linkedin\.com\/in\//, 'linkedin'],
  [/\/services\/(#[\w-]*)?$/, 'services'],
  [/checklist/, 'checklist'],
  [/\/demo\.html$/, 'demo'],
];
const PROJECT_HREF = /^(?:\/[a-z]{2})?\/work\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/;
// The nav badge's text "AF" becomes the drawn monogram (scripts/brand-mark.mjs),
// so it matches the favicon instead of falling back to the visitor's own
// monospace font. A re-export that changes the badge markup keeps the text and
// warns rather than failing: the page is still correct, only less polished.
const BRAND_MARK_TEXT = '<span class="brand-mark">AF</span>';
function drawBrandMark(html, lang, key) {
  if (!html.includes(BRAND_MARK_TEXT)) {
    console.warn(`  [${lang}/${key}] ⚠ nav badge markup changed; kept the text "AF" instead of the drawn mark`);
    return html;
  }
  return html.split(BRAND_MARK_TEXT).join(`<span class="brand-mark brand-mark--drawn">${badgeSvg()}</span>`);
}

// Language-switcher links (they carry hreflang) are navigation, not intent, and
// are skipped. Attributes go at the end of the tag so existing attribute order —
// which the routing gate reads — is left exactly as it was.
function tagClicks(html) {
  return html.replace(/<a\b([^>]*?)\shref="([^"]+)"([^>]*)>/g, (tag, _pre, href) => {
    if (/data-umami-event|\shreflang=/.test(tag)) return tag;
    const project = href.match(PROJECT_HREF);
    const attrs = project
      ? ` data-umami-event="project" data-umami-event-project="${project[1]}"`
      : (() => { const hit = CLICK_EVENTS.find(([re]) => re.test(href)); return hit ? ` data-umami-event="${hit[1]}"` : ''; })();
    return attrs ? tag.slice(0, -1) + attrs + '>' : tag;
  });
}

// ── Accessibility & touch baseline ──────────────────────────────────────────
// Shared by every emitted page: the rendered locales get it in their build-fix
// <style>, the standalone pages through the shell step.
const SKIP_LABEL = {
  en: 'Skip to content', ar: 'تخطَّ إلى المحتوى', de: 'Zum Inhalt springen',
  es: 'Saltar al contenido', fr: 'Aller au contenu',
};
const skipLink = (lang) => `<a class="skip-link" href="#main">${SKIP_LABEL[lang] || SKIP_LABEL.en}</a>`;

// First tab stop on every page, off-screen until focused.
const SKIP_CSS =
  '.skip-link{position:fixed;left:12px;top:12px;z-index:10001;padding:10px 16px;border-radius:10px;' +
  'background:#E6C8A0;color:#0B0D10;font:600 14px/1.2 ui-sans-serif,system-ui,sans-serif;' +
  'text-decoration:none;transform:translateY(-200%);transition:transform .15s ease}' +
  '[dir="rtl"] .skip-link{left:auto;right:12px}' +
  '.skip-link:focus{transform:none;outline:2px solid #F4F1EA;outline-offset:2px}' +
  // Focus arrives on <main> programmatically (tabindex=-1); a ring round the
  // whole page would read as a glitch, and the skip link already showed where.
  'main:focus{outline:none}';

const A11Y_CSS = SKIP_CSS +
  // 44×44 is the floor (Apple HIG; Material asks 48). The burger shipped at
  // 36×31 and it is the only way into the navigation on a phone; the drawer's
  // language links were 38px and the wordmark 26px.
  '.nav-burger{min-width:44px;min-height:44px}' +
  '.dl-lang{min-height:44px}' +
  '.brand{min-height:44px}';

// ── Give the standalone pages the site's shell ──────────────────────────────
// demo.html, checklist.html and get-checklist.html carry forms and long-form
// content that do not exist in the Claude-design export, so unlike /services
// they cannot be sliced out of a render. What they can have is the same shell:
// the real nav, the real footer, the real fonts and the real colour tokens,
// lifted out of the freshly built home page so the font hashes and values stay
// tied to the source instead of being copied and left to rot.
//
// Everything lifted is *scoped* under `.site-shell`, the wrapper the nav and
// footer are injected into. The first cut of this merged the two stylesheets
// flat and they fought: both define `.wrap`, the page's 620px reading column
// won, and the footer's four columns shipped squeezed into strips. Scoped, the
// shell always wins inside itself and can never reach the page's own content.

// Split minified CSS into top-level rules by walking brace depth.
function splitCssRules(css) {
  const rules = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    const sel = css.slice(i, open).trim();
    let depth = 1, j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
      j++;
    }
    rules.push({ sel, body: css.slice(open + 1, j - 1) });
    i = j;
  }
  return rules;
}

// `html`, `body` and `:root` describe the page itself. Inside the shell the
// wrapper plays that part, so they collapse onto it instead of leaking out —
// which is also how the design tokens (all declared on `:root`) follow the nav
// and footer across without overwriting the page's own palette.
function scopeSelector(sel, scope) {
  const rest = sel.replace(/^(html|body|:root)\b/, '').trim();
  if (!rest) return scope;
  if (sel === rest) return `${scope} ${rest}`;
  return /^[.#:[]/.test(rest) ? `${scope}${rest}` : `${scope} ${rest}`;
}

function scopeCss(css, scope, keep) {
  let out = '';
  for (const { sel, body } of splitCssRules(css)) {
    if (/^@(media|supports)/i.test(sel)) {
      const inner = scopeCss(body, scope, keep);
      if (inner) out += `${sel}{${inner}}`;
    } else if (/^@(font-face|(-\w+-)?keyframes)/i.test(sel)) {
      out += `${sel}{${body}}`;   // no selectors inside: keep verbatim
    } else if (sel.startsWith('@')) {
      continue;                   // @page, @layer … nothing the shell needs
    } else {
      const parts = sel.split(',').map((x) => x.trim()).filter(Boolean).filter(keep);
      if (!parts.length) continue;
      out += `${parts.map((x) => scopeSelector(x, scope)).join(',')}{${body}}`;
    }
  }
  return out;
}

async function applyShellToStandalonePages() {
  const home = await withLinkedCss(await readFile(path.join(DIST, 'index.html'), 'utf8'));

  const grab = (tag) => {
    const m = home.match(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`));
    return m ? m[0] : '';
  };
  // In-page anchors have to become absolute or they point at sections these
  // pages do not have — which the dead-anchor gate would (correctly) fail on.
  const absolutize = (html) => html.replace(/href="#([^"]*)"/g, (_m, id) => `href="/${id === 'top' ? '' : '#' + id}"`);
  const nav = absolutize(grab('nav'));
  const footer = absolutize(grab('footer'));

  // Which rules to carry: the ones the shell markup can actually match. A rule
  // is kept when every class it names appears in the nav or the footer, so
  // `.foot-grid` and `.brand-mark` come along and the other ~1,500 rules of the
  // home page do not. Element-only rules (`a`, `ul`, `h5`) are kept too — they
  // are what stops the nav links rendering as underlined browser-default blue —
  // and are harmless once scoped.
  const markup = nav + footer;
  const shellClasses = new Set(
    [...markup.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean));
  const keep = (sel) => (sel.match(/\.[A-Za-z0-9_-]+/g) || [])
    .every((c) => shellClasses.has(c.slice(1)));

  const css = [...home.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('');
  const shellCss = scopeCss(css, '.site-shell', keep);

  if (!nav || !footer || !shellCss.trim()) {
    throw Object.assign(new Error(
      '[build] could not lift the nav, footer or shell CSS out of dist/index.html — ' +
      'the standalone pages would ship without the site shell.'), { fatal: true });
  }

  // Nothing here is interactive without the enhancement JS, so the burger and
  // the language globe are hidden rather than shipped inert; below the mobile
  // breakpoint the nav is the wordmark alone, which is still the way back.
  // The nav also stops being fixed: these pages scroll their own content and
  // never allotted it any top padding.
  //
  // The reset underneath it is the other half of the scoping. Scoping stops the
  // shell reaching the page; it does not stop the page reaching the shell, and
  // checklist.html styles bare `li` — so the first pass drew its little tick
  // box beside every link in the footer's four columns. These are deliberately
  // the least specific rules that can win against an unscoped element selector:
  // every real footer rule (`.foot-col ul li`) outranks them and is untouched.
  const extra = '<style>' +
    '.site-shell .nav-burger,.site-shell .nav-mobile,.site-shell .locale{display:none!important}' +
    '.site-shell .nav{position:static}' +
    '.site-shell{display:block}' +
    '.site-shell ul,.site-shell ol{list-style:none;padding:0;margin:0}' +
    '.site-shell li{padding:0;margin:0;border:0;position:static}' +
    // The pages' own headings were Georgia with a gold-italic second half,
    // the formula the rest of the site dropped. Same face and weight as the
    // site's section titles (Geist, from the shell's font faces).
    '#main h1,#main h2,#main h3{font-family:Geist,ui-sans-serif,system-ui,sans-serif;font-weight:500;letter-spacing:-.03em}' +
    '#main h1 em{font-style:normal;color:inherit}' +
    "#main h2 .num{font-family:'JetBrains Mono',ui-monospace,monospace;font-style:normal;font-size:.62em;letter-spacing:0;vertical-align:.2em}" +
    '.site-shell li:before,.site-shell li:after{content:none}' +
    SKIP_CSS +
    '</style>';

  const PAGES = ['demo.html', 'checklist.html', 'get-checklist.html', '404.html', 'privacy/index.html',
    'insights/index.html', ...INSIGHTS.map((a) => `insights/${a.slug}/index.html`)];
  for (const name of PAGES) {
    const file = path.join(DIST, name);
    if (!existsSync(file)) continue;
    let doc = await readFile(file, 'utf8');
    if (doc.includes('data-site-shell')) continue;
    // Their own one-line footer goes: the real one says the same thing and more,
    // and two copyright lines stacked is how the first pass shipped.
    doc = doc.replace(/\s*<footer>[\s\S]*?<\/footer>/, '');
    doc = doc.replace(/\s*<link rel="(?:icon|apple-touch-icon)"[^>]*>/g, '');
    // These pages carry their own copy of the pixel loader (it only runs for a
    // visitor who already said yes on the main site). With the pixel off,
    // nobody can say yes, so the loader goes too.
    if (!AD_PIXEL_ID) {
      const stripped = doc.replace(/\s*<!-- OpenAI \/ ChatGPT Ads[\s\S]*?<\/script>/, '');
      // A re-export that rewords the comment leaves the loader in place; the
      // forbidden-string gate then fails the build, and this says why.
      if (stripped === doc && doc.includes(AD_PIXEL_SRC)) console.warn(`  ⚠ ${name}: pixel loader found but not stripped (its comment changed?)`);
      doc = stripped;
    }
    doc = doc.replace('</head>', `${ICON_LINKS}<style data-site-shell>${shellCss}</style>${extra}${analyticsTag}${attributionTag}</head>`);
    // Skip link first, so it is the first tab stop; its target is each page's
    // own <main class="wrap" id="main">.
    doc = doc.replace(/<body([^>]*)>/, `<body$1>${skipLink('en')}<div class="site-shell">${nav}</div>`);
    doc = doc.replace('</body>', `<div class="site-shell">${footer}</div></body>`);
    doc = tagClicks(doc);
    await writeFile(file, doc, 'utf8');
    console.log(`  shell applied: ${name} (+${Math.round(shellCss.length / 1024)}KB css)`);
  }
}

// ── Final passes over every emitted page ────────────────────────────────────
// Run after the shell step, so the standalone pages are judged with the nav
// and footer they actually ship with. google*.html are verification files and
// are never touched (CLAUDE.md).
async function emittedPages() {
  const out = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'assets') await walk(p); }
      else if (e.name.endsWith('.html') && !/^google[0-9a-f]+\.html$/.test(e.name)) out.push(p);
    }
  };
  await walk(DIST);
  return out.sort();
}

// Blank out <script>/<style> so markup-shaped text inside JS strings (the
// intro builds its overlay from an innerHTML string) is never mistaken for
// the document's own headings.
function maskCode(html) {
  const masks = [];
  const masked = html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, (m) => `\u0000${masks.push(m) - 1}\u0000`);
  return { masked, unmask: (s) => s.replace(/\u0000(\d+)\u0000/g, (_m, i) => masks[+i]) };
}

// Heading levels are how a screen reader user skims a page. The export skips
// them — h2 → h4 in the stack band, h3 → h5 in the footer — and on the
// standalone pages the lifted footer jumps h1 → h3. Re-tagging would move them
// off the CSS that styles them, so the level is corrected with aria-level,
// which is what assistive tech reads. The rule: a heading sits at most one
// level below the heading it falls under; siblings stay siblings.
function fixHeadingOutline(html) {
  const { masked, unmask } = maskCode(html);
  const stack = [];   // { actual, eff } of the headings still "open"
  let changed = 0;
  const out = masked.replace(/<h([1-6])(\s[^>]*)?>/gi, (_tag, lvl, attrs = '') => {
    const actual = +lvl;
    const clean = attrs.replace(/\s+aria-level="\d"/g, '');
    while (stack.length && stack[stack.length - 1].actual >= actual) stack.pop();
    const eff = stack.length ? stack[stack.length - 1].eff + 1 : actual;
    stack.push({ actual, eff });
    if (eff === actual) return `<h${lvl}${clean}>`;
    changed++;
    return `<h${lvl}${clean} aria-level="${eff}">`;
  });
  return { html: unmask(out), changed };
}

// The levels a screen reader will actually announce, in document order.
function announcedHeadingLevels(html) {
  const { masked } = maskCode(html);
  return [...masked.matchAll(/<h([1-6])(\s[^>]*)?>/gi)].map((m) => {
    const aria = /\saria-level="(\d)"/.exec(m[2] || '');
    return aria ? +aria[1] : +m[1];
  });
}

async function fixHeadingOutlines(files) {
  let total = 0;
  for (const f of files) {
    const before = await readFile(f, 'utf8');
    const { html, changed } = fixHeadingOutline(before);
    if (html !== before) await writeFile(f, html, 'utf8');
    total += changed;
  }
  console.log(`  ✓ heading outline: ${total} heading(s) given a corrected aria-level`);
}

// Every <img> pointing at somebody else's server — client logos, and favicons
// through Google's s2 service — is fetched once at build time and served from
// /assets/ext/. A client renaming a logo file no longer takes it off the brand
// wall without anyone noticing, and a visitor's browser no longer reports the
// visit to Google and a dozen client servers. Whatever cannot be fetched stays
// remote, which is exactly how it behaved before: a slow or blocked host
// degrades the page to its old state rather than failing the build.
async function vendorExternalImages(files) {
  const { createHash } = await import('node:crypto');
  const EXT = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp',
    'image/gif': 'gif', 'image/avif': 'avif', 'image/svg+xml': 'svg',
    'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
  };
  const MAX_BYTES = 1.5e6;
  const docs = new Map();
  const urls = new Set();
  for (const f of files) {
    const html = await readFile(f, 'utf8');
    docs.set(f, html);
    for (const m of html.matchAll(/<img\b[^>]*?\ssrc="(https?:\/\/[^"]+)"/gi)) urls.add(m[1]);
  }
  if (!urls.size) return;

  const dir = path.join(DIST, 'assets', 'ext');
  await mkdir(dir, { recursive: true });
  const local = new Map();   // url as written in the HTML → /assets/ext/<file>
  const kept = [];
  const fetchOne = async (attr) => {
    const url = attr.replace(/&amp;/g, '&');
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'follow' });
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const ext = EXT[type];
      if (!res.ok || !ext) throw new Error(`${res.status} ${type || 'no content-type'}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > MAX_BYTES) throw new Error(`${buf.length} bytes`);
      // An <img> cannot run an SVG's script, but the file would also be
      // reachable directly on this origin, where it could. Only inert SVG.
      if (ext === 'svg' && /<script|\son[a-z]+\s*=|javascript:|<foreignObject/i.test(buf.toString('utf8'))) {
        throw new Error('active content in SVG');
      }
      const name = `${createHash('sha1').update(url).digest('hex').slice(0, 12)}.${ext}`;
      await writeFile(path.join(dir, name), buf);
      local.set(attr, `/assets/ext/${name}`);
    } catch (e) {
      kept.push(`${new URL(url).host} (${e.name === 'TimeoutError' ? 'timeout' : e.message || e.cause?.code || e})`);
    }
  };
  const queue = [...urls];
  await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await fetchOne(queue.shift()); }));

  for (const [f, html] of docs) {
    let out = html;
    for (const [attr, file] of local) out = out.split(`src="${attr}"`).join(`src="${file}"`);
    if (out !== html) await writeFile(f, out, 'utf8');
  }
  console.log(`  ✓ external images: ${local.size}/${urls.size} now served from /assets/ext/`);
  if (kept.length) console.log(`    kept remote (unreachable at build time): ${[...new Set(kept)].join(', ')}`);
}

// What the UI/UX audit found missing, kept from coming back. The export is
// replaced wholesale on every design change, so none of the above is safe
// from silently disappearing without a check that knows what it looks like.
async function assertA11yBaseline(files) {
  const problems = [];
  for (const f of files) {
    const rel = path.relative(DIST, f);
    if (rel === '404.html') continue;   // no repeated nav to skip; see its template
    const html = await readFile(f, 'utf8');
    const { masked } = maskCode(html);
    const mains = (masked.match(/<main\b[^>]*\sid="main"/g) || []).length;
    if (mains !== 1) problems.push(`${rel}: ${mains} <main id="main"> (want 1)`);
    const skip = masked.indexOf('class="skip-link" href="#main"');
    const nav = masked.indexOf('<nav');
    if (skip < 0 || (nav >= 0 && skip > nav)) problems.push(`${rel}: skip link missing or not before the nav`);
    const h1 = (masked.match(/<h1[\s>]/g) || []).length;
    if (h1 !== 1) problems.push(`${rel}: ${h1} <h1> (want 1)`);
    const levels = announcedHeadingLevels(html);
    levels.forEach((l, i) => {
      if (i && l > levels[i - 1] + 1) problems.push(`${rel}: heading level jumps ${levels[i - 1]} → ${l}`);
    });
    const faqQ = masked.match(/<button class="faq-q"[^>]*>/g) || [];
    if (faqQ.some((b) => !/aria-expanded=/.test(b))) problems.push(`${rel}: FAQ button without aria-expanded`);
  }
  if (problems.length) {
    throw Object.assign(new Error(`[build] accessibility baseline failed:\n  ${problems.join('\n  ')}`), { fatal: true });
  }
  const checked = files.filter((f) => path.relative(DIST, f) !== '404.html').length;
  console.log(`  ✓ accessibility baseline: ${checked} page(s) — landmark, skip link, one h1, no heading jumps, FAQ state`);
}

// ── Content-transform safety net ────────────────────────────────────────────
// split/join, not String.replace: `replace` with a *string* needle substitutes
// only the first occurrence, which is how a value that appears twice can
// half-survive a transform that looks correct in review.
//
// And it throws. A transform that matches nothing is the failure this exists to
// catch: the export gets replaced wholesale on every design change, so "the
// string moved" is the normal case, not the exotic one.
function mustReplaceAll(source, needle, replacement, { min = 1, label } = {}) {
  const parts = source.split(needle);
  const count = parts.length - 1;
  if (count < min) {
    throw new Error(
      `[build] transform "${label ?? needle}" matched ${count} times, expected >= ${min}. ` +
      'The export probably renamed or reworded this string. Fix the transform, do not skip it.'
    );
  }
  return parts.join(replacement);
}

// Strings that must never reach dist/. `max` is a ceiling across all of dist/,
// `maxPerFile` a ceiling for any single file — not a ban — for the few strings
// allowed a fixed number of times. A string with neither is banned outright.
// Per-file, because a total grows with every page that carries the same block
// (the contact section is on every page) and a total that has to be raised
// each time a page is added stops guarding anything.
//
// Scanned as bytes over the emitted text files rather than through a parsed
// DOM, so a string hiding in an href, a tel: link, a JSON blob or an inline
// script cannot slip past a text-node walk.
const FORBIDDEN = [
  { s: 'Five years', max: 0 },
  { s: '5+ yrs', max: 0 },
  { s: '<em>5+</em>', max: 0 },
  { s: '25,000', max: 0 },
  { s: 'followers on LinkedIn', max: 0 },
  { s: 'OPEN TO RELOCATION', max: 0 },
  { s: 'Open to relocation', max: 0 },
  { s: 'open to relocation', max: 0 },
  // Same claim, different verb — the wording the first sweep missed.
  { s: 'Open to relocate', max: 0 },
  { s: 'No tracking', max: 0 },
  // The ad pixel is off (ANALYTICS.adPixelId empty): no page may load it.
  ...(AD_PIXEL_ID ? [] : [{ s: AD_PIXEL_SRC, max: 0 }]),
  // Calendly does not redirect a renamed user: the old link is a dead page.
  { s: 'calendly.com/ahmedfareed2025', max: 0 },
  // Guards hero, nav and About against the old bare export CTA. The
  // owner-approved client-path CTA is the 30-minute variant below, which does
  // not contain this string; it belongs only in the EN contact block.
  { s: 'Book a scoping call', max: 0 },
  // The contact block carries it once (every page that has one); a second
  // copy is allowed on the EN services page (its pricing CTA) and on EN home
  // (the hero's primary button, by design). The checklist page's call CTA is
  // a third file with one. Each project page is at the ceiling too: its
  // contact block plus the side-column button (.case-cta).
  { s: 'Book a 30-minute scoping call', maxPerFile: 2 },
  // The pricing ladder and the free demo live on /services/ only (all five
  // locales' copies of that page). Banned on every other page — home, /work/,
  // /about/ and the project pages — and expected on the one that owns the
  // offer, so these skip that one file rather than being dropped from the list,
  // which would stop guarding the rest of the site too.
  { s: 'Discuss retainer', max: 0, except: 'services/index.html' },
  { s: 'Scope a build', max: 0, except: 'services/index.html' },
  { s: 'Book a free demo', max: 0, except: 'services/index.html', alsoExcept: ['demo.html'] },
  // /demo.html (the free one-screen demo) is routed to from /services/ and,
  // since Nov 2026 (owner decision: most visitors land on home and never
  // reach /services/), from home's offers and closing block. Nowhere else:
  // /about/, /work/ and the project pages stay on their own jobs. The crawler
  // files (sitemap.xml, lastmod.json, llms.txt) list it without routing anyone.
  { s: 'demo.html', max: 0, except: 'services/index.html',
    alsoExcept: ['demo.html', 'get-checklist.html', 'checklist.html', 'sitemap.xml', 'lastmod.json', 'llms.txt', '404.html',
      'index.html', 'ar/index.html', 'de/index.html', 'es/index.html', 'fr/index.html'] },
  { s: 'fast learner', max: 0 },
  { s: 'adapt to whatever stack', max: 0 },
  { s: 'Available now', max: 0 },
  // No phone number is published (Oct 2026): WhatsApp goes through the
  // Business link, and the work email stays off the personal site.
  { s: '+20 10', max: 0 },
  { s: 'wa.me/20', max: 0 },
  { s: 'tel:+20', max: 0 },
  { s: '+971 58', max: 0 },
  { s: 'wa.me/971', max: 0 },
  { s: 'tel:+971', max: 0 },
  { s: 'a.farid@recoveryadvisers.com', max: 0 },
  // LinkedIn moved to /in/iamahmedfarid; the old slug no longer resolves.
  { s: 'ahmed-farid-b46a5221b', max: 0 },
  // "View CV" used to open a CV uploaded to LinkedIn and frozen there, while
  // "Download CV" served the live PDF — two buttons, two different documents.
  { s: 'single-media-viewer', max: 0 },
  // Facts that drifted before (years, brand count, LinkedIn slug, tracking
  // params). Kept next to the values they protect, in site-facts.mjs.
  ...DRIFT_GUARDS,
];
const forbiddenKey = (f) => f.s ?? String(f.re);
const countForbidden = (body, f) =>
  f.re ? (body.match(f.re) || []).length : body.split(f.s).length - 1;

async function assertNoForbiddenStrings() {
  // .css: the pages’ shared stylesheet lives in /assets/ (externalizeCss).
  const exts = new Set(['.html', '.txt', '.xml', '.json', '.svg', '.css']);
  const counts = new Map(FORBIDDEN.map((f) => [forbiddenKey(f), 0]));
  const where = new Map();
  const perFile = new Map();   // key → [{ rel, n }]
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { await walk(full); continue; }
      if (!exts.has(path.extname(e.name).toLowerCase())) continue;
      const body = await readFile(full, 'utf8');
      const rel = path.relative(DIST, full);
      for (const f of FORBIDDEN) {
        if (f.except && (rel === f.except || rel.endsWith('/' + f.except))) continue;
        if (f.alsoExcept && f.alsoExcept.includes(rel)) continue;
        const n = countForbidden(body, f);
        if (!n) continue;
        const k = forbiddenKey(f);
        counts.set(k, counts.get(k) + n);
        where.set(k, [...(where.get(k) || []), `${rel}×${n}`]);
        perFile.set(k, [...(perFile.get(k) || []), { rel, n }]);
      }
    }
  };
  await walk(DIST);
  // Over the total ceiling, or any one file over its own.
  const total = (f) => f.max ?? (f.maxPerFile == null ? 0 : Infinity);
  const overFiles = (f) => f.maxPerFile == null ? []
    : (perFile.get(forbiddenKey(f)) || []).filter((x) => x.n > f.maxPerFile);
  const bad = FORBIDDEN.filter((f) => counts.get(forbiddenKey(f)) > total(f) || overFiles(f).length);
  if (bad.length) {
    const err = new Error(
      '[build] forbidden strings reached dist/:\n' +
      bad.map((f) => {
        const k = forbiddenKey(f);
        const ceiling = [f.max != null || f.maxPerFile == null ? `max ${total(f)}` : '',
          f.maxPerFile != null ? `max ${f.maxPerFile} per file` : ''].filter(Boolean).join(', ');
        return `   "${k}" — ${counts.get(k)} occurrence(s), ${ceiling} (${(where.get(k) || []).join(', ')})`;
      }).join('\n') +
      '\n   A correction was dropped, or a retired claim came back. Not deploying.'
    );
    // Flagged fatal: a deliberate gate failure, reported by message (no stack).
    err.fatal = true;
    throw err;
  }
  console.log(`  ✓ forbidden-string scan clean (${FORBIDDEN.length} patterns)`);
}

// Moving sections between pages leaves nav items and cross-references pointing
// at anchors that no longer exist on the page being viewed. That failure is
// silent — the link simply does nothing when clicked — so it gets its own gate.
async function assertNoDeadAnchors() {
  const walk = async (dir, out = []) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full, out);
      else if (e.name.endsWith('.html')) out.push(full);
    }
    return out;
  };
  const dead = [];
  for (const file of await walk(DIST)) {
    const body = await readFile(file, 'utf8');
    const ids = new Set([...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of body.matchAll(/href="#([^"]+)"/g)) {
      const target = m[1];
      if (target === 'top' || ids.has(target)) continue;
      dead.push(`${path.relative(DIST, file)} → #${target}`);
    }
  }
  if (dead.length) {
    const err = new Error(
      '[build] in-page links point at anchors that do not exist:\n' +
      [...new Set(dead)].map((d) => `   ${d}`).join('\n') +
      '\n   A section probably moved. Clicking these does nothing, silently.'
    );
    err.fatal = true;
    throw err;
  }
  console.log('  ✓ no dead in-page anchors');
}

// Every locale carries every page type in PAGE_SPECS (home, /services/, …), and
// a visitor who switches language, or follows the footer's services link, must
// stay in the same language and on the same kind of page. Checked against the written
// files (footer link, drawer language links, canonical, hreflang) and, for the
// language menu the export's script builds at runtime, in a browser that sees
// dist/ under the real site origin, so the script takes its production path.
async function assertLocaleRouting(locales) {
  const codes = locales.map((l) => l.lang);
  const target = (code, suffix) => (code === 'en' ? '/' : `/${code}/`) + suffix;
  const bad = [];
  const pagesToCheck = [];
  for (const l of locales) {
    for (const suffix of PAGE_SPECS.map((spec) => spec.suffix)) {
      const page = l.urlPath + suffix;
      const file = path.join(DIST, page, 'index.html');
      if (!existsSync(file)) { bad.push(`${page}: not built`); continue; }
      pagesToCheck.push({ page, code: l.lang, suffix });
      const body = await readFile(file, 'utf8');
      const canon = (body.match(/<link rel="canonical" href="([^"]+)"/) || [])[1];
      if (canon !== SITE_URL + page) bad.push(`${page}: canonical ${canon}`);
      for (const c of codes) {
        if (!body.includes(`<link rel="alternate" hreflang="${c}" href="${SITE_URL}${target(c, suffix)}">`))
          bad.push(`${page}: hreflang ${c} should be ${target(c, suffix)}`);
      }
      if (!body.includes(`<link rel="alternate" hreflang="x-default" href="${SITE_URL}/${suffix}">`))
        bad.push(`${page}: x-default should be /${suffix}`);
      const drawer = [...body.matchAll(/<a class="dl-lang[^"]*" href="([^"]*)" hreflang="([a-z]{2})"/g)];
      const drawerCodes = drawer.map((m) => m[2]).sort().join(',');
      if (drawerCodes !== [...codes].sort().join(',')) bad.push(`${page}: drawer languages [${drawerCodes}], expected [${[...codes].sort()}]`);
      for (const m of drawer)
        if (m[1] !== target(m[2], suffix)) bad.push(`${page}: drawer ${m[2]} → ${m[1]}, expected ${target(m[2], suffix)}`);
      const foot = body.slice(body.indexOf('<footer'));
      const svc = [...foot.matchAll(/href="((?:\/[a-z]{2})?\/services\/)"/g)].map((m) => m[1]);
      if (!svc.length) bad.push(`${page}: footer has no services link`);
      for (const h of svc) if (h !== `${l.urlPath}services/`) bad.push(`${page}: footer services link → ${h}, expected ${l.urlPath}services/`);
    }
  }
  const puppeteer = (await import('puppeteer')).default;
  const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    for (const p of pagesToCheck) {
      const tab = await b.newPage();
      await tab.setRequestInterception(true);
      tab.on('request', async (req) => {
        const u = new URL(req.url());
        if (u.origin !== SITE_URL || req.resourceType() !== 'document') return req.abort();
        const f = path.join(DIST, decodeURIComponent(u.pathname), u.pathname.endsWith('/') ? 'index.html' : '');
        try { req.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: await readFile(f) }); }
        catch { req.respond({ status: 404, body: '' }); }
      });
      await tab.goto(SITE_URL + p.page, { waitUntil: 'domcontentloaded', timeout: 60000 });
      // The export's script builds the menu a few frames after load.
      await tab.waitForSelector('a.locale-item[hreflang], .lang-switch a[hreflang]', { timeout: 8000 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      const menu = await tab.evaluate(() =>
        [...document.querySelectorAll('a.locale-item[hreflang], .lang-switch a[hreflang]')]
          .map((a) => [a.getAttribute('hreflang'), a.getAttribute('href')]));
      await tab.close();
      const menuCodes = menu.map(([c]) => c).sort().join(',');
      if (menuCodes !== [...codes].sort().join(',')) bad.push(`${p.page}: language menu [${menuCodes}], expected [${[...codes].sort()}]`);
      for (const [c, h] of menu) if (h !== target(c, p.suffix)) bad.push(`${p.page}: menu ${c} → ${h}, expected ${target(c, p.suffix)}`);
    }
  } finally { await b.close(); }
  if (bad.length) {
    const err = new Error('[build] locale routing broken:\n' + bad.map((x) => `   ${x}`).join('\n') +
      '\n   A language switch or services link would drop the visitor on the wrong page.');
    err.fatal = true;
    throw err;
  }
  console.log(`  ✓ locale routing: ${pagesToCheck.length} pages — footer services link, language menu + drawer, canonical, hreflang`);
}

// ── Page inventory ──────────────────────────────────────────────────────────
// Every page the build is supposed to write, from the one table that drives it.
function localePages(locales) {
  return locales.flatMap((loc) => PAGE_SPECS.map((spec) => ({
    loc, spec, urlPath: loc.urlPath + spec.suffix,
    rel: path.posix.join(loc.urlPath.slice(1), spec.suffix, 'index.html'),
  })));
}

// Pages are cut from a render, so "a page was written" proves little: the cut
// is where content is lost. This checks the files and the sitemap against the
// table, and — per locale — that every section, case study and FAQ question the
// export holds is published on at least one page.
async function assertPageInventory(locales, coverage) {
  const bad = [];
  const pages = localePages(locales);
  const expected = new Set(pages.map((p) => p.rel));
  for (const p of pages) if (!existsSync(path.join(DIST, p.rel))) bad.push(`${p.rel}: not written`);
  // The hand-written pages that live in a directory (/insights/…) are part of
  // the map too, and must exist just the same.
  for (const p of EXTRA_PAGES.filter((x) => x.path.endsWith('/'))) {
    const rel = `${p.path.slice(1)}index.html`;
    expected.add(rel);
    if (!existsSync(path.join(DIST, rel))) bad.push(`${rel}: not written`);
  }

  const found = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'assets') await walk(full); }
      else if (e.name === 'index.html') found.push(path.relative(DIST, full).split(path.sep).join('/'));
    }
  };
  await walk(DIST);
  for (const f of found) if (!expected.has(f)) bad.push(`${f}: written but not in the page map`);

  const sitemap = await readFile(path.join(DIST, 'sitemap.xml'), 'utf8');
  const listed = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  const want = new Set(sitemapPages(locales).map((x) => SITE_URL + x.path));
  for (const u of want) if (!listed.has(u)) bad.push(`sitemap.xml: missing ${u}`);
  for (const u of listed) if (!want.has(u)) bad.push(`sitemap.xml: unexpected ${u}`);

  const counts = [];
  for (const { lang, shared, snaps } of coverage) {
    const published = (pick) => new Set(snaps.flatMap(pick));
    const keys = published((s) => s.keptKeys);
    const cases = published((s) => s.caseNames);
    const qs = published((s) => s.faq.map((f) => f.q));
    for (const k of new Set(shared.pristineKeys)) if (!keys.has(k)) bad.push(`[${lang}] section "${k || '(unnamed)'}" is on no page`);
    for (const c of new Set(shared.caseNames)) if (!cases.has(c)) bad.push(`[${lang}] case study "${c}" is on no page`);
    for (const q of new Set(shared.faqQs)) if (!qs.has(q)) bad.push(`[${lang}] FAQ question "${q}" is on no page`);
    counts.push(`${new Set(shared.pristineKeys).size}/${new Set(shared.caseNames).size}/${new Set(shared.faqQs).size}`);
  }
  if (bad.length) {
    const err = new Error('[build] page inventory incomplete:\n' + bad.map((x) => `   ${x}`).join('\n') +
      '\n   A page was not written, or a cut dropped content that no other page carries.');
    err.fatal = true;
    throw err;
  }
  console.log(`  ✓ page inventory: ${pages.length} pages (${locales.length} locales × ${PAGE_SPECS.length}), sitemap ${listed.size} URLs; ` +
    `every section, case study and FAQ question is published (${[...new Set(counts)].join(' | ')} per locale)`);
}

// Every link that stays on this site has to land somewhere: a file in dist/,
// and — when it names a fragment — an id in that file. The dead-anchor gate
// covers `#id` on the same page; this covers `/path/` and `/path/#id`, which is
// what pages cut from one render link each other with.
async function assertInternalLinks(files, locales = []) {
  const idsCache = new Map();
  const idsOf = async (file) => {
    if (!idsCache.has(file)) {
      const { masked } = maskCode(await readFile(file, 'utf8'));
      idsCache.set(file, new Set([...masked.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
    }
    return idsCache.get(file);
  };
  const resolveFile = (pathname) => {
    let p;
    try { p = decodeURIComponent(pathname); } catch { return null; }
    const abs = path.join(DIST, p);
    if (abs !== DIST && !abs.startsWith(DIST + path.sep)) return null;
    const isFile = (f) => existsSync(f) && statSync(f).isFile();
    if (!p.endsWith('/') && isFile(abs)) return abs;
    const index = path.join(abs, 'index.html');
    return isFile(index) ? index : null;
  };
  const dead = [];
  let checked = 0;
  for (const f of files) {
    const { masked } = maskCode(await readFile(f, 'utf8'));
    const rel = path.relative(DIST, f);
    for (const m of masked.matchAll(/\shref="([^"]*)"/g)) {
      let href = m[1].replace(/&amp;/g, '&');
      if (href.startsWith(SITE_URL + '/') || href === SITE_URL) href = href.slice(SITE_URL.length) || '/';
      if (!href.startsWith('/') || href.startsWith('//')) continue;
      checked += 1;
      const [pathAndQuery, fragment] = href.split('#');
      const target = resolveFile(pathAndQuery.split('?')[0]);
      if (!target) { dead.push(`${rel} → ${href} (no such file)`); continue; }
      if (fragment && fragment !== 'top' && target.endsWith('.html') && !(await idsOf(target)).has(fragment))
        dead.push(`${rel} → ${href} (no #${fragment} in ${path.relative(DIST, target)})`);
    }
  }
  // Every page's forwarding of old deep links (redirectsFor): each id must be
  // on the page it forwards to, in every locale.
  const forwards = new Map(PAGE_SPECS.flatMap((spec) => Object.entries(redirectsFor(spec))).map(([id, suffix]) => [`${id} ${suffix}`, [id, suffix]]));
  for (const l of locales) {
    for (const [id, suffix] of forwards.values()) {
      const target = path.join(DIST, l.urlPath, suffix, 'index.html');
      const ids = existsSync(target) ? await idsOf(target) : new Set();
      if (!ids.has(id)) dead.push(`redirect #${id} → ${l.urlPath}${suffix} (no #${id} there)`);
    }
  }
  if (dead.length) {
    const err = new Error('[build] internal links point at nothing:\n' +
      [...new Set(dead)].map((d) => `   ${d}`).join('\n') +
      '\n   A page or section moved. Clicking these lands on a 404 or the top of the wrong page.');
    err.fatal = true;
    throw err;
  }
  console.log(`  ✓ internal links: ${checked} on-site href(s) all resolve — to a file, and to an id where they name one; ` +
    `${forwards.size} legacy #id redirect(s) land on a page that has the id`);
}

// Each page type has a job, and the file is where a cut can quietly get it
// wrong: the order of the contact paths, the four-link navigation, the cards
// that reach the project pages, the one h1, the structured data. Checked on the
// written pages, from the same table that drives them.
const LD_TYPES = {
  service: 'ProfessionalService', project: 'CreativeWork', profile: 'ProfilePage', aboutpage: 'AboutPage',
  collection: 'CollectionPage', breadcrumb: 'BreadcrumbList', faq: 'FAQPage', contactpage: 'ContactPage',
};
async function assertPageRoles(locales) {
  const bad = [];
  const pages = localePages(locales);
  for (const { loc, spec, urlPath, rel } of pages) {
    const body = await readFile(path.join(DIST, rel), 'utf8');
    const { masked } = maskCode(body);
    // The navigation: exactly these four links, in this order.
    const navBlock = (masked.match(/<div class="nav-links">([\s\S]*?)<\/div>/) || [])[1] || '';
    const navHrefs = [...navBlock.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);
    const wantNav = ['work/', 'services/', 'about/', 'contact/'].map((p) => `${loc.urlPath}${p}`);
    if (navHrefs.join(' ') !== wantNav.join(' ')) bad.push(`${urlPath}: nav links [${navHrefs.join(', ')}], expected [${wantNav.join(', ')}]`);
    // Who the contact block addresses first.
    const at = masked.indexOf('class="contact-path"');
    const end = (() => {
      const next = masked.indexOf('class="contact-path"', at + 1);
      return next > 0 ? next : masked.indexOf('</section>', at);
    })();
    const first = at < 0 ? '' : masked.slice(at, end);
    const wantFirst = spec.contactFirst === 'project' ? CONTACT.calendly : CONTACT.cv;
    if (!first.includes(wantFirst)) bad.push(`${urlPath}: the first contact path should be the ${spec.contactFirst === 'project' ? 'project (scoping call)' : 'hiring (CV)'} path`);
    // Home opens on the project path: no CV in the hero.
    if (spec.key === 'home') {
      const top = masked.indexOf('id="top"');
      const topEnd = masked.indexOf('</section>', top);
      if (top < 0) bad.push(`${urlPath}: no #top hero`);
      else if (masked.slice(top, topEnd).includes('Ahmed-Farid-CV.pdf')) bad.push(`${urlPath}: the hero links to the CV`);
    }
    // Cards to the five project pages.
    if (spec.work === 'teaser') {
      const cards = masked.match(/<a [^>]*data-flagship="[^"]*"[^>]*>/g) || [];
      for (const f of FLAGSHIP) {
        if (!cards.some((c) => c.includes(`href="${loc.urlPath}work/${f.slug}/"`) && c.includes(`data-flagship="${f.slug}"`)))
          bad.push(`${urlPath}: no card linking to ${loc.urlPath}work/${f.slug}/`);
      }
    }
    // Every case says who it was built for (CASE_PROVENANCE): one label per
    // case number, and one per project card.
    if (spec.work) {
      const nums = (masked.match(/class="case-num"/g) || []).length;
      const provs = (masked.match(/class="case-prov"/g) || []).length;
      if (nums !== provs) bad.push(`${urlPath}: ${nums} case(s) but ${provs} provenance label(s) — add the missing case to CASE_PROVENANCE`);
      const cards = (masked.match(/data-flagship="/g) || []).length;
      const cardProvs = (masked.match(/class="writing-card-prov"/g) || []).length;
      if (cards !== cardProvs) bad.push(`${urlPath}: ${cards} project card(s) but ${cardProvs} provenance label(s)`);
    }
    // Every testimonial card says whose it is (client project or in-house
    // role): an employer's praise never reads as a client's (STUDIO-SPEC R1).
    {
      const tests = (masked.match(/class="test(?:\s[^"]*)?"/g) || []).length;
      const testProvs = (masked.match(/class="test-prov"/g) || []).length;
      if (tests !== testProvs) bad.push(`${urlPath}: ${tests} testimonial card(s) but ${testProvs} provenance label(s)`);
    }
    // A project page's one h1 is the case name.
    if (spec.work === 'single') {
      const h1 = ((masked.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
      if (h1 !== spec.flagship.name) bad.push(`${urlPath}: h1 is "${h1}", expected "${spec.flagship.name}"`);
    }
    // Structured data: the types this page type owns, and no others.
    const want = new Set(['Person', 'WebSite', ...spec.ld.map((k) => LD_TYPES[k]).filter(Boolean)]);
    const got = new Set();
    for (const m of body.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try { for (const o of [].concat(JSON.parse(m[1]))) got.add(o['@type']); }
      catch { bad.push(`${urlPath}: a JSON-LD block does not parse`); }
    }
    const diff = [...want].filter((t) => !got.has(t)).map((t) => `missing ${t}`)
      .concat([...got].filter((t) => !want.has(t)).map((t) => `unexpected ${t}`));
    if (diff.length) bad.push(`${urlPath}: JSON-LD types — ${diff.join(', ')}`);
  }
  if (bad.length) {
    const err = new Error('[build] page roles broken:\n' + bad.map((x) => `   ${x}`).join('\n') +
      '\n   A page no longer does the job its type is for.');
    err.fatal = true;
    throw err;
  }
  console.log(`  ✓ page roles: ${pages.length} pages — four-link nav, contact order, project cards, provenance labels (cases and testimonials), one h1, JSON-LD types`);
}

// What search engines and share cards read: the title and description of every
// locale page and /insights/ page, and its structured data. Limits are what a result snippet shows
// before cutting; uniqueness is what keeps 50 pages from competing as one.
const HEAD_LIMITS = { title: 80, description: 170 };
async function assertHeadMeta(locales) {
  const bad = [];
  const attr = (s) => String(s ?? '').replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const seen = { title: new Map(), description: new Map() };
  let blocks = 0;
  const insights = EXTRA_PAGES.filter((p) => p.path.startsWith('/insights/')).map((p) => ({ urlPath: p.path, rel: `${p.path.slice(1)}index.html` }));
  for (const { urlPath, rel } of [...localePages(locales), ...insights]) {
    const body = await readFile(path.join(DIST, rel), 'utf8');
    const head = {
      title: attr((body.match(/<title>([\s\S]*?)<\/title>/) || [])[1]),
      description: attr((body.match(/<meta name="description" content="([^"]*)"/) || [])[1]),
    };
    for (const k of ['title', 'description']) {
      if (!head[k]) { bad.push(`${urlPath}: no ${k}`); continue; }
      if (head[k].length > HEAD_LIMITS[k]) bad.push(`${urlPath}: ${k} is ${head[k].length} chars (max ${HEAD_LIMITS[k]})`);
      if (seen[k].has(head[k])) bad.push(`${urlPath}: ${k} duplicates ${seen[k].get(head[k])}`);
      else seen[k].set(head[k], urlPath);
    }
    for (const m of body.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      blocks += 1;
      try { JSON.parse(m[1]); } catch { bad.push(`${urlPath}: a JSON-LD block does not parse`); }
      // A "<" inside a JSON string can close the <script> early.
      if (m[1].includes('<')) bad.push(`${urlPath}: a JSON-LD block holds a raw "<" (escape it as \\u003c)`);
    }
  }
  if (bad.length) {
    const err = new Error('[build] page head or structured data broken:\n' + bad.map((x) => `   ${x}`).join('\n'));
    err.fatal = true;
    throw err;
  }
  console.log(`  ✓ page heads: ${seen.title.size} unique titles (≤${HEAD_LIMITS.title}) and descriptions (≤${HEAD_LIMITS.description}); ${blocks} JSON-LD blocks parse and are script-safe`);
}

// Every PDF the site serves (the CV, the checklist) is read the way a visitor
// sees it — visible text and link targets — because the HTML forbidden-string
// scan cannot look inside a PDF. The checklist is also re-rendered from its
// source: if the committed PDF no longer says what the source says, it was
// replaced by hand or not rebuilt, and the deploy stops.
async function assertPublicPdfs() {
  // Any error in here — not just a failed check, but a Chrome launch or a
  // parse error — must stop the deploy. Flagged fatal so it is reported by
  // message, like every other gate.
  try { await checkPublicPdfs(); } catch (e) { e.fatal = true; throw e; }
}
async function checkPublicPdfs() {
  const pdfs = (await readdir(DIST)).filter((f) => f.toLowerCase().endsWith('.pdf'));
  const bad = [];
  // The repo's lead-magnet/ copy is handed out too; hold it to the same rules.
  const leadCopy = path.join(ROOT, 'lead-magnet', CHECKLIST_PDF);
  if (existsSync(leadCopy)) {
    for (const p of pdfProblems(await inspectPdf(leadCopy), { requireUris: CHECKLIST_REQUIRED_URIS, requireText: CHECKLIST_REQUIRED_TEXT }))
      bad.push(`lead-magnet/${CHECKLIST_PDF}: ${p}`);
  }
  for (const f of pdfs) {
    const info = await inspectPdf(path.join(DIST, f));
    const isChecklist = f === CHECKLIST_PDF;
    const problems = pdfProblems(info, isChecklist
      ? { requireUris: CHECKLIST_REQUIRED_URIS, requireText: CHECKLIST_REQUIRED_TEXT }
      : { requireUris: PDF_REQUIRED_URIS });
    for (const p of problems) bad.push(`${f}: ${p}`);
    if (isChecklist) {
      const puppeteer = (await import('puppeteer')).default;
      const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
      let fresh;
      try { fresh = await inspectPdf(await renderChecklist(b)); } finally { await b.close(); }
      const sameText = textFingerprint(fresh.text) === textFingerprint(info.text);
      const sameLinks = [...fresh.uris].sort().join(' ') === [...info.uris].sort().join(' ');
      if (!sameText || !sameLinks) bad.push(`${f}: out of date with lead-magnet source (${sameText ? 'links' : 'text'} differ) — run npm run checklist:build`);
    }
  }
  if (!pdfs.includes(CHECKLIST_PDF)) bad.push(`${CHECKLIST_PDF} missing from dist/`);
  if (bad.length) {
    const err = new Error('[build] public PDF check failed:\n' + bad.map((x) => `   ${x}`).join('\n'));
    err.fatal = true;
    throw err;
  }
  console.log(`  ✓ public PDFs: ${pdfs.join(', ')} — text + links clean; checklist matches its source`);
}

// ── Locale discovery (by convention) ────────────────────────────────────────
// English lives in the root export `index.html` and builds to dist/ root.
// Any sibling matching `index.<code>.html` (two-letter ISO code) is a
// translation and builds to dist/<code>/index.html. Direction is RTL for
// Arabic, LTR otherwise. This is purely file-name driven, so adding a new
// language is "drop in index.fr.html, rebuild" — zero pipeline edits.
async function discoverLocales() {
  const entries = await readdir(ROOT, { withFileTypes: true });
  const locales = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const m = /^index\.([a-z]{2})\.html$/.exec(e.name);
    if (!m) continue;
    const code = m[1];
    locales.push({
      lang: code,
      dir: code === 'ar' ? 'rtl' : 'ltr',
      urlPath: `/${code}/`,
      src: path.join(ROOT, e.name),
      outDir: path.join(DIST, code),
    });
  }
  // English is always first / the default.
  locales.unshift({ lang: 'en', dir: 'ltr', urlPath: '/', src: SRC, outDir: DIST });
  // Stable, deterministic order: English then the rest alphabetically.
  return [locales[0], ...locales.slice(1).sort((a, b) => a.lang.localeCompare(b.lang))];
}

// Static-asset files (anything that isn't the source HTML or repo plumbing)
// that should be copied verbatim into dist/, e.g. the CV PDF.
async function copyStaticAssets() {
  const entries = await readdir(ROOT, { withFileTypes: true });
  for (const e of entries) {
    if (!e.isFile()) continue;
    const name = e.name;
    if (name === 'index.html') continue;
    if (/^index\.[a-z]{2}\.html$/.test(name)) continue; // locale source exports
    if (name.startsWith('.')) continue;
    if (/\.(md)$/i.test(name)) continue;
    if (name === 'package.json' || name === 'package-lock.json') continue;
    await copyFile(path.join(ROOT, name), path.join(DIST, name));
    console.log('  copied asset:', name);
  }
}

// Fetch real GitHub data at build time to fill the custom GitHub section.
// REST works unauthenticated (rate-limited); the contribution calendar needs a
// token via GraphQL — GITHUB_TOKEN is provided automatically in GitHub Actions.
// Any failure returns nulls and the build leaves that part of the design as-is.
async function fetchGitHub() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const headers = { 'User-Agent': 'af-portfolio-build', Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const out = { publicRepos: null, followers: null, calendar: null, pinned: null };

  try {
    const r = await fetch(`https://api.github.com/users/${GH_USER}`, { headers });
    if (r.ok) {
      const j = await r.json();
      out.publicRepos = j.public_repos;
      out.followers = j.followers;
    } else {
      console.log(`  (GitHub REST returned ${r.status} — keeping placeholder counts)`);
    }
  } catch (e) {
    console.log('  (GitHub REST unreachable — keeping placeholder counts)');
  }

  if (token) {
    try {
      // pinnedItems comes from the same authenticated GraphQL call as the
      // heatmap. The repo cards used to be a hand-maintained list in the design
      // export, which went stale every time the pins were rearranged on GitHub
      // — twice in one week. Reading them live means the section can never drift
      // again, and it costs nothing extra: same request, one more field.
      const query =
        'query($l:String!){user(login:$l){' +
        'contributionsCollection{contributionCalendar{weeks{contributionDays{contributionCount}}}}' +
        'pinnedItems(first:6,types:REPOSITORY){nodes{... on Repository{' +
        'name description isPrivate url primaryLanguage{name}}}}' +
        '}}';
      const r = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { l: GH_USER } }),
      });
      if (r.ok) {
        const j = await r.json();
        const pins = j?.data?.user?.pinnedItems?.nodes || [];
        if (pins.length) {
          out.pinned = pins.filter(Boolean).map((p) => ({
            name: p.name,
            desc: p.description || '',
            lang: p.primaryLanguage?.name || '',
            vis: p.isPrivate ? 'Private' : 'Public',
            url: p.url,
          }));
        }
        const weeks = j?.data?.user?.contributionsCollection?.contributionCalendar?.weeks || [];
        const counts = [];
        for (const w of weeks) for (const d of w.contributionDays) counts.push(d.contributionCount);
        if (counts.length) {
          const max = Math.max(1, ...counts);
          out.calendar = counts.map((c) => {
            if (c <= 0) return 0;
            const r2 = c / max;
            if (r2 <= 0.25) return 1;
            if (r2 <= 0.5) return 2;
            if (r2 <= 0.75) return 3;
            return 4;
          });
        }
      } else {
        console.log(`  (GitHub GraphQL returned ${r.status} — no heatmap on /about/)`);
      }
    } catch (e) {
      console.log('  (GitHub GraphQL unreachable — no heatmap on /about/)');
    }
  } else {
    console.log('  (no GITHUB_TOKEN — no heatmap on /about/; CI sets one for real data)');
  }

  return out;
}

// Pull the original vanilla "UI/UX enhancement layer" out of the export's
// asset bundle so the static build keeps the exact same effects as Claude
// design (cursor ring, Personalize palette, spotlight, tilt, magnetic buttons,
// parallax, count-up, scroll progress, intro loader, heatmap ripple, etc.).
// Found by content signature rather than asset id, so it survives re-exports.
async function extractEnhancementLayer() {
  const zlib = await import('node:zlib');
  const raw = (await import('node:fs')).readFileSync(SRC, 'utf8');
  // The bundle is a single JSON object mapping asset-id → { mime, compressed, data(base64) }.
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (s.length < 200 || s[0] !== '{') continue;
    let obj;
    try { obj = JSON.parse(s); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;
    const first = Object.values(obj)[0];
    if (!first || typeof first !== 'object' || !('data' in first)) continue;
    for (const asset of Object.values(obj)) {
      const mime = asset.mime || '';
      if (!/javascript/.test(mime)) continue;
      let buf;
      try {
        buf = Buffer.from(asset.data, 'base64');
        if (asset.compressed) buf = zlib.gunzipSync(buf);
      } catch { continue; }
      const text = buf.toString('utf8');
      if (text.includes('cursorRing') && text.includes('palettePicker')) {
        return text;
      }
    }
  }
  return null;
}

// Hand-written pages that live outside the design export. They are copied
// into dist/ by copyStaticAssets, but nothing else would put them in the
// sitemap. /demo.html gets the higher priority of the two: it is the page a
// conversion actually happens on.
//
// The checklist is public on purpose: it's the strongest topical content on
// the site, it targets exactly the people who hire for this work, and it ends
// in a "Book a call" CTA. Ranking and being cited by AI assistants is worth
// more here than gating it behind the capture form (which stays the primary
// path from the site and from LinkedIn).
const EXTRA_PAGES = [
  { path: '/demo.html', priority: '0.9', changefreq: 'monthly' },
  { path: '/checklist.html', priority: '0.8', changefreq: 'yearly' },
  { path: '/insights/', priority: '0.7', changefreq: 'monthly' },
  { path: '/privacy/', priority: '0.2', changefreq: 'yearly' },
  ...INSIGHTS.map((a) => ({ path: `/insights/${a.slug}/`, priority: '0.7', changefreq: 'yearly' })),
];

// Every URL the sitemap lists, in order: the locale homes, the hand-written
// pages, then every other page type per locale. Each page type exists once per
// locale with its own canonical, so each is listed. The inventory gate reads
// the same list.
function sitemapPages(locales, specs = PAGE_SPECS) {
  const own = (spec) => locales.map((l, i) => ({
    path: `${l.urlPath}${spec.suffix}`,
    priority: i === 0 && spec.primaryPriority ? spec.primaryPriority : spec.priority,
    changefreq: 'monthly',
  }));
  return [
    ...specs.filter((s) => s.key === 'home').flatMap(own),
    ...EXTRA_PAGES,
    ...specs.filter((s) => s.key !== 'home').flatMap(own),
  ];
}

// ── /insights/: engineering write-ups (scripts/insights.mjs) ──────────────────
// Standalone English pages like demo.html and checklist.html: written here,
// then given the site's nav, footer and fonts by applyShellToStandalonePages.
// Each article links to the case study it comes from, and that case study
// links back (the project-page pass); the footer links the index.
const INSIGHT_CSS =
  ':root{color-scheme:dark}*{box-sizing:border-box}' +
  'body{margin:0;background:#0B0D10;color:#F4F1EA;font-family:Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.6;-webkit-font-smoothing:antialiased}' +
  '.ins{max-width:760px;margin:0 auto;padding:56px 24px 88px}.ins a{color:#E6C8A0}' +
  '.crumbs ol{display:flex;flex-wrap:wrap;gap:8px;list-style:none;margin:0 0 32px;padding:0;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12px;color:#8b857b}' +
  '.crumbs li+li::before{content:"/";margin-right:8px}.crumbs a{color:#a8a297;text-decoration:none}' +
  '.eyebrow{margin:0 0 18px;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12px;letter-spacing:.18em;text-transform:uppercase;color:#a8a297}' +
  '.dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:#E6C8A0;margin-right:10px;vertical-align:middle}' +
  '.ins h1{margin:0;font-size:clamp(34px,6vw,54px);line-height:1.05;letter-spacing:-.03em;font-weight:500}' +
  '.lede{margin:22px 0 0;font-size:19px;line-height:1.55;color:#c9c3b8}' +
  '.byline{margin:16px 0 0;font-size:14px;color:#8b857b}' +
  '.prose{margin-top:40px;font-size:17px;color:#e7e2d8}' +
  '.prose h2{margin:44px 0 12px;font-size:26px;line-height:1.2;font-weight:500;color:#F4F1EA}' +
  '.prose p{margin:0 0 18px}.prose ul{margin:0 0 18px;padding-left:22px}.prose li{margin:8px 0}' +
  '.prose b{color:#F4F1EA;font-weight:600}' +
  '.prose pre{margin:0 0 22px;padding:18px 20px;overflow-x:auto;background:#12151a;border:1px solid rgba(255,255,255,.1);border-radius:12px;font-size:13.5px;line-height:1.55}' +
  '.prose code{font-family:"JetBrains Mono",ui-monospace,monospace;color:#e7e2d8}' +
  '.ins-cta{margin-top:52px;padding:28px 30px;border:1px solid rgba(230,200,160,.28);border-radius:16px;background:linear-gradient(180deg,rgba(230,200,160,.10),rgba(230,200,160,.03))}' +
  '.ins-cta h2{margin:0 0 10px;font-size:22px;font-weight:500}.ins-cta p{margin:0;color:#c9c3b8}' +
  '.ins-cta .btns{display:flex;flex-wrap:wrap;gap:12px;margin-top:18px}' +
  '.ins-cta .btns a{padding:11px 22px;border-radius:99px;text-decoration:none;font-weight:600;font-size:14px;background:#E6C8A0;color:#0B0D10}' +
  '.ins-cta .btns a.ghost{background:transparent;color:#F4F1EA;border:1px solid rgba(255,255,255,.18)}' +
  '.ins-list{list-style:none;margin:40px 0 0;padding:0;display:grid;gap:16px}' +
  '.ins-list li{padding:24px 26px;border:1px solid rgba(255,255,255,.1);border-radius:14px;background:rgba(255,255,255,.02)}' +
  '.ins-list h2{margin:0;font-size:22px;line-height:1.25;font-weight:500}.ins-list h2 a{color:#F4F1EA;text-decoration:none}.ins-list h2 a:hover{color:#E6C8A0}' +
  '.ins-list p{margin:10px 0 0;color:#c9c3b8;font-size:15.5px}' +
  '.ins-list .meta{margin-top:12px;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12px;color:#8b857b}';

const insightEsc = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const insightDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

function insightPage({ url, title, description, ogImage, ogAlt, type, published, ld, main }) {
  const meta = [
    `<title>${insightEsc(title)}</title>`,
    `<meta name="description" content="${insightEsc(description)}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:type" content="${type}">`,
    `<meta property="og:site_name" content="${STUDIO.name}">`,
    `<meta property="og:title" content="${insightEsc(title)}">`,
    `<meta property="og:description" content="${insightEsc(description)}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${ogImage}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${insightEsc(ogAlt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${insightEsc(title)}">`,
    `<meta name="twitter:description" content="${insightEsc(description)}">`,
    `<meta name="twitter:image" content="${ogImage}">`,
    published ? `<meta property="article:published_time" content="${published}">` : '',
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`,
  ].filter(Boolean).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n${meta}\n<style>${INSIGHT_CSS}</style></head>\n` +
    `<body>\n<main class="ins" id="main" tabindex="-1">\n${main}\n</main>\n</body></html>\n`;
}

async function writeInsights() {
  const person = { '@type': 'Person', '@id': `${SITE_URL}/#person`, name: 'Ahmed Farid', url: `${SITE_URL}/about/` };
  const indexUrl = `${SITE_URL}/insights/`;
  const crumb = (items) => ({
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })),
  });
  for (const a of INSIGHTS) {
    const f = FLAGSHIP.find((x) => x.slug === a.related);
    if (!f) throw Object.assign(new Error(`[build] insight ${a.slug}: related "${a.related}" is not a FLAGSHIP slug`), { fatal: true });
    const url = `${SITE_URL}/insights/${a.slug}/`;
    const ogImage = `${SITE_URL}/og-${f.slug}.png`;
    const ld = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'TechArticle', '@id': `${url}#article`, headline: a.title, description: a.description,
          datePublished: a.datePublished, dateModified: a.dateModified || a.datePublished, inLanguage: 'en',
          author: person, publisher: person, mainEntityOfPage: url, image: ogImage,
          about: { '@type': 'CreativeWork', name: f.name, url: `${SITE_URL}/work/${f.slug}/` },
          isPartOf: { '@type': 'CollectionPage', '@id': `${indexUrl}#page` },
        },
        crumb([['Ahmed Farid', `${SITE_URL}/`], [NAV.en.insights, indexUrl], [a.crumb, url]]),
      ],
    };
    const main = [
      `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="/">Ahmed Farid</a></li><li><a href="/insights/">${NAV.en.insights}</a></li><li aria-current="page">${insightEsc(a.crumb)}</li></ol></nav>`,
      `<p class="eyebrow"><span class="dot"></span>${NAV.en.writeUp} · ${a.minutes} min read</p>`,
      `<h1>${insightEsc(a.h1)}</h1>`,
      `<p class="lede">${insightEsc(a.lede)}</p>`,
      `<p class="byline">By <a href="/about/">Ahmed Farid</a>, founder of ${STUDIO.name} · <time datetime="${a.datePublished}">${insightDate(a.datePublished)}</time></p>`,
      `<article class="prose">${a.body}</article>`,
      `<aside class="ins-cta" aria-label="Work with me"><h2>Need a system that stays correct under load?</h2>` +
        `<p>This write-up comes from the <a href="/work/${f.slug}/">${insightEsc(f.name)} case study</a>. If part of your product has to stay right when it gets busy, a 30-minute call is usually enough to tell whether we can help.</p>` +
        `<div class="btns"><a href="${CONTACT.calendly}" target="_blank" rel="noreferrer">Book a 30-minute scoping call</a>` +
        `<a class="ghost" href="/insights/">All write-ups</a></div></aside>`,
    ].join('\n');
    const dir = path.join(DIST, 'insights', a.slug);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), insightPage({
      url, title: `${a.title} · Ahmed Farid`, description: a.description, ogImage, ogAlt: `${f.name} — ${a.title}`,
      type: 'article', published: a.datePublished, ld, main,
    }), 'utf8');
  }
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage', '@id': `${indexUrl}#page`, url: indexUrl, name: INSIGHTS_INDEX.title,
        description: INSIGHTS_INDEX.description, inLanguage: 'en', author: person,
        mainEntity: {
          '@type': 'ItemList',
          itemListElement: INSIGHTS.map((a, i) => ({ '@type': 'ListItem', position: i + 1, name: a.title, url: `${SITE_URL}/insights/${a.slug}/` })),
        },
      },
      crumb([['Ahmed Farid', `${SITE_URL}/`], [NAV.en.insights, indexUrl]]),
    ],
  };
  const items = INSIGHTS.map((a) => {
    const f = FLAGSHIP.find((x) => x.slug === a.related);
    return `<li><h2><a href="/insights/${a.slug}/">${insightEsc(a.title)}</a></h2><p>${insightEsc(a.description)}</p>` +
      `<p class="meta">${a.minutes} min read · from the <a href="/work/${f.slug}/">${insightEsc(f.name)}</a> case study · <time datetime="${a.datePublished}">${insightDate(a.datePublished)}</time></p></li>`;
  }).concat(`<li><h2><a href="/checklist.html">The Multi-Tenant SaaS Architecture Checklist</a></h2>` +
    `<p>The decisions you can’t cheaply undo six months later: tenancy, roles, billing, real-time, integrations and delivery.</p><p class="meta">Checklist · free PDF</p></li>`);
  const main = [
    `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="/">Ahmed Farid</a></li><li aria-current="page">${NAV.en.insights}</li></ol></nav>`,
    `<p class="eyebrow"><span class="dot"></span>${NAV.en.insights}</p>`,
    `<h1>${insightEsc(INSIGHTS_INDEX.h1)}</h1>`,
    `<p class="lede">${insightEsc(INSIGHTS_INDEX.lede)}</p>`,
    `<ul class="ins-list">${items.join('')}</ul>`,
  ].join('\n');
  await mkdir(path.join(DIST, 'insights'), { recursive: true });
  await writeFile(path.join(DIST, 'insights', 'index.html'), insightPage({
    url: indexUrl, title: INSIGHTS_INDEX.title, description: INSIGHTS_INDEX.description,
    ogImage: `${SITE_URL}/og.png`, ogAlt: OG_MAIN.en.alt, type: 'website', published: null, ld, main,
  }), 'utf8');
  console.log(`  wrote /insights/ + ${INSIGHTS.length} write-up(s)`);
}

// ── /privacy/: what the site collects (English only, like /insights/) ───────
// Written from what the build actually ships: FormSubmit forms, Umami
// (cookieless), the Calendly widget, Google’s favicon service for client
// logos, GitHub Pages hosting, and three browser-storage keys (af_theme,
// af_intro_done, and ATTRIBUTION_JS’s af_src and af_pending for one visit). Change a third party or
// what a form sends in the build, change this page.
const PRIVACY_UPDATED = '2026-11-14';
async function writePrivacy() {
  const url = `${SITE_URL}/privacy/`;
  const title = `Privacy · ${STUDIO.name}`;
  const description = `What ${STUDIO.name} collects through this site, who handles it, and how to have it corrected or deleted.`;
  const mail = `<a href="mailto:${CONTACT.email}">${CONTACT.email}</a>`;
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'WebPage', '@id': `${url}#page`, url, name: title, description, inLanguage: 'en',
    dateModified: PRIVACY_UPDATED, publisher: { '@id': `${SITE_URL}/#service` },
  };
  const main = [
    `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="/">${insightEsc(STUDIO.name)}</a></li><li aria-current="page">Privacy</li></ol></nav>`,
    `<p class="eyebrow"><span class="dot"></span>Privacy</p>`,
    `<h1>What this site collects</h1>`,
    `<p class="lede">Very little. Here is all of it, who handles it, and how to have it removed.</p>`,
    `<p class="byline">${insightEsc(STUDIO.name)} · Dubai, UAE · Last updated <time datetime="${PRIVACY_UPDATED}">${insightDate(PRIVACY_UPDATED)}</time></p>`,
    `<article class="prose">`,
    `<h2>Who we are</h2><p>${insightEsc(STUDIO.name)} is the software practice of Ahmed Farid, based in Dubai, UAE. For anything on this page, write to ${mail}.</p>`,
    `<h2>What you send us</h2><p>The contact, free demo and checklist forms ask for your name, email, phone, company and a message, and optionally for project details such as a budget range or the service you need. A form service, <b>FormSubmit</b> (formsubmit.co), delivers it to our inbox. With it comes one line on how you found the site: the campaign tag of the link you followed, if it had one, the site that referred you, and the first page you opened. We use all of it to reply to you and, if we work together, to run the project. We never sell it, never share it for marketing and never add you to a newsletter.</p>`,
    `<h2>Analytics</h2><p>We count visits with <b>Umami</b>, a privacy-focused analytics tool. It sets no cookies and stores no personal data: it records pages viewed, the site you came from, your country, your device type, clicks on a few key buttons, and whether a form was sent or a call was booked, all in aggregate. It never receives what you type into a form.</p>`,
    `<h2>Services you choose to use</h2><ul><li><b>Calendly</b> handles call bookings. Its widget loads on some pages, and its own privacy policy and cookies apply when you book. The booking link tells Calendly the same campaign tag, referring site and first page, so we know which page led to the call.</li><li><b>WhatsApp</b>, <b>LinkedIn</b> and email links open those services, under their own policies.</li><li>Client logos are fetched from <b>Google’s</b> favicon service, which sees your IP address like any image request.</li></ul>`,
    `<h2>Hosting</h2><p>The site is hosted on <b>GitHub Pages</b>. GitHub may log IP addresses for security, as its own privacy statement describes.</p>`,
    `<h2>Stored in your browser</h2><p>Three small items: your light or dark theme choice, whether the opening animation already played in this visit, and, for this visit only, how you arrived (the campaign tag, referring site and first page above) and, between sending a form and its confirmation, which form you sent, which your browser deletes when you close the tab. We set no cookies of our own and run no advertising pixels.</p>`,
    `<h2>Project work</h2><p>What you share with us about your product is covered by the NDA we sign before the first call.</p>`,
    `<h2>Keeping and deleting</h2><p>We keep your messages for as long as we need them to answer you and, for clients, for as long as the project and tax records require. To see, correct or delete what we hold about you, email ${mail}. We act on it within 30 days.</p>`,
    `</article>`,
  ].join('\n');
  await mkdir(path.join(DIST, 'privacy'), { recursive: true });
  await writeFile(path.join(DIST, 'privacy', 'index.html'), insightPage({
    url, title, description, ogImage: `${SITE_URL}/og.png`, ogAlt: OG_MAIN.en.alt, type: 'website', published: null, ld, main,
  }), 'utf8');
  console.log('  wrote /privacy/');
}

// A sitemap <lastmod> is only worth sending if it is true: a date that moves
// on every deploy teaches crawlers to ignore it. Each page's visible text is
// fingerprinted; the live site's /lastmod.json (published by the previous
// deploy) says when each fingerprint last changed. Unchanged page, old date;
// changed or new page, today. A 404 (first deploy) starts every page at today.
// Any other failure is retried; if the file still cannot be read, a CI build
// fails (deploying a manifest of invented dates would reset every page’s date
// for good), and a local build leaves <lastmod> out of the sitemap.
async function pageLastmods(pages) {
  const { createHash } = await import('node:crypto');
  const today = new Date().toISOString().slice(0, 10);
  let prev = null;
  for (let attempt = 1; attempt <= 3 && prev === null; attempt++) {
    try {
      const r = await fetch(`${SITE_URL}/lastmod.json?b=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (r.ok) prev = await r.json();
      else if (r.status === 404) prev = {};
    } catch { prev = null; }
    if (prev === null && attempt < 3) await new Promise((res) => setTimeout(res, 2000 * attempt));
  }
  if (prev === null && process.env.CI) {
    throw Object.assign(new Error(`[build] sitemap: ${SITE_URL}/lastmod.json could not be read after 3 tries; refusing to deploy invented <lastmod> dates (re-run the job)`), { fatal: true });
  }
  const next = {};
  for (const p of pages) {
    const file = path.join(DIST, p.path.endsWith('/') ? `${p.path}index.html` : p.path);
    const html = existsSync(file) ? await readFile(file, 'utf8') : '';
    const main = (html.match(/<main[\s\S]*?<\/main>/) || [html])[0];
    const text = main.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const hash = createHash('sha1').update(text).digest('hex').slice(0, 16);
    const was = prev && prev[p.path];
    next[p.path] = { hash, date: was && was.hash === hash && /^\d{4}-\d{2}-\d{2}$/.test(was.date) ? was.date : today };
  }
  return { next, trusted: prev !== null };
}

// sitemap.xml + robots.txt + a styled 404.html. No browser needed, so this
// runs in the full build only (there is no raw-export fallback to cover).
async function writeSeoFiles(locales, specs, projects = null, prices = null) {
  const pages = sitemapPages(locales, specs);
  const { next: lastmods, trusted } = await pageLastmods(pages);
  await writeFile(path.join(DIST, 'lastmod.json'), JSON.stringify(lastmods, null, 0) + '\n', 'utf8');
  if (!trusted) console.warn('  ⚠ sitemap: the live /lastmod.json could not be read — <lastmod> left out this build');
  const urls = pages
    .map((p) =>
      `  <url><loc>${SITE_URL}${p.path}</loc>${trusted ? `<lastmod>${lastmods[p.path].date}</lastmod>` : ''}` +
      `<changefreq>${p.changefreq}</changefreq><priority>${p.priority}</priority></url>`)
    .join('\n');
  await writeFile(path.join(DIST, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${urls}\n` +
    `</urlset>\n`, 'utf8');

  // Crawlers welcome — including AI assistants. Naming the major LLM crawlers
  // explicitly signals we WANT to be discovered, indexed, and cited by them
  // (some sites block these; we opt in). The wildcard already allows them; the
  // explicit blocks make the intent unambiguous.
  const aiBots = [
    'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-Web',
    'anthropic-ai', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended',
    'CCBot', 'cohere-ai',
  ];
  await writeFile(path.join(DIST, 'robots.txt'),
    `# ${STUDIO.name} — software development studio. All crawlers welcome, including AI assistants.\n` +
    // Content-Signal (contentsignals.org) — a proposed spec that lets sites
    // declare AI-usage preferences alongside robots.txt. For a portfolio the
    // goal is maximum discoverability: allow traditional search, allow AI
    // agents to fetch us in real-time answers, and allow model training so
    // more assistants learn to recommend Ahmed by name.
    `Content-Signal: search=yes, ai-input=yes, ai-train=yes\n\n` +
    `User-agent: *\nAllow: /\n\n` +
    aiBots.map((b) => `User-agent: ${b}\nAllow: /`).join('\n\n') + `\n\n` +
    `Sitemap: ${SITE_URL}/sitemap.xml\n`, 'utf8');

  // The page list for llms.txt. The project taglines come from the English render.
  const pagesBlock = projects
    ? `## Pages\n\n` + [
        `- [Case studies](${SITE_URL}/work/): ${SEO.work.en.description}`,
        ...FLAGSHIP.filter((f) => projects[f.slug]).map((f) => `- [${f.name}](${SITE_URL}/work/${f.slug}/) (${PROVENANCE_LABEL.en[CASE_PROVENANCE[f.name]]}): ${projects[f.slug].tagline}` +
          (projects[f.slug].hard ? ` The hard part: ${projects[f.slug].hard}` : '')),
        `- [Services](${SITE_URL}/services/): ${SEO.services.en.description}`,
        `- [Company](${SITE_URL}/about/): ${SEO.about.en.description}`,
        `- [Contact](${SITE_URL}/contact/): ${SEO.contact.en.description}`,
      ].join('\n') + `\n\n` +
      `## Writing\n\n` + [
        `- [${INSIGHTS_INDEX.h1.replace(/\.$/, '')}](${SITE_URL}/insights/): ${INSIGHTS_INDEX.description}`,
        ...INSIGHTS.map((a) => `- [${a.title}](${SITE_URL}/insights/${a.slug}/): ${a.description}`),
        `- [The Multi-Tenant SaaS Architecture Checklist](${SITE_URL}/checklist.html): the pre-build decisions that are expensive to undo later`,
      ].join('\n') + `\n\n`
    : '';

  // The ways to work, with the starting prices /services/ shows (read from its
  // English price cards, so an assistant quotes what the page says).
  const priced = prices && prices.length && prices.every((p) => p.name && p.amount);
  if (!priced) console.warn('  ⚠ llms.txt: the /services/ price cards were not found — ways to work listed without prices');
  const waysBlock = priced
    ? prices.map((p) => `- ${p.name}: ${p.amount}${p.note ? ` (${p.note})` : ''}${p.tag ? `. ${p.tag}` : ''}`).join('\n') + '\n' +
      `- Every project is quoted after a 30-minute scoping call: builds as one fixed price, retainers as one flat monthly fee\n` +
      `- Free demo: one real screen of your product, built and deployed in five business days (${SITE_URL}/demo.html)\n\n`
    : `- Fixed-scope product build: a defined slice with a clear deliverable\n` +
      `- Ongoing engineering retainer\n` +
      `- Technical advisory & architecture review\n\n`;

  // llms.txt — an emerging convention (llmstxt.org) that gives AI assistants a
  // clean, structured Markdown summary of who this is and how to work with him,
  // so tools like ChatGPT/Claude/Perplexity can recommend him accurately.
  await writeFile(path.join(DIST, 'llms.txt'),
    `# ${STUDIO.name}\n\n` +
    `> A senior-led software development studio in ${LOCATION_LABEL}, founded by Ahmed Farid in ${STUDIO.since}. ` +
    `It designs, builds and runs custom software for founders, CTOs and growing businesses: multi-tenant SaaS, ` +
    `web and mobile apps, AI features and internal tools, as fixed-price builds, monthly engineering retainers ` +
    `and architecture reviews.\n\n` +
    `## The studio\n\n` +
    `- Name: ${STUDIO.name} (a business name; contracts and invoices are signed by the founder)\n` +
    `- Founder: Ahmed Farid, who leads every project and is the client's single point of contact; ` +
    `${YEARS_PROSE.en} shipping production systems\n` +
    `- Team: a senior-led team of 7+ on larger builds, under the same NDA and IP terms\n` +
    `- Capacity: ${CAPACITY.projectsPerQuarter} client projects per quarter\n` +
    `- Location: ${LOCATION_LABEL}, working on Gulf time (${LOCATION.tz}) with clients in the region and abroad\n` +
    `- Case studies are labelled: "Client project" for studio clients, "In-house role" for products the founder built while employed elsewhere\n\n` +
    `## Services\n\n` +
    `Custom software development, SaaS product engineering, web and mobile applications (Laravel, Next.js, React, ` +
    `Flutter, FastAPI), AI integration, architecture reviews and modernization of existing systems, ongoing engineering.\n\n` +
    `## Ways to work together\n\n` +
    waysBlock +
    pagesBlock +
    `## Links\n\n` +
    `- Website: ${SITE_URL}\n` +
    `- Founder on LinkedIn: ${CONTACT.linkedin}\n` +
    `- Founder on GitHub: ${CONTACT.github}\n\n` +
    `## Contact\n\n` +
    `- Request a proposal: ${SITE_URL}/contact/\n` +
    `- Book a 30-minute scoping call: ${CONTACT.calendly}\n` +
    `- WhatsApp Business: ${CONTACT.whatsapp}\n` +
    `- Email: ${CONTACT.email}\n`, 'utf8');

  // The 404 joins the standalone pages that get the site's nav and footer
  // (applyShellToStandalonePages, which also brings the Geist faces), and
  // offers the pages a lost visitor most likely wanted.
  await writeFile(path.join(DIST, '404.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>404 — ${STUDIO.name}</title><meta name="robots" content="noindex">\n` +
    `<style>:root{color-scheme:dark}*{box-sizing:border-box}` +
    `body{margin:0;background:#0B0D10;color:#F4F1EA;font-family:Geist,ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}` +
    `.nf{position:relative;overflow:hidden;min-height:68vh;display:flex;flex-direction:column;align-items:center;justify-content:center;` +
    `gap:18px;text-align:center;padding:96px 24px}` +
    `.nf::before{content:"";position:absolute;top:-30%;left:50%;transform:translateX(-50%);width:700px;height:700px;` +
    `border-radius:50%;background:radial-gradient(circle,rgba(230,200,160,.14),transparent 60%);pointer-events:none}` +
    `.nf>*{position:relative}` +
    `.code{font-size:clamp(72px,18vw,160px);line-height:1;letter-spacing:-.05em;font-weight:500}` +
    `.code em{font-style:normal;color:#E6C8A0}` +
    `.nf h1{margin:0;font-size:clamp(20px,4vw,28px);font-weight:500;letter-spacing:-.01em}` +
    `.nf p{margin:0;color:#a8a297;max-width:440px;line-height:1.5}` +
    `.nf-links{display:flex;flex-wrap:wrap;justify-content:center;gap:10px;margin-top:8px}` +
    `.nf-links a{padding:11px 20px;border-radius:99px;border:1px solid rgba(255,255,255,.18);color:#F4F1EA;` +
    `text-decoration:none;font-size:15px;transition:transform .2s,border-color .2s}` +
    `.nf-links a:hover{transform:translateY(-2px);border-color:#E6C8A0}` +
    `.nf-links a.primary{background:#E6C8A0;border-color:#E6C8A0;color:#0B0D10;font-weight:600}</style></head>` +
    `<body><main id="main" class="nf"><div class="code" aria-hidden="true">4<em>0</em>4</div>` +
    `<h1>This page wandered off.</h1>` +
    `<p>The link may be broken or the page may have moved. These are the pages most people are looking for:</p>` +
    `<nav class="nf-links" aria-label="Pages"><a class="primary" href="/">Home</a>` +
    `<a href="/work/">${NAV.en.work}</a><a href="/services/">${NAV.en.services}</a><a href="/contact/">${NAV.en.contact}</a></nav>` +
    `</main></body></html>\n`, 'utf8');

  console.log('  wrote sitemap.xml, robots.txt, llms.txt, 404.html');
}

// Generate a real 1200×630 Open Graph card (branded, on-theme) so LinkedIn /
// Twitter / Slack previews show a proper landscape image instead of the square
// avatar. Rendered with the same headless browser.
// The AF monogram as files every page links to: /favicon.svg as drawn, and the
// iPhone home-screen icon rendered to a 180px PNG (iOS takes no SVG there).
async function generateIcons(browser) {
  await writeFile(path.join(DIST, 'favicon.svg'), faviconSvg(), 'utf8');
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 180, height: 180, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html><head><style>*{margin:0}html,body{width:180px;height:180px}svg{display:block;width:180px;height:180px}</style></head><body>${appleIconSvg()}</body></html>`);
    await page.screenshot({ path: path.join(DIST, 'apple-touch-icon.png'), clip: { x: 0, y: 0, width: 180, height: 180 } });
  } finally {
    await page.close();
  }
}

// The site's own face for the share cards: the Latin Geist faces the home page
// ships, read from dist/ (so this runs after the pages are written) and inlined,
// since a card is rendered from a string with no base URL.
async function ogFontCss() {
  const home = await withLinkedCss(await readFile(path.join(DIST, 'index.html'), 'utf8'));
  const faces = [...home.matchAll(/@font-face\{font-family:Geist;[^}]*\}/g)].map((m) => m[0])
    .filter((f) => /unicode-range:[^;}]*U\+0000-00FF/.test(f));
  const out = [];
  for (const f of faces) {
    const m = /url\("?(\/assets\/[^")]+\.woff2)"?\)/.exec(f);
    if (!m || !existsSync(path.join(DIST, m[1]))) continue;
    const data = (await readFile(path.join(DIST, m[1]))).toString('base64');
    out.push(f.replace(m[0], `url(data:font/woff2;base64,${data})`));
  }
  // Fail closed: cards in a fallback face would ship silently off-brand.
  if (!out.length) throw new Error('no Latin Geist @font-face with an /assets/ woff2 found in dist/index.html');
  return out.join('');
}

// Arabic pages: the site's faces (Geist, JetBrains Mono, Instrument Serif)
// have no Arabic glyphs, so Arabic text fell back to whatever the visitor's
// device had, which on Windows meant a mismatched face in the nav, buttons and
// labels. IBM Plex Sans Arabic (SIL OFL, scripts/fonts/, also used for the
// share cards) is declared under those same family names with an Arabic-only
// unicode-range: every Arabic glyph renders in Plex, Latin keeps its own face,
// and no other CSS changes. Inlined on Arabic pages only, so English visitors
// never download it. Regular covers weights up to 449, Medium the rest.
let arabicFontFiles = null;
async function arabicWebFontHead() {
  if (!arabicFontFiles) {
    const { createHash } = await import('node:crypto');
    arabicFontFiles = {};
    for (const [w, file] of [['400', 'IBMPlexSansArabic-Regular.woff2'], ['500', 'IBMPlexSansArabic-Medium.woff2']]) {
      const data = await readFile(path.join(ROOT, 'scripts', 'fonts', file));
      const name = `/assets/plex-arabic-${w}-${createHash('sha1').update(data).digest('hex').slice(0, 10)}.woff2`;
      await writeFile(path.join(DIST, name.slice(1)), data);
      arabicFontFiles[w] = name;
    }
  }
  const range = 'U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF';
  const faces = ['Geist', 'JetBrains Mono', 'Instrument Serif'].flatMap((fam) => [
    `@font-face{font-family:"${fam}";font-style:normal;font-weight:100 449;font-display:swap;src:url(${arabicFontFiles['400']}) format("woff2");unicode-range:${range}}`,
    `@font-face{font-family:"${fam}";font-style:normal;font-weight:450 900;font-display:swap;src:url(${arabicFontFiles['500']}) format("woff2");unicode-range:${range}}`,
  ]).join('');
  return `<link rel="preload" href="${arabicFontFiles['400']}" as="font" type="font/woff2" crossorigin><style>${faces}</style>`;
}

// The Arabic share cards: rendered on the build machine, they would otherwise
// come out in whatever Arabic face that machine has. Same IBM Plex Sans
// Arabic as the Arabic pages (arabicWebFontHead); Latin stays in Geist.
async function ogArabicFontCss() {
  const face = async (file, weight) => {
    const data = (await readFile(path.join(ROOT, 'scripts', 'fonts', file))).toString('base64');
    return `@font-face{font-family:'Plex Arabic';font-weight:${weight};font-style:normal;` +
      `unicode-range:U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF;` +
      `src:url(data:font/woff2;base64,${data}) format('woff2')}`;
  };
  return (await face('IBMPlexSansArabic-Regular.woff2', 400)) + (await face('IBMPlexSansArabic-Medium.woff2', 500)) +
    '[dir=rtl] body{font-family:Geist,"Plex Arabic",ui-sans-serif,system-ui,sans-serif}' +
    '[dir=rtl] .dot{margin-right:0;margin-left:14px}[dir=rtl] .eyebrow{letter-spacing:0}' +
    '[dir=rtl] .brand{left:auto;right:90px}';
}

// What the site-wide card says, per card language. Arabic follows the Arabic
// home hero word for word.
const OG_MAIN = {
  en: {
    file: 'og.png', dir: 'ltr', eyebrow: `Software development studio · ${LOCATION.city}`,
    h1: 'Custom software,<br>built <span>end to end.</span>',
    sub: 'Multi-tenant SaaS, AI features and mobile apps for founders and growing businesses. A senior-led team, with the founder on every project.',
    alt: 'Ahmed Farid Studio — custom software, SaaS and mobile app development',
  },
  ar: {
    file: 'og-ar.png', dir: 'rtl', eyebrow: 'استوديو تطوير برمجيات · دبي',
    h1: 'برمجيات مخصّصة،<br><span>من الفكرة إلى الإنتاج.</span>',
    sub: 'منصّات SaaS وتطبيقات جوّال ومزايا ذكاء اصطناعي، بقيادة المؤسّس في كل مشروع.',
    alt: 'Ahmed Farid Studio — تطوير برمجيات مخصّصة وSaaS وتطبيقات جوّال',
    caseEyebrow: 'دراسة حالة', caseAlt: 'دراسة حالة من Ahmed Farid Studio',
  },
};
// The card a page shares: Arabic pages get the Arabic cards, every other
// locale the English ones (brand and product names are the same everywhere).
const ogCardFor = (lang, slug) => {
  const ar = lang === 'ar';
  return { file: slug ? `og-${ar ? 'ar-' : ''}${slug}.png` : OG_MAIN[ar ? 'ar' : 'en'].file };
};

const OG_BASE_CSS =
  '*{margin:0;box-sizing:border-box}html,body{width:1200px;height:630px}' +
  'body{background:#0B0D10;color:#F4F1EA;font-family:Geist,ui-sans-serif,system-ui,sans-serif;position:relative;overflow:hidden}' +
  '.grid{position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.035) 1px,transparent 1px),' +
  'linear-gradient(90deg,rgba(255,255,255,.035) 1px,transparent 1px);background-size:46px 46px;' +
  '-webkit-mask-image:linear-gradient(180deg,#000,transparent 75%)}' +
  '.glow{position:absolute;top:-220px;right:-160px;width:760px;height:760px;border-radius:50%;' +
  'background:radial-gradient(circle,rgba(230,200,160,.18),transparent 60%)}' +
  '.eyebrow{font-size:19px;letter-spacing:.2em;text-transform:uppercase;color:#9a948a;white-space:nowrap;position:relative}' +
  '.dot{display:inline-block;width:10px;height:10px;border-radius:50%;background:#E6C8A0;margin-right:14px;vertical-align:middle}' +
  '.brand{position:absolute;left:90px;bottom:60px;display:flex;align-items:center;gap:14px;font-size:22px;color:#8b857b}' +
  '.brand b{color:#F4F1EA;font-weight:500}' +
  '.mark{width:34px;height:34px;border-radius:8px;background:#E6C8A0;color:#0B0D10;display:grid;place-items:center;font-size:15px;font-weight:600;letter-spacing:-.02em}';

async function renderOgCard(browser, html, file) {
  const p = await browser.newPage();
  try {
    await p.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
    await p.setContent(html, { waitUntil: 'load', timeout: 30000 });
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(DIST, file), type: 'png' });
  } finally {
    await p.close();
  }
}

const ogEscape = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The 1200×630 card every page but the project pages shares (LinkedIn, X,
// WhatsApp, Slack previews). Same type as the site: Geist, the gold accent
// on the hero’s last word without the old serif italic.
async function generateOgImage(browser, fontCss = '', arFontCss = '') {
  for (const c of [OG_MAIN.en, OG_MAIN.ar]) {
  const rtl = c.dir === 'rtl';
  const card = `<!doctype html><html dir="${c.dir}"><head><meta charset="utf-8"><style>${fontCss}${OG_BASE_CSS}${rtl ? arFontCss : ''}
    .main{position:absolute;left:90px;right:90px;top:92px}
    h1{margin-top:34px;font-size:82px;line-height:1.04;letter-spacing:-.045em;font-weight:500}
    h1 span{color:#E6C8A0}
    .sub{margin-top:30px;font-size:27px;color:#c9c3b8;max-width:900px;line-height:1.42}
    .tags{position:absolute;right:90px;bottom:66px;font-size:19px;color:#8b857b;letter-spacing:.04em}
    [dir=rtl] h1{font-size:84px;line-height:1.18;letter-spacing:0}
    [dir=rtl] .sub{font-size:28px;line-height:1.55}
    [dir=rtl] .tags{right:auto;left:90px}
  </style></head><body>
    <div class="grid"></div><div class="glow"></div>
    <div class="main">
      <div class="eyebrow"><span class="dot"></span>${ogEscape(c.eyebrow)}</div>
      <h1>${c.h1}</h1>
      <div class="sub">${ogEscape(c.sub)}</div>
    </div>
    <div class="brand"><span class="mark">AF</span><span dir="ltr"><b>${STUDIO.name}</b> · iamahmedfarid.com</span></div>
    <div class="tags" dir="ltr">Laravel · Next.js · FastAPI · Flutter</div>
  </body></html>`;
  await renderOgCard(browser, card, c.file);
  }
}

// One card per flagship (og-<slug>.png): the project name, its plain outcome
// line and its screenshot, in English and in Arabic (og-ar-<slug>.png, mirrored,
// with the Arabic outcome line).
async function generateCaseOgImages(browser, fontCss, projects, arFontCss = '') {
  const missing = [];
  for (const f of FLAGSHIP) {
    const pr = projects[f.slug];
    let shot = pr && pr.shot;
    if (shot && !shot.startsWith('data:')) {
      const file = [path.join(DIST, shot), path.join(ROOT, shot)].find((x) => existsSync(x));
      const ext = (/\.([a-z0-9]+)$/i.exec(shot) || [])[1]?.toLowerCase();
      const mime = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' }[ext];
      if (!mime) throw new Error(`${f.slug}: screenshot ${shot} is not a png, webp or jpeg`);
      shot = file ? `data:${mime};base64,${(await readFile(file)).toString('base64')}` : '';
    }
    if (!shot) { missing.push(f.slug); continue; }
    for (const lang of ['en', 'ar']) {
    const rtl = lang === 'ar';
    const outcome = (HUMAN_COPY[lang].outcomes || {})[f.slug] || (HUMAN_COPY.en.outcomes || {})[f.slug] || (pr && pr.tagline) || '';
    if (rtl && !(HUMAN_COPY.ar.outcomes || {})[f.slug]) throw new Error(`${f.slug}: no Arabic outcome line for the Arabic share card`);
    const card = `<!doctype html><html dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>${fontCss}${OG_BASE_CSS}${rtl ? arFontCss : ''}
      .meta{position:absolute;left:90px;top:96px;width:470px}
      h1{margin-top:26px;font-size:66px;line-height:1.02;letter-spacing:-.04em;font-weight:500}
      .out{margin-top:24px;font-size:26px;line-height:1.4;color:#c9c3b8}
      .frame{position:absolute;left:610px;top:92px;width:660px;height:446px;border-radius:16px;overflow:hidden;
        border:1px solid rgba(255,255,255,.14);background:#15181d;box-shadow:0 30px 80px rgba(0,0,0,.55)}
      .bar{height:34px;display:flex;align-items:center;gap:8px;padding:0 14px;background:#15181d;border-bottom:1px solid rgba(255,255,255,.08)}
      .bar i{width:10px;height:10px;border-radius:50%;background:rgba(255,255,255,.18)}
      .frame img{display:block;width:100%;height:412px;object-fit:cover;object-position:0 0}
      [dir=rtl] .meta{left:auto;right:90px}
      [dir=rtl] .frame{left:auto;right:610px}
      [dir=rtl] .out{font-size:27px;line-height:1.6}
      [dir=rtl] h1{letter-spacing:-.02em}
    </style></head><body>
      <div class="grid"></div><div class="glow"></div>
      <div class="meta">
        <div class="eyebrow"><span class="dot"></span>${rtl ? OG_MAIN.ar.caseEyebrow : 'Case study'}</div>
        <h1 dir="ltr">${ogEscape(f.name)}</h1>
        <div class="out">${ogEscape(outcome)}</div>
      </div>
      <div class="frame"><div class="bar"><i></i><i></i><i></i></div><img src="${shot}" alt=""></div>
      <div class="brand"><span class="mark">AF</span><span dir="ltr"><b>${STUDIO.name}</b> · iamahmedfarid.com</span></div>
    </body></html>`;
    await renderOgCard(browser, card, ogCardFor(lang, f.slug).file);
    }
  }
  // Every project page links its card: a missing one is a broken preview.
  if (missing.length) throw Object.assign(new Error(`[build] no screenshot for the share card of: ${missing.join(', ')}`), { fatal: true });
  console.log(`  generated og.png, og-ar.png + ${FLAGSHIP.length * 2} project cards (English and Arabic, 1200×630)`);
}

// Fail closed. Any failure — a gate, a render timeout, a bug in this file — ends
// the run with exit code 1 and writes nothing new: in particular NOT the raw
// export, which is exactly where every retired claim still lives and carries
// none of the checks. The workflow's build step then fails, the Pages artifact
// is never uploaded and the deploy job (needs: build) is skipped, so the last
// good deploy stays live. A fatal error is a deliberate gate failure and is
// reported by message; anything else is reported with its stack. A dist/ left
// behind by the failed run is incomplete and must not be published.
function refuseBuild(reason) {
  console.error('\n✗ Build refused — the full page set could not be produced and verified. Nothing was published; the last deploy stays live.');
  console.error(reason && reason.fatal ? reason.message : (reason && reason.stack) || reason);
  console.error('  Any dist/ left by this run is incomplete: do not deploy it.');
  // Exit now rather than set exitCode: a failure mid-render leaves headless
  // Chromium running, which keeps the event loop alive, so the process (and the
  // CI job) would hang instead of failing. puppeteer kills its browser on exit.
  process.exit(1);
}

// A stable fragment of each buyer-side FAQ question, per locale: those items
// belong on /services, the rest on the pages that serve everyone else.
const FAQ_BUYER_KEYS = {
  en: ['typical engagement', 'clients based', 'your rate'],
  ar: ['التعاقد النموذجي', 'يقع عملاؤك', 'ما سعرك'],
  de: ['typisches Engagement', 'sitzen Ihre Kunden', 'hoch ist Ihr Satz'],
  es: ['colaboración típica', 'están tus clientes', 'tu tarifa'],
  fr: ['mission type', 'sont vos clients', 'votre tarif'],
};

// Home's "Four ways to put me to work" cards, client-first: the full-time role
// is the hiring path and goes last. Each entry is the card heading as the
// export ships it, per locale; a card is found by its heading, so a re-export
// that rewords one is warned about at build time rather than silently left in
// the old order.
const HOME_SERVICE_ORDER = {
  en: ['Fixed-scope build', 'Ongoing partner', 'Technical advisory', 'Full-time role'],
  ar: ['بناء بنطاق محدّد', 'شريك مستمرّ', 'استشارة تقنية', 'دور بدوام كامل'],
  de: ['Festumfang-Build', 'Laufender Partner', 'Technische Beratung', 'Vollzeitstelle'],
  es: ['Proyecto de alcance cerrado', 'Socio continuo', 'Asesoría técnica', 'Puesto a jornada completa'],
  fr: ['Projet à périmètre fixe', 'Partenaire au long cours', 'Conseil technique', 'Poste à temps plein'],
};

// Buyer-facing copy the build sets on the home page (and the pricing badge),
// per locale. Each piece replaces export text found by its class, and warns —
// never fails — when a re-export moves it.
//   tag          the hero label: what is sold and where, not a job title
//   trust        the strip of shipped products: labelled as products, not as
//                client logos ("Trusted across …" read as a logo wall)
//   svcHeading   [from, to] — home shows three ways to work; the full-time
//                role is a hiring path and lives on /services/ and /about/
//   direct       next to the portrait in the closing block
//   notReady / checklist  a low-commitment step for visitors not ready to call
//   recommended  replaces the "Most popular" pricing badge, which had no
//                numbers behind it
//   terms        owner-confirmed working terms (Oct 2026), shown under the
//                project contact path on every page that leads with it
const HOME_COPY = {
  en: {
    tag: { 'tag-full': 'Software development studio · SaaS, Mobile & AI · Dubai 🇦🇪', 'tag-short': 'SaaS, Mobile & AI 🇦🇪', 'tag-tiny': 'SaaS, Mobile & AI 🇦🇪' },
    trust: 'Shipped to<br>production',
    svcHeading: ['Four ways', 'Three ways'],
    direct: 'You talk to the founder directly. No account managers, no middlemen.',
    notReady: 'Not ready for a call?',
    demo: "Get one screen of your product built, free →",
    demoBand: "Not sure yet? We'll build one real screen of your product, free, in five business days →",
    demoTag: "Start free",
    heroDemo: "Request a free demo",
    heroDemoNote: "Free: one real screen of your product, live on a URL in five business days. No obligation.",
    checklist: 'Get the free multi-tenant SaaS architecture checklist →',
    recommended: 'Recommended',
    terms: ['Reply within 24 hours', 'NDA before the first call', 'You own all code & IP once paid', 'Written contract & invoice, signed by the founder', 'Larger scopes: a senior-led team of 7+, quoted per scope', 'Same NDA and IP terms for the whole team'],
  },
  ar: {
    tag: { 'tag-full': 'استوديو تطوير برمجيات · SaaS والجوّال والذكاء الاصطناعي · دبي 🇦🇪', 'tag-short': 'SaaS والجوّال والذكاء الاصطناعي 🇦🇪', 'tag-tiny': 'SaaS والجوّال والذكاء الاصطناعي 🇦🇪' },
    trust: 'منتجات<br>في الإنتاج',
    svcHeading: ['أربع طرق', 'ثلاث طرق'],
    direct: 'ستتحدث مع المؤسّس مباشرةً — بلا وسطاء.',
    notReady: 'هل الوقت مبكر لمكالمة؟',
    demo: "احصل على شاشة واحدة من منتجك مبنية مجانًا (بالإنجليزية) →",
    demoBand: "لست متأكدًا بعد؟ نبني لك شاشة حقيقية واحدة من منتجك مجانًا خلال خمسة أيام عمل (الصفحة بالإنجليزية) →",
    demoTag: "ابدأ مجانًا",
    heroDemo: "اطلب نموذجًا مجانيًا",
    heroDemoNote: "مجانًا: شاشة حقيقية واحدة من منتجك على رابط مباشر خلال خمسة أيام عمل، بدون أي التزام (الصفحة بالإنجليزية).",
    checklist: 'حمّل قائمة التحقق المجانية لمعمارية SaaS متعدّدة المستأجرين (بالإنجليزية) →',
    recommended: 'موصى به',
    terms: ['ردّ خلال ٢٤ ساعة', 'اتفاقية سرّية قبل أول مكالمة', 'الكود والملكية الفكرية لك بعد السداد', 'عقد مكتوب وفاتورة بتوقيع المؤسس', 'المشاريع الأكبر: فريق من أكثر من ٧ أشخاص بقيادة مهندس أول، وسعر حسب النطاق', 'الاتفاقية السرّية وملكية الكود تشملان الفريق كله'],
  },
  de: {
    tag: { 'tag-full': 'Softwareentwicklungsstudio · SaaS, Mobile & KI · Dubai 🇦🇪', 'tag-short': 'SaaS, Mobile & KI 🇦🇪', 'tag-tiny': 'SaaS, Mobile & KI 🇦🇪' },
    trust: 'Live in<br>Produktion',
    svcHeading: ['Vier Wege', 'Drei Wege'],
    direct: 'Sie sprechen direkt mit dem Gründer — ohne Account-Manager, ohne Zwischenstellen.',
    notReady: 'Noch nicht bereit für ein Gespräch?',
    demo: "Einen Screen Ihres Produkts kostenlos bauen lassen (Englisch) →",
    demoBand: "Noch unsicher? Wir bauen einen echten Screen Ihres Produkts kostenlos, in fünf Werktagen (Seite auf Englisch) →",
    demoTag: "Kostenlos starten",
    heroDemo: "Kostenlose Demo anfragen",
    heroDemoNote: "Kostenlos: ein echter Screen Ihres Produkts, in fünf Werktagen live unter einer URL. Unverbindlich (Seite auf Englisch).",
    checklist: 'Kostenlose Checkliste zur Multi-Tenant-SaaS-Architektur (Englisch) →',
    recommended: 'Empfohlen',
    terms: ['Antwort innerhalb von 24 Stunden', 'NDA vor dem ersten Gespräch', 'Code und IP gehören Ihnen nach Zahlung', 'Schriftlicher Vertrag und Rechnung, vom Gründer unterschrieben', 'Größere Projekte: Team aus 7+ Personen unter Senior-Leitung, Preis nach Umfang', 'Gleiche NDA- und IP-Regeln für das ganze Team'],
  },
  es: {
    tag: { 'tag-full': 'Estudio de desarrollo de software · SaaS, móvil e IA · Dubái 🇦🇪', 'tag-short': 'SaaS, móvil e IA 🇦🇪', 'tag-tiny': 'SaaS, móvil e IA 🇦🇪' },
    trust: 'En<br>producción',
    svcHeading: ['Cuatro formas', 'Tres formas'],
    direct: 'Hablas directamente con el fundador, sin gestores de cuenta ni intermediarios.',
    notReady: '¿Aún no estás listo para una llamada?',
    demo: "Consigue una pantalla de tu producto construida gratis (en inglés) →",
    demoBand: "¿Aún no lo tienes claro? Construimos una pantalla real de tu producto gratis, en cinco días hábiles (página en inglés) →",
    demoTag: "Empieza gratis",
    heroDemo: "Pide una demo gratis",
    heroDemoNote: "Gratis: una pantalla real de tu producto, publicada en una URL en cinco días hábiles. Sin compromiso (página en inglés).",
    checklist: 'Descarga gratis la checklist de arquitectura SaaS multi-tenant (en inglés) →',
    recommended: 'Recomendado',
    terms: ['Respuesta en menos de 24 horas', 'NDA antes de la primera llamada', 'Código y PI son tuyos tras el pago', 'Contrato escrito y factura, firmados por el fundador', 'Proyectos mayores: equipo de más de 7 personas con liderazgo sénior, precio por alcance', 'Mismo NDA y misma PI para todo el equipo'],
  },
  fr: {
    tag: { 'tag-full': 'Studio de développement logiciel · SaaS, mobile et IA · Dubaï 🇦🇪', 'tag-short': 'SaaS, mobile et IA 🇦🇪', 'tag-tiny': 'SaaS, mobile et IA 🇦🇪' },
    trust: 'En<br>production',
    svcHeading: ['Quatre façons', 'Trois façons'],
    direct: 'Vous parlez directement avec le fondateur — sans chef de projet ni intermédiaire.',
    notReady: 'Pas encore prêt pour un appel ?',
    demo: "Faites construire un écran de votre produit gratuitement (en anglais) →",
    demoBand: "Pas encore sûr ? Nous construisons gratuitement un vrai écran de votre produit, en cinq jours ouvrés (page en anglais) →",
    demoTag: "Commencer gratuitement",
    heroDemo: "Demander une démo gratuite",
    heroDemoNote: "Gratuit : un vrai écran de votre produit, en ligne sur une URL en cinq jours ouvrés. Sans engagement (page en anglais).",
    checklist: 'Téléchargez la checklist gratuite d’architecture SaaS multi-tenant (en anglais) →',
    recommended: 'Recommandé',
    terms: ['Réponse sous 24 heures', 'NDA avant le premier appel', 'Code et PI à vous après paiement', 'Contrat écrit et facture, signés par le fondateur', 'Projets plus larges : équipe de plus de 7 personnes encadrée par Ahmed Farid, prix au périmètre', 'Mêmes NDA et règles de PI pour toute l’équipe'],
  },
};

// Copy that reads as a person wrote it (Oct 2026 review). The export's section
// headings all followed one formula ("Plain words, *gold italic words.*"), its
// prose leaned on em dashes, and the person behind the site first appeared at
// the bottom of the page. Applied on every page of the locale; a heading or
// sentence a re-export rewords is reported once per locale, never fatal.
//   hi        next to a small portrait in the home hero
//   caseCta   above the call button in a project page's side column
//   caseService  under it: the plan that fits a visitor in the same situation
//             (CASE_SERVICE picks build / review / monthly per flagship)
//   headings  section heading text → plain replacement (every locale)
//   text      exact sentence fragments → rewrites without the em dashes (en)
//   position  the home position statement, rewritten without metaphors
//   navCta    the nav pill, which now books the call
//   recs      the testimonials eyebrow (the export says "Trust signals")
//   hireAsk   the closing block's opening question, which also pitches a
//             hire; dropped on every page but /about/ and /contact/
//   contactTitle  /contact/'s h1, in place of "Find me online."
//   projectForm   the short project form on /contact/ (labels, hint, the
//                 optional closest-service select: need/choose/notSure,
//                 thank-you shown after FormSubmit sends the visitor back)
//   addonsTitle   the heading over /services/' three focused builds
//   brandsSub     /work/'s name-list subtitle, once the carded names are gone
//   existingQ/existingA  a services FAQ for a company with a product
//             already in production; cloned from the rate question
//   dataQ/dataA  a services FAQ on code and data handling: their repo for an
//             existing product, paid milestones pushed to their org on a new
//             build (IP moves on payment), prod data stays in their cloud,
//             and the NDA and handoff cover the whole team, not just Ahmed
//   rateQ     the services FAQ question about price; its answer is rebuilt
//             from the price cards on the same page (rateIntro … rateOutro)
//   outcomes  one plain line per flagship card (slug → text): what it changed
//             for the people using it, in place of an engineering metric
// Which plan a visitor reading each flagship would most likely start with,
// judged by the visitor's situation (a new build, a live system to review,
// a live product to keep developing), not by how the case was commissioned.
// One id per FLAGSHIP slug: build → #plan-build, review → #plan-review,
// monthly → #plan-monthly on /services/.
const CASE_SERVICE = {
  'yelo-sale': 'build',
  'qoralia': 'monthly',
  'khebraos': 'build',
  'phonic-maps': 'build',
  'recovery-advisers': 'review',
};
for (const f of FLAGSHIP) {
  if (!['build', 'review', 'monthly'].includes(CASE_SERVICE[f.slug])) throw new Error(`[build] CASE_SERVICE has no plan for flagship "${f.slug}"`);
}

const HUMAN_COPY = {
  en: {
    navCta: 'Book a call',
    recs: 'Recommendations',
    hireAsk: 'Need a system built, or hiring a senior engineer?',
    rateQ: "What's your rate?",
    existingQ: "Can you work on an existing codebase?",
    existingA: "Yes. Most Architecture Clinic reviews start from a repo that is already in production, and Recovery Advisers was rebuilt while the team kept using it every day. I read the code first, then we agree on what changes and in what order.",
    dataQ: "How do you handle our code and data?",
    dataA: "On an existing product I work in your repository, with access you grant and can revoke at any time. On a new build, each milestone is pushed to your own GitHub or GitLab organization once it is paid. Production data stays in your cloud account: development runs on seed or anonymized data, and your customers' data is not copied to anyone's own machines. Secrets go in your secret manager, never in the repo or in chat. The NDA is signed before the first call and covers anyone I bring in on a larger scope; at handoff all of our access is removed and any copies are deleted.",
    rateIntro: 'Starting points:',
    rateOutro: 'After a 30-minute scoping call you get one flat quote for your scope, never an hourly bill.',
    outcomes: {
      'yelo-sale': 'Fleet owners sell cars in live online auctions instead of closed deals',
      'qoralia': 'Cities see which climate projects are feasible, and which grants fit them',
      'khebraos': 'A teacher launches a branded Arabic academy, with course drafts written by AI',
      'phonic-maps': "Every location's reviews and replies in one place",
      'recovery-advisers': 'Clients follow their case live in their own portal',
    },
    hi: "Hi, I'm Ahmed. You'll work with me directly, from the first call to launch.",
    heroSub: "I design, build and ship your product end to end: web, mobile and AI, as one fixed price or a monthly retainer. Real-time and multi-tenant systems are my specialty, with over six years in production across the Gulf, the US and the UK.",
    proof: "Recommended by clients and managers at Recovery Advisers, Yelo Sale, Phonic Maps, Compass Med and Ibdaa Course. Read what they say ↓",
    caseCta: 'Need something like this built?',
    caseService: {"build":"Planning something similar? Start with a fixed-price build","review":"Running a system like this already? Start with a code & architecture review","monthly":"Have a live product that needs steady senior work? See monthly engineering"},
    headings: {
      'Every system, shipped & linked.': "Live products I've built.",
      'Four steps, then we ship.': 'How a project runs.',
      'Three ways to put me to work.': 'Three ways to work with me.',
      'What colleagues actually said.': "What people I've worked with say.",
      'Ship the system you actually need.': "Tell me what you're building.",
      'Clear packages, scoped to you.': 'Prices, up front.',
      'The questions everyone asks.': 'Common questions.',
      'Six lanes I work in fluently.': 'What I build.',
      "Domains I've shipped real systems for.": "Industries I've worked in.",
      'Concepts, demos, and recent builds.': 'Smaller client builds.',
      'Shipped for teams across 17+ countries.': 'Clients and products in 17+ countries.',
      "Logos of teams & products I've shipped.": "Teams and products I've shipped for.",
      'The stack, without the buzzwords.': 'The stack I use.',
      'What you usually get vs. what I bring.': 'Why clients work with me directly.',
      'Find me where you work.': 'Find me online.',
    },
    text: [
      ['real-time, multi-tenant SaaS — live bidding', 'real-time, multi-tenant SaaS: live bidding'],
      ['Architecture, backend, web, mobile and infra — one engineer who can hold the whole rope.', 'Architecture, backend, web, mobile and infra, with one senior engineer accountable for all of it.'],
      ['Tenant isolation, role boundaries, billing-aware data — I build platforms', 'Tenant isolation, role boundaries and billing-aware data. I build platforms'],
      ['The full portfolio — flagship SaaS first, then the rest. Each entry links straight to the live product, store listing, or admin surface, pulled from my GitHub profile.', 'Flagship SaaS first, then the rest. Every entry links to the live product, its store listing or its admin panel.'],
      ["My process isn't proprietary — it's just disciplined. Same shape whether the engagement is six weeks or six months.", 'Nothing proprietary: the same four steps whether the work takes six weeks or six months.'],
      ['Docs, runbooks, and a clean README. Whether your team takes it from v2 or I stay on retainer — handoff is part of the work.', "Docs, runbook and deploy access, with code in your repository from day one and yours once paid. Then 30 days of fixes, whether your team takes over or I stay on retainer."],
      ["Prefer a custom or longer-term setup? Here's how we can work together — every engagement starts with one 30-minute call.", "Want something custom or longer-term? Here's how we can work together. Every engagement starts with one 30-minute call."],
      ['Retainer for continuous delivery — new features, maintenance, and scaling — with the docs and runbooks your team can run on.', 'A monthly retainer for new features, maintenance and scaling, with docs and runbooks your team can use.'],
      ['Every project is quoted after a 30-minute scoping call — no surprises, no hourly drift.', 'Every project is quoted after a 30-minute scoping call: a build as one fixed price, a retainer as one flat monthly fee.'],
      ['One real screen of your product, built and deployed — free.', 'One real screen of your product, built and deployed, for free.'],
      ['One screen or one page, genuinely built — not a mockup', 'One screen or one page, really built, not a mockup'],
      ['No obligation — stop there and you owe nothing', 'No obligation: stop there and you owe nothing'],
      ["One clearly defined slice — not 'the whole product'", "One clearly defined slice, not 'the whole product'"],
      ["No lock-in — 30 days' notice", "No lock-in, 30 days' notice"],
      ['RAG or LLM features in production — retrieval, evals', 'RAG or LLM features in production: retrieval, evals'],
      ["If yours isn't here, ask it directly — bottom of the page.", "If yours isn't here, ask me directly at the bottom of the page."],
      ['Most start as a 3-week scoped build — a defined slice', 'Most start as a 3-week scoped build: a defined slice'],
      ["What I actually reach for, and why. No frameworks-of-the-month — just the boring tools that survive contact with production.", "What I use, and why. Mostly proven tools that hold up in production."],
      ["Five principles I apply across every project. They're not laws — they're priors I'm willing to break with evidence.", "Five principles I apply on every project, and drop when the evidence says otherwise."],
      ["Not a brag list — a spec. If any of these feel like they're missing on your current project, that's where I help.", "What you can expect when we work together."],
      ["Backend, web, mobile, infra — held together by one person.", "Backend, web, mobile and infra, with one person accountable for all of it."],
      ["Quotes business outcomes — and the trade-offs to get there.", "Talks in business outcomes, and the trade-offs behind them."],
      ["Every mark is a real product I built or contributed to — from Gulf SaaS platforms to a fleet of US & UK pharmacy brands. Hover to pause; click any logo to open its live site.", "Every name here is a real product I built or contributed to, from Gulf SaaS platforms to US and UK pharmacy brands. Each one opens its live site."],
      ["A senior engineer's range, narrowed to what I actually ship — not what's on the résumé. Most projects sit across two or three of these at once.", "What I build most often. Most projects combine two or three of these."],
      ['UAE, Saudi Arabia, the United States, and Egypt.', 'UAE, Saudi Arabia, the United States, the UK, Spain and Egypt.'],
      ['Design concepts, client demos and smaller builds — all live on my own domain, so you can click through them instead of taking my word for it. Each one is labelled for what it actually is.', 'Client work and client demos, live on my own domain so you can click through them. Each one is labelled for what it is.'],
      ['Concepts & builds', 'Client builds'],
      ['Customer · Employee · Manager apps — App Store & Play coming soon', 'Customer · Employee · Manager apps for iOS and Android'],
      ['Recommendations from people who managed me directly, verified on LinkedIn.', 'Clients and the people who managed me, in their own words. The LinkedIn-verified one is marked.'],
      ["Architecture reviews, system design, schema and code audits. The 30-minute call that saves you from a six-month rewrite.", "A written review of your architecture, schema and code in five business days, before a decision you can’t cheaply undo."],
      ["Source, pinned projects & ML notebooks.", "My public code. Client work stays private."],
      ["ElastiCache, PayFort.", "ElastiCache."],
      ["Two calls, a shared doc, and a clear definition of done before code.", "The 30-minute scoping call, then a written scope and a fixed price within 2 business days, and a clear definition of done before any code."],
      ["You see real software inside two weeks, not a Gantt chart.", "You see real software inside two weeks, then a demo every week on a staging URL you can open."],
      ["B2B2C vehicle auction & sales platform — real-time live bidding across web and mobile.", "B2B2C vehicle auction and sales platform with real-time bidding on web, iOS and Android."],
      ["Decarbonization planning platform for municipalities — AI-assisted climate intervention & funding.", "Decarbonization planning platform for municipalities, with AI-assisted search for grants and interventions."],
      ["Arabic-first all-in-one academy platform — launch a branded school at username.khebraos.com.", "Arabic-first academy platform where every school gets its own branded subdomain."],
      ["Debt-recovery & case management — internal app + multi-tenant client portal, webhook-synced.", "Debt-recovery case management: an internal app, a mobile app for the team on iOS and Android, and a multi-tenant client portal kept in sync by webhooks."],
    ],
    position: 'I treat a product as one system, not a pile of features. I design how the parts fit together, build every layer, and stay on the hook when it has to scale.',
    contactTitle: 'Let’s talk.',
    projectForm: {"title": "Or tell me about the project here", "sub": "Two minutes to fill in. I reply personally, usually within a day.", "need": "Which service is closest?", "choose": "Choose one…", "notSure": "Not sure yet", "name": "Your name", "email": "Email", "company": "Company or product URL", "optional": "optional", "brief": "What are you building, and what do you need from me?", "briefPh": "The product, who it is for, where it stands today, and the timeline you have in mind.", "submit": "Send project details", "note": "No newsletter, no sequence. Your details go to my inbox and nowhere else.", "sentTitle": "Got it, thank you.", "sentBody": "Your message is in my inbox. I'll reply personally, usually within a day."},
    brandsSub: 'More real products and teams I built for, beyond the case studies above: from a bank and an e-learning platform to US and UK pharmacy brands. Each name opens its live site.',
    addonsTitle: 'Focused builds',
    toolbeltMore: ['Show all 60+ tools', 'Show fewer'],
  },
  ar: {
    navCta: 'احجز مكالمة',
    recs: 'توصيات',
    hireAsk: 'تحتاج إلى بناء نظام، أو تبحث عن مهندس أول؟',
    rateQ: 'ما سعرك؟',
    existingQ: "هل يمكنك العمل على شيفرة قائمة؟",
    existingA: "نعم. معظم مراجعات عيادة المعمارية تبدأ من مستودع يعمل في الإنتاج بالفعل، وأُعيد بناء Recovery Advisers بينما ظلّ الفريق يستخدمه كل يوم. أقرأ الشيفرة أولًا، ثم نتّفق على ما يتغيّر وبأي ترتيب.",
    dataQ: "كيف تتعامل مع الكود والبيانات الخاصة بنا؟",
    dataA: "على منتج قائم أعمل داخل مستودعك بصلاحيات تمنحها أنت ويمكنك سحبها في أي وقت. وفي البناء الجديد تُرفع كل مرحلة إلى مؤسستك على GitHub أو GitLab بعد سدادها. تبقى بيانات الإنتاج في حسابك السحابي: التطوير يتم على بيانات تجريبية أو مُجهّلة، ولا تُنسخ بيانات عملائك إلى أجهزة أي أحد. تُحفظ الأسرار في مدير الأسرار لديك، لا في المستودع ولا في المحادثات. نوقّع اتفاقية السرّية قبل أول مكالمة، وتشمل كل من أستعين به في المشاريع الأكبر؛ وعند التسليم تُزال صلاحياتنا جميعًا وتُحذف أي نسخ.",
    rateIntro: 'نقاط البداية:',
    rateOutro: 'بعد مكالمة تحديد نطاق مدتها ٣٠ دقيقة تحصل على عرض سعر ثابت لنطاقك، لا فاتورة بالساعة.',
    outcomes: {
      'yelo-sale': 'يبيع أصحاب الأساطيل سياراتهم في مزادات مباشرة على الإنترنت بدل الصفقات المغلقة',
      'qoralia': 'ترى المدن أي مشاريع المناخ ممكنة، وأي المنح تناسبها',
      'khebraos': 'يطلق المعلّم أكاديمية عربية باسمه، ويكتب الذكاء الاصطناعي مسودّات دوراته',
      'phonic-maps': 'تقييمات كل الفروع والردود عليها في مكان واحد',
      'recovery-advisers': 'يتابع العملاء قضاياهم مباشرةً من بوابتهم الخاصة',
    },
    hi: 'أهلًا، أنا أحمد. ستعمل معي مباشرةً، من أول مكالمة حتى الإطلاق.',
    heroSub: "أصمّم منتجك وأبنيه وأطلقه من البداية إلى النهاية: الويب والجوّال والذكاء الاصطناعي، بسعر ثابت أو بعقد شهري. تخصّصي الأنظمة الفورية ومتعدّدة المستأجرين، مع أكثر من ست سنوات في الإنتاج عبر الخليج والولايات المتحدة والمملكة المتحدة.",
    proof: "موصًى بي من عملاء ومديرين في Recovery Advisers وYelo Sale وPhonic Maps وCompass Med وIbdaa Course. اقرأ ما قالوه ↓",
    caseCta: 'تحتاج إلى نظام مثل هذا؟',
    caseService: {"build":"تخطّط لشيء مشابه؟ ابدأ ببناء بسعر ثابت","review":"لديك نظام مشابه قيد التشغيل؟ ابدأ بمراجعة الكود والمعمارية","monthly":"لديك منتج قائم يحتاج إلى خبرة هندسية منتظمة؟ اطّلع على الدعم الهندسي الشهري"},
    headings: {
      'كل نظام، سُلّم ورُبط.': 'منتجات بنيتها وتعمل الآن.',
      'أربع خطوات، ثم نُطلق.': 'كيف يسير المشروع.',
      'ثلاث طرق لتشغيلي.': 'ثلاث طرق للعمل معي.',
      'ما قاله الزملاء فعلًا.': 'ماذا يقول من عملوا معي.',
      'أطلق النظام الذي تحتاجه فعلًا.': 'أخبرني بما تبنيه.',
      'باقات واضحة، مصمّمة لك.': 'الأسعار بوضوح من البداية.',
      'الأسئلة التي يطرحها الجميع.': 'أسئلة شائعة.',
      'ستّة مجالات أعمل فيها بطلاقة.': 'ما أبنيه.',
      'مجالات سلّمت لها أنظمة حقيقية.': 'قطاعات عملت فيها.',
      'مفاهيم وعروض تجريبية وأعمال حديثة.': 'أعمال أصغر لعملاء.',
      'سلّمت لفِرَق عبر ١٧+ دولة.': 'عملاء ومنتجات في ١٧+ دولة.',
      'شعارات فِرَق ومنتجات سلّمتها.': 'فِرَق ومنتجات عملت معها.',
      'المنظومة التقنية، دون مصطلحات رنّانة.': 'التقنيات التي أستخدمها.',
      'ما تحصل عليه عادةً مقابل ما أقدّمه.': 'لماذا يعمل العملاء معي مباشرةً.',
      'اعثر عليّ حيث تعمل.': 'حساباتي على الإنترنت.',
    },
    text: [
      ["مرّر للإيقاف المؤقّت؛ انقر أي شعار لفتح موقعه الحيّ.", "كل اسم يفتح موقعه الحيّ."],
      ['الإمارات والسعودية والولايات المتحدة ومصر.', 'الإمارات والسعودية والولايات المتحدة والمملكة المتحدة وإسبانيا ومصر.'],
      ['مفاهيم تصميمية وعروض تجريبية لعملاء وأعمال أصغر — جميعها منشورة على نطاقي الخاص، لتتصفّحها بنفسك بدل أن تأخذ كلامي. وكلٌّ منها موسوم بما هو عليه فعلًا.', 'أعمال وعروض تجريبية لعملاء، منشورة على نطاقي الخاص لتتصفّحها بنفسك. وكلٌّ منها موسوم بما هو عليه.'],
      ['مفاهيم وأعمال', 'أعمال لعملاء'],
      ['تطبيقات العميل · الموظّف · المدير — App Store وPlay قريبًا', 'تطبيقات العميل · الموظّف · المدير لنظامي iOS وAndroid'],
      ['توصيات من أشخاص أداروني مباشرةً، موثّقة على LinkedIn.', 'عملاء وأشخاص أداروني، بكلماتهم. والتوصية الموثّقة على LinkedIn عليها علامة.'],
      ['احجز مكالمة تحديد نطاق مدتها ٣٠ دقيقة', 'احجز مكالمة مدتها ٣٠ دقيقة'],
      ["مراجعات معمارية، تصميم أنظمة، تدقيق مخطّطات وشيفرة. مكالمة الـ ٣٠ دقيقة التي تنقذك من إعادة كتابة تستغرق ستّة أشهر.", "مراجعة مكتوبة لمعمارية نظامك ومخطّط بياناته وشيفرته خلال خمسة أيام عمل، قبل قرار يصعب التراجع عنه لاحقًا."],
      ["المصدر والمشاريع المثبّتة ودفاتر ML.", "شيفرتي العامة. أعمال العملاء تبقى خاصة."],
      ["ElastiCache، PayFort.", "ElastiCache."],
      ["عمليتي ليست حِكرًا — إنها منضبطة فحسب. الشكل ذاته سواء استمرّ التعاقد ستّة أسابيع أو ستّة أشهر.", "لا أسرار في طريقتي: الخطوات الأربع نفسها، سواء استمرّ العمل ستّة أسابيع أو ستّة أشهر."],
      ["Saeed Al-Badry, MBA", "سعيد البدري، MBA"],
      ["المعمارية والـ Backend والويب والجوّال والبنية التحتية — مهندس واحد يمسك الحبل كاملًا.", "المعمارية والـ Backend والويب والجوّال والبنية التحتية، ومهندس أول واحد مسؤول عنها كلها."],
      ["Backend، ويب، جوّال، بنية تحتية — يجمعها شخص واحد.", "الـ Backend والويب والجوّال والبنية التحتية، وشخص واحد مسؤول عنها كلها."],
      ["المحفظة الكاملة — منصّات SaaS الرئيسية أولًا، ثم البقية. كل مدخل يرتبط مباشرةً بالمنتج الحيّ أو صفحة المتجر أو لوحة الإدارة، مسحوبًا من ملفّي على GitHub.", "منصّات SaaS الرئيسية أولًا، ثم البقية. كل مدخل يرتبط بالمنتج الحيّ أو صفحة المتجر أو لوحة الإدارة."],
      ["تفضّل إعدادًا مخصّصًا أو أطول مدى؟ إليك كيف يمكننا العمل معًا — كل تعاقد يبدأ بمكالمة ٣٠ دقيقة.", "تريد شيئًا مخصّصًا أو أطول مدى؟ إليك كيف يمكننا العمل معًا. كل تعاقد يبدأ بمكالمة واحدة مدتها ٣٠ دقيقة."],
      ["نقاط انطلاق شفّافة لأكثر التعاقدات شيوعًا. كل مشروع يُسعّر بعد مكالمة ٣٠ دقيقة — دون مفاجآت، دون انجراف بالساعة.", "نقاط انطلاق شفّافة لأكثر التعاقدات شيوعًا. كل مشروع يُسعَّر بعد مكالمة تحديد نطاق مدتها ٣٠ دقيقة: البناء بسعر ثابت واحد، والتعاقد المستمر برسوم شهرية ثابتة."],
      ["نطاق مهندس أوّل، مُضيَّق إلى ما أسلّمه فعلًا — لا ما هو مكتوب في السيرة الذاتية. معظم المشاريع تقع عبر اثنين أو ثلاثة منها في آنٍ واحد.", "ما أبنيه في أغلب الأحيان. معظم المشاريع تجمع اثنين أو ثلاثة منها."],
      ["إن لم يكن سؤالك هنا، فاطرحه مباشرةً — أسفل الصفحة.", "إن لم يكن سؤالك هنا، فاسألني مباشرةً أسفل الصفحة."],
      ["ما ألجأ إليه فعلًا، ولماذا. لا أطر «هذا الشهر» — بل الأدوات المملّة التي تنجو من ملامسة الإنتاج.", "ما أستخدمه، ولماذا. في الغالب أدوات مجرَّبة تصمد في الإنتاج."],
      ["خمسة مبادئ أطبّقها في كل مشروع. ليست قوانين — بل افتراضات مستعدّ لكسرها أمام الأدلّة.", "خمسة مبادئ أطبّقها في كل مشروع، وأتخلّى عنها حين تقول الأدلّة غير ذلك."],
      ["ليست قائمة تباهٍ — بل مواصفات. إن شعرت أن أيًّا من هذه ناقص في مشروعك الحالي، فهناك أساعد.", "ما يمكنك توقّعه حين نعمل معًا."],
      ["مكالمتان، ومستند مشترك، وتعريف واضح لـ«المُنجَز» قبل الشيفرة.", "مكالمة تحديد النطاق (٣٠ دقيقة)، ثم نطاق مكتوب وسعر ثابت خلال يومَي عمل، وتعريف واضح لـ«المُنجَز» قبل أي شيفرة."],
      ["ترى برمجيات حقيقية خلال أسبوعين، لا مخطّط Gantt.", "ترى برمجيات حقيقية خلال أسبوعين، ثم عرضًا كل أسبوع على رابط تجريبي يمكنك فتحه."],
      ["مستندات، وكتب تشغيل، وملف README نظيف. سواء استلم فريقك من الإصدار الثاني أو بقيتُ على تعاقد — التسليم جزء من العمل.", "مستندات وكتاب تشغيل وصلاحيات النشر، والشيفرة في مستودعك من اليوم الأول وملكك بعد الدفع. ثم ٣٠ يومًا من الإصلاحات، سواء استلم فريقك أو بقيتُ على تعاقد."],
      ["منصّة B2B2C لمزادات وبيع المركبات — مزايدة حيّة فورية عبر الويب والجوّال.", "منصّة B2B2C لمزادات وبيع المركبات، بمزايدة فورية على الويب وiOS وAndroid."],
      ["منصّة تخطيط إزالة الكربون للبلديات — تدخّل مناخي وتمويل مدعومان بالذكاء الاصطناعي.", "منصّة لتخطيط إزالة الكربون للبلديات، مع بحث عن المنح والتدخّلات بمساعدة الذكاء الاصطناعي."],
      ["منصّة أكاديمية متكاملة عربية أولًا — أطلق مدرسة بعلامتك على username.khebraos.com.", "منصّة أكاديميات عربية أولًا، لكل مدرسة فيها نطاق فرعي بعلامتها الخاصة."],
      ["تحصيل الديون وإدارة القضايا — تطبيق داخلي + بوابة عملاء متعدّدة المستأجرين، متزامنة عبر Webhook.", "إدارة قضايا تحصيل الديون: تطبيق داخلي، وتطبيق جوّال للفريق على iOS وAndroid، وبوابة عملاء متعدّدة المستأجرين متزامنة عبر Webhook."],
    ],
    position: 'أتعامل مع المنتج كنظام واحد، لا كمجموعة مزايا متفرّقة. أصمّم كيف تترابط أجزاؤه، وأبني كل طبقاته، وأبقى مسؤولًا عنه حين يكبر.',
    contactTitle: 'لنتحدّث.',
    projectForm: {"title": "أو أخبرني عن مشروعك هنا", "sub": "تعبئة النموذج تستغرق دقيقتين. أردّ بنفسي، عادةً خلال يوم.", "need": "أيّ خدمة أقرب لما تحتاجه؟", "choose": "اختر واحدة…", "notSure": "لم أحدّد بعد", "name": "اسمك", "email": "البريد الإلكتروني", "company": "الشركة أو رابط المنتج", "optional": "اختياري", "brief": "ماذا تبني، وما الذي تحتاجه مني؟", "briefPh": "المنتج، ولمن هو، وأين وصل اليوم، والجدول الزمني الذي تفكّر فيه.", "submit": "أرسل تفاصيل المشروع", "note": "لا نشرات بريدية ولا رسائل متتابعة. تصل بياناتك إلى بريدي فقط.", "sentTitle": "وصلت رسالتك، شكرًا لك.", "sentBody": "رسالتك في بريدي الآن. سأردّ بنفسي، عادةً خلال يوم."},
    brandsSub: 'منتجات وفرق حقيقية أخرى بنيت لها، غير دراسات الحالة أعلاه: من بنك ومنصّة تعليم إلى علامات صيدليات أمريكية وبريطانية. كل اسم يفتح موقعه الحيّ.',
    addonsTitle: 'مشاريع مركّزة',
    toolbeltMore: ['عرض كل الأدوات (٦٠+)', 'عرض أقل'],
  },
  de: {
    navCta: 'Gespräch buchen',
    recs: 'Empfehlungen',
    hireAsk: 'Sie brauchen ein System oder suchen einen Senior-Engineer?',
    rateQ: 'Wie hoch ist Ihr Satz?',
    existingQ: "Können Sie an einer bestehenden Codebasis arbeiten?",
    existingA: "Ja. Die meisten Reviews der Architektur-Klinik beginnen mit einem Repo, das schon in Produktion läuft, und Recovery Advisers wurde umgebaut, während das Team täglich damit weiterarbeitete. Ich lese zuerst den Code, dann vereinbaren wir, was sich in welcher Reihenfolge ändert.",
    dataQ: "Wie gehen Sie mit unserem Code und unseren Daten um?",
    dataA: "Bei einem bestehenden Produkt arbeite ich in Ihrem Repository, mit Zugängen, die Sie vergeben und jederzeit entziehen können. Bei einem neuen Build wird jeder Meilenstein nach Bezahlung in Ihre eigene GitHub- oder GitLab-Organisation übertragen. Produktionsdaten bleiben in Ihrem Cloud-Konto: Entwickelt wird mit Seed- oder anonymisierten Daten, und Ihre Kundendaten werden auf keine privaten Geräte kopiert. Secrets liegen in Ihrem Secret Manager, nie im Repo oder im Chat. Die NDA wird vor dem ersten Gespräch unterschrieben und gilt für alle, die ich bei größeren Projekten hinzuziehe; bei der Übergabe werden alle unsere Zugänge entfernt und Kopien gelöscht.",
    rateIntro: 'Einstiegspreise:',
    rateOutro: 'Nach einem 30-minütigen Scoping-Call bekommen Sie ein Festpreisangebot für Ihren Umfang, keine Stundenrechnung.',
    outcomes: {
      'yelo-sale': 'Flottenbesitzer verkaufen Fahrzeuge in Live-Online-Auktionen statt in geschlossenen Deals',
      'qoralia': 'Städte sehen, welche Klimaprojekte machbar sind und welche Fördermittel passen',
      'khebraos': 'Lehrende starten eine eigene arabische Akademie, die KI entwirft die Kurse',
      'phonic-maps': 'Bewertungen und Antworten aller Standorte an einem Ort',
      'recovery-advisers': 'Mandanten verfolgen ihren Fall live im eigenen Portal',
    },
    hi: 'Hallo, ich bin Ahmed. Sie arbeiten direkt mit mir, vom ersten Gespräch bis zum Launch.',
    heroSub: "Ich konzipiere, baue und liefere Ihr Produkt end to end: Web, Mobile und KI, zum Festpreis oder als monatlicher Retainer. Mein Schwerpunkt sind Echtzeit- und Multi-Tenant-Systeme, mit über sechs Jahren in Produktion im Golfraum, in den USA und in Großbritannien.",
    proof: "Empfohlen von Kunden und Vorgesetzten bei Recovery Advisers, Yelo Sale, Phonic Maps, Compass Med und Ibdaa Course. Was sie sagen ↓",
    caseCta: 'Sie brauchen etwas Ähnliches?',
    caseService: {"build":"Sie planen etwas Ähnliches? Starten Sie mit der Entwicklung zum Festpreis","review":"Sie betreiben schon ein solches System? Starten Sie mit einem Code- & Architektur-Review","monthly":"Ein Live-Produkt, das laufend Senior-Arbeit braucht? Zur monatlichen Entwicklung"},
    headings: {
      "Jedes System, geliefert & verlinkt.": "Live-Produkte, die ich gebaut habe.",
      "Vier Schritte, dann liefern wir.": "So läuft ein Projekt ab.",
      "Drei Wege, mich einzusetzen.": "Drei Wege der Zusammenarbeit.",
      "Was Kollegen tatsächlich gesagt haben.": "Was Kunden und Kollegen sagen.",
      "Liefern Sie das System, das Sie wirklich brauchen.": "Erzählen Sie mir, was Sie bauen.",
      "Klare Pakete, auf Sie zugeschnitten.": "Preise, offen vorab.",
      "Die Fragen, die alle stellen.": "Häufige Fragen.",
      "Sechs Bereiche, in denen ich fließend arbeite.": "Was ich baue.",
      "Domänen, für die ich echte Systeme geliefert habe.": "Branchen, in denen ich gearbeitet habe.",
      "Logos of teams & products I've shipped.": "Teams und Produkte, für die ich geliefert habe.",
      "Der Stack, ohne die Buzzwords.": "Mein Tech-Stack.",
      "Was Sie üblicherweise bekommen vs. was ich mitbringe.": "Warum Kunden direkt mit mir arbeiten.",
      "Finden Sie mich, wo Sie arbeiten.": "Hier finden Sie mich online.",
      'Konzepte, Demos und neuere Arbeiten.': 'Kleinere Kundenprojekte.',
      'Geliefert für Teams in 17+ Ländern.': 'Kunden und Produkte in 17+ Ländern.',
    },
    text: [
      ["Every mark is a real product I built or contributed to — from Gulf SaaS platforms to a fleet of US & UK pharmacy brands. Hover to pause; click any logo to open its live site.", "Jeder Name ist ein echtes Produkt, das ich gebaut oder mitentwickelt habe, von SaaS-Plattformen am Golf bis zu Apothekenmarken in den USA und Großbritannien. Jeder Link öffnet die Live-Website."],
      ['VAE, Saudi-Arabien, die Vereinigten Staaten und Ägypten.', 'VAE, Saudi-Arabien, die USA, Großbritannien, Spanien und Ägypten.'],
      ['Designkonzepte, Kunden-Demos und kleinere Builds — alle live auf meiner eigenen Domain, damit Sie durchklicken können, statt mir zu glauben. Jedes ist als das gekennzeichnet, was es wirklich ist.', 'Kundenarbeiten und Kunden-Demos, live auf meiner eigenen Domain zum Durchklicken. Jede ist als das gekennzeichnet, was sie ist.'],
      ['Konzepte & Builds', 'Kundenprojekte'],
      ['Kunden- · Mitarbeiter- · Manager-Apps — App Store & Play demnächst', 'Kunden- · Mitarbeiter- · Manager-Apps für iOS und Android'],
      ['Empfehlungen von Personen, die mich direkt geführt haben, verifiziert auf LinkedIn.', 'Kunden und Vorgesetzte, in ihren eigenen Worten. Die auf LinkedIn verifizierte Empfehlung ist markiert.'],
      ["Architektur-Reviews, Systemdesign, Schema- und Code-Audits. Der 30-minütige Call, der Ihnen eine sechsmonatige Neuschreibung erspart.", "Ein schriftliches Review Ihrer Architektur, Ihres Schemas und Ihres Codes in fünf Werktagen, bevor Sie etwas entscheiden, das sich nur teuer rückgängig machen lässt."],
      ["Quellcode, angepinnte Projekte & ML-Notebooks.", "Mein öffentlicher Code. Kundenarbeit bleibt privat."],
      ["ElastiCache, PayFort.", "ElastiCache."],
      ["Das vollständige Portfolio — zuerst die Flaggschiff-SaaS, dann der Rest. Jeder Eintrag verlinkt direkt zum Live-Produkt, zum Store-Eintrag oder zur Admin-Oberfläche, gezogen aus meinem GitHub-Profil.", "Zuerst die Flaggschiff-SaaS, dann der Rest. Jeder Eintrag verlinkt auf das Live-Produkt, den Store-Eintrag oder das Admin-Panel."],
      ["Mein Prozess ist nicht proprietär — er ist einfach diszipliniert. Dieselbe Form, ob das Engagement sechs Wochen oder sechs Monate dauert.", "Nichts Geheimes: dieselben vier Schritte, ob die Arbeit sechs Wochen oder sechs Monate dauert."],
      ["Lieber ein individuelles oder längerfristiges Setup? So können wir zusammenarbeiten — jedes Engagement beginnt mit einem 30-minütigen Call.", "Etwas Individuelles oder Längerfristiges? So können wir zusammenarbeiten. Jede Zusammenarbeit beginnt mit einem 30-minütigen Gespräch."],
      ["Jedes Projekt wird nach einem 30-minütigen Call kalkuliert — keine Überraschungen, kein Stunden-Drift.", "Jedes Projekt wird nach einem 30-minütigen Gespräch kalkuliert: ein Build zum Festpreis, ein Retainer zur festen Monatspauschale."],
      ["Die Bandbreite eines Senior-Entwicklers, eingegrenzt auf das, was ich tatsächlich liefere — nicht auf das, was im Lebenslauf steht. Die meisten Projekte liegen gleichzeitig über zwei oder drei davon.", "Was ich am häufigsten baue. Die meisten Projekte verbinden zwei oder drei davon."],
      ["Wenn Ihre nicht dabei ist, stellen Sie sie direkt — am Ende der Seite.", "Wenn Ihre Frage fehlt, stellen Sie sie mir direkt unten auf der Seite."],
      ["Wofür ich tatsächlich greife, und warum. Keine Frameworks-des-Monats — nur die langweiligen Werkzeuge, die den Kontakt mit der Produktion überleben.", "Was ich einsetze, und warum. Vor allem bewährte Werkzeuge, die im Produktivbetrieb halten."],
      ["Fünf Prinzipien, die ich auf jedes Projekt anwende. Es sind keine Gesetze — es sind Annahmen, die ich bei Belegen zu brechen bereit bin.", "Fünf Prinzipien, die ich in jedem Projekt anwende und aufgebe, wenn die Belege dagegen sprechen."],
      ["Keine Angeberliste — eine Spezifikation. Wenn sich etwas davon in Ihrem aktuellen Projekt vermisst anfühlt, dort helfe ich.", "Was Sie von der Zusammenarbeit erwarten können."],
      ["Architektur, Backend, Web, Mobile und Infrastruktur — ein Entwickler, der das ganze Seil halten kann.", "Architektur, Backend, Web, Mobile und Infrastruktur, mit einem Senior-Entwickler, der für alles verantwortlich ist."],
      ["Backend, Web, Mobile, Infra — von einer Person zusammengehalten.", "Backend, Web, Mobile und Infra, mit einer Person, die für alles verantwortlich ist."],
      ["Zwei Calls, ein gemeinsames Dokument und eine klare Definition von „fertig“ vor dem Code.", "Der 30-minütige Scoping-Call, dann innerhalb von 2 Werktagen ein schriftlicher Umfang mit Festpreis und eine klare Definition von „fertig“, bevor Code entsteht."],
      ["Sie sehen echte Software in zwei Wochen, kein Gantt-Diagramm.", "Sie sehen echte Software in zwei Wochen, danach jede Woche eine Demo auf einer Staging-URL, die Sie selbst öffnen können."],
      ["Docs, Runbooks und ein sauberes README. Ob Ihr Team ab v2 übernimmt oder ich auf Retainer bleibe — die Übergabe gehört zur Arbeit.", "Docs, Runbook und Deploy-Zugang; der Code liegt ab Tag eins in Ihrem Repository und gehört Ihnen nach Zahlung. Danach 30 Tage Fehlerbehebung, ob Ihr Team übernimmt oder ich auf Retainer bleibe."],
      ["B2B2C-Plattform für Fahrzeugauktionen und -verkauf — Echtzeit-Live-Gebote über Web und Mobile.", "B2B2C-Plattform für Fahrzeugauktionen und -verkauf mit Echtzeit-Geboten auf Web, iOS und Android."],
      ["Dekarbonisierungs-Planungsplattform für Kommunen — KI-gestützte Klimaintervention & Finanzierung.", "Dekarbonisierungs-Planungsplattform für Kommunen, mit KI-gestützter Suche nach Fördermitteln und Maßnahmen."],
      ["Arabisch-zuerst All-in-One-Akademieplattform — starte eine Marken-Schule unter benutzer.khebraos.com.", "Arabisch-zuerst-Akademieplattform, in der jede Schule eine eigene Marken-Subdomain bekommt."],
      ["Inkasso & Fallmanagement — interne App + Multi-Tenant-Kundenportal, per Webhook synchronisiert.", "Fallmanagement für Inkasso: eine interne App, eine Mobile-App für das Team auf iOS und Android und ein Multi-Tenant-Kundenportal, per Webhooks synchron gehalten."],
    ],
    position: "Ich behandle ein Produkt als ein System, nicht als Sammlung von Features. Ich entwerfe, wie die Teile zusammenspielen, baue jede Schicht und bleibe verantwortlich, wenn es wachsen muss.",
    contactTitle: 'Sprechen wir.',
    projectForm: {"title": "Oder erzählen Sie mir hier vom Projekt", "sub": "In zwei Minuten ausgefüllt. Ich antworte persönlich, meist innerhalb eines Tages.", "need": "Welche Leistung passt am ehesten?", "choose": "Bitte wählen…", "notSure": "Noch unklar", "name": "Ihr Name", "email": "E-Mail", "company": "Firma oder Produkt-URL", "optional": "optional", "brief": "Was bauen Sie, und was brauchen Sie von mir?", "briefPh": "Das Produkt, für wen es ist, wo es heute steht und welchen Zeitrahmen Sie im Kopf haben.", "submit": "Projektdetails senden", "note": "Kein Newsletter, keine Mail-Sequenz. Ihre Angaben landen nur in meinem Postfach.", "sentTitle": "Angekommen, danke.", "sentBody": "Ihre Nachricht ist in meinem Postfach. Ich antworte persönlich, meist innerhalb eines Tages."},
    brandsSub: 'Weitere echte Produkte und Teams, für die ich gebaut habe, über die Fallstudien oben hinaus: von einer Bank und einer E-Learning-Plattform bis zu Apothekenmarken in den USA und Großbritannien. Jeder Name öffnet die Live-Website.',
    addonsTitle: 'Fokussierte Projekte',
    toolbeltMore: ['Alle 60+ Tools zeigen', 'Weniger anzeigen'],
  },
  es: {
    navCta: 'Reservar una llamada',
    recs: 'Recomendaciones',
    hireAsk: '¿Necesitas construir un sistema o buscas un ingeniero senior?',
    rateQ: '¿Cuál es tu tarifa?',
    existingQ: "¿Puedes trabajar sobre un código existente?",
    existingA: "Sí. La mayoría de las revisiones de la Clínica de Arquitectura parten de un repositorio que ya está en producción, y Recovery Advisers se reconstruyó mientras el equipo lo seguía usando cada día. Primero leo el código y después acordamos qué cambia y en qué orden.",
    dataQ: "¿Cómo manejas nuestro código y nuestros datos?",
    dataA: "En un producto existente trabajo en tu repositorio, con accesos que tú concedes y puedes retirar en cualquier momento. En un build nuevo, cada hito se sube a tu propia organización de GitHub o GitLab una vez pagado. Los datos de producción se quedan en tu cuenta en la nube: se desarrolla con datos de prueba o anonimizados, y los datos de tus clientes no se copian a los dispositivos de nadie. Los secretos van en tu gestor de secretos, nunca en el repositorio ni en el chat. El NDA se firma antes de la primera llamada y cubre a cualquiera que sume en un proyecto mayor; en la entrega se retiran todos nuestros accesos y se borra cualquier copia.",
    rateIntro: 'Precios de partida:',
    rateOutro: 'Tras una llamada de 30 minutos recibes un precio cerrado para tu alcance, nunca una factura por horas.',
    outcomes: {
      'yelo-sale': 'Los propietarios de flotas venden vehículos en subastas en vivo, no en tratos cerrados',
      'qoralia': 'Las ciudades ven qué proyectos climáticos son viables y qué subvenciones encajan',
      'khebraos': 'Un docente lanza su propia academia en árabe, con borradores de cursos escritos por IA',
      'phonic-maps': 'Las reseñas y respuestas de todas las sedes en un solo lugar',
      'recovery-advisers': 'Los clientes siguen su caso en vivo desde su propio portal',
    },
    hi: 'Hola, soy Ahmed. Trabajarás directamente conmigo, desde la primera llamada hasta el lanzamiento.',
    heroSub: "Diseño, construyo y lanzo tu producto de principio a fin: web, móvil e IA, a precio cerrado o con un retainer mensual. Mi especialidad son los sistemas en tiempo real y multi-tenant, con más de seis años en producción en el Golfo, EE. UU. y el Reino Unido.",
    proof: "Recomendado por clientes y responsables de Recovery Advisers, Yelo Sale, Phonic Maps, Compass Med e Ibdaa Course. Lee lo que dicen ↓",
    caseCta: '¿Necesitas algo parecido?',
    caseService: {"build":"¿Planeas algo parecido? Empieza con un desarrollo a precio cerrado","review":"¿Ya tienes un sistema así en marcha? Empieza con una revisión de código y arquitectura","monthly":"¿Tienes un producto en marcha que necesita trabajo senior constante? Conoce la ingeniería mensual"},
    headings: {
      "Cada sistema, entregado y enlazado.": "Productos en vivo que he construido.",
      "Cuatro pasos, y entregamos.": "Cómo funciona un proyecto.",
      "Tres formas de ponerme a trabajar.": "Tres formas de trabajar conmigo.",
      "Lo que de verdad dijeron los colegas.": "Lo que dicen clientes y colegas.",
      "Construye el sistema que de verdad necesitas.": "Cuéntame qué estás construyendo.",
      "Paquetes claros, a tu medida.": "Precios claros desde el principio.",
      "Las preguntas que todos hacen.": "Preguntas frecuentes.",
      "Seis áreas en las que trabajo con fluidez.": "Lo que construyo.",
      "Dominios para los que he entregado sistemas reales.": "Sectores en los que he trabajado.",
      "Logos de equipos y productos que he entregado.": "Equipos y productos para los que he trabajado.",
      "El stack, sin palabras de moda.": "Mi stack técnico.",
      "Lo que sueles obtener vs. lo que yo aporto.": "Por qué los clientes trabajan conmigo directamente.",
      "Encuéntrame donde tú trabajas.": "Dónde encontrarme.",
      'Conceptos, demos y trabajos recientes.': 'Proyectos más pequeños para clientes.',
      'Entregado para equipos en 17+ países.': 'Clientes y productos en 17+ países.',
    },
    text: [
      ["Pasa el cursor para pausar; haz clic en cualquier logo para abrir su sitio en vivo.", "Cada nombre abre su sitio en vivo."],
      ['EAU, Arabia Saudí, Estados Unidos y Egipto.', 'EAU, Arabia Saudí, Estados Unidos, Reino Unido, España y Egipto.'],
      ['Conceptos de diseño, demos para clientes y trabajos más pequeños — todos publicados en mi propio dominio, para que los recorras en vez de creerme. Cada uno está etiquetado por lo que realmente es.', 'Trabajos y demos para clientes, publicados en mi propio dominio para que los recorras. Cada uno está etiquetado por lo que es.'],
      ['Conceptos y builds', 'Proyectos de clientes'],
      ['Apps de Cliente · Empleado · Gerente — App Store y Play próximamente', 'Apps de Cliente · Empleado · Gerente para iOS y Android'],
      ['Recomendaciones de personas que me supervisaron directamente, verificadas en LinkedIn.', 'Clientes y personas que me supervisaron, con sus propias palabras. La recomendación verificada en LinkedIn está marcada.'],
      ["Revisiones de arquitectura, diseño de sistemas, auditorías de esquema y código. La llamada de 30 minutos que te ahorra una reescritura de seis meses.", "Una revisión por escrito de tu arquitectura, esquema y código en cinco días hábiles, antes de una decisión que luego cueste deshacer."],
      ["Código, proyectos fijados y notebooks de ML.", "Mi código público. El trabajo con clientes es privado."],
      ["ElastiCache, PayFort.", "ElastiCache."],
      ["El portafolio completo — primero los SaaS insignia, luego el resto. Cada entrada enlaza directamente al producto en vivo, la ficha de la tienda o el panel de administración, extraído de mi perfil de GitHub.", "Primero los SaaS insignia, luego el resto. Cada entrada enlaza al producto en vivo, su ficha en la tienda o su panel de administración."],
      ["Mi proceso no es secreto — solo es disciplinado. La misma forma tanto si el encargo dura seis semanas como seis meses.", "Nada secreto: los mismos cuatro pasos, dure el trabajo seis semanas o seis meses."],
      ["¿Prefieres algo a medida o a más largo plazo? Así podemos trabajar juntos — cada colaboración empieza con una llamada de 30 minutos.", "¿Algo a medida o a más largo plazo? Así podemos trabajar juntos. Cada colaboración empieza con una llamada de 30 minutos."],
      ["Cada proyecto se presupuesta tras una llamada de 30 minutos — sin sorpresas, sin desvíos por hora.", "Cada proyecto se presupuesta tras una llamada de 30 minutos: un build a precio cerrado, un retainer con una cuota mensual fija."],
      ["El alcance de un ingeniero senior, reducido a lo que realmente entrego — no a lo que figura en el CV. La mayoría de proyectos abarcan dos o tres de estas a la vez.", "Lo que construyo con más frecuencia. La mayoría de proyectos combinan dos o tres de estas áreas."],
      ["Si la tuya no está aquí, pregúntala directamente — al final de la página.", "Si la tuya no está, pregúntame directamente al final de la página."],
      ["Lo que de verdad uso, y por qué. Nada de frameworks del mes — solo las herramientas aburridas que sobreviven al contacto con producción.", "Lo que uso, y por qué. Sobre todo herramientas probadas que aguantan en producción."],
      ["Cinco principios que aplico en cada proyecto. No son leyes — son criterios que estoy dispuesto a romper con evidencia.", "Cinco principios que aplico en cada proyecto, y que dejo de lado cuando la evidencia dice otra cosa."],
      ["No es una lista para presumir — es una especificación. Si sientes que falta alguno de estos en tu proyecto actual, ahí es donde ayudo.", "Lo que puedes esperar cuando trabajamos juntos."],
      ["Cada marca es un producto real que construí o en el que contribuí — desde plataformas SaaS del Golfo hasta una flota de marcas de farmacia de EE. UU. y Reino Unido. Cada nombre abre su sitio en vivo.", "Cada nombre es un producto real que construí o en el que contribuí, desde plataformas SaaS del Golfo hasta marcas de farmacia de EE. UU. y Reino Unido. Cada uno abre su sitio en vivo."],
      ["Arquitectura, backend, web, móvil e infraestructura — un solo ingeniero que sostiene toda la cuerda.", "Arquitectura, backend, web, móvil e infraestructura, con un ingeniero sénior responsable de todo."],
      ["Backend, web, móvil, infra — sostenidos por una sola persona.", "Backend, web, móvil e infra, con una sola persona responsable de todo."],
      ["Dos llamadas, un documento compartido y una definición clara de \"hecho\" antes de programar.", "La llamada de alcance de 30 minutos, luego un alcance por escrito y un precio cerrado en 2 días hábiles, y una definición clara de \"hecho\" antes de programar."],
      ["Ves software real en dos semanas, no un diagrama de Gantt.", "Ves software real en dos semanas y, después, una demo cada semana en una URL de staging que puedes abrir."],
      ["Documentación, runbooks y un README limpio. Tanto si tu equipo lo retoma desde la v2 como si sigo en retainer — el traspaso es parte del trabajo.", "Documentación, runbook y acceso al despliegue, con el código en tu repositorio desde el primer día y tuyo una vez pagado. Después, 30 días de correcciones, tanto si tu equipo lo retoma como si sigo en retainer."],
      ["Plataforma B2B2C de subastas y venta de vehículos — pujas en vivo en tiempo real en web y móvil.", "Plataforma B2B2C de subastas y venta de vehículos con pujas en tiempo real en web, iOS y Android."],
      ["Plataforma de planificación de descarbonización para municipios — intervención climática y financiación asistidas por IA.", "Plataforma de planificación de descarbonización para municipios, con búsqueda de subvenciones e intervenciones asistida por IA."],
      ["Plataforma de academia todo-en-uno árabe-primero — lanza una escuela de marca en usuario.khebraos.com.", "Plataforma de academias árabe-primero donde cada escuela tiene su propio subdominio de marca."],
      ["Recobro de deuda y gestión de casos — app interna + portal de clientes multi-tenant, sincronizado por webhooks.", "Gestión de casos de recobro: una app interna, una app móvil para el equipo en iOS y Android, y un portal de clientes multi-tenant sincronizado por webhooks."],
    ],
    position: "Trato un producto como un solo sistema, no como un montón de funciones. Diseño cómo encajan las piezas, construyo cada capa y sigo respondiendo cuando tiene que escalar.",
    contactTitle: 'Hablemos.',
    projectForm: {"title": "O cuéntame aquí sobre el proyecto", "sub": "Se rellena en dos minutos. Respondo personalmente, normalmente en un día.", "need": "¿Qué servicio encaja mejor contigo?", "choose": "Elige uno…", "notSure": "Aún no lo sé", "name": "Tu nombre", "email": "Email", "company": "Empresa o URL del producto", "optional": "opcional", "brief": "¿Qué estás construyendo y qué necesitas de mí?", "briefPh": "El producto, para quién es, en qué punto está hoy y el plazo que tienes en mente.", "submit": "Enviar detalles del proyecto", "note": "Sin newsletter ni secuencias. Tus datos solo llegan a mi bandeja de entrada.", "sentTitle": "Recibido, gracias.", "sentBody": "Tu mensaje está en mi bandeja de entrada. Respondo personalmente, normalmente en un día."},
    brandsSub: 'Más productos y equipos reales para los que construí, además de los casos de arriba: desde un banco y una plataforma de e-learning hasta marcas de farmacia de EE. UU. y Reino Unido. Cada nombre abre su sitio en vivo.',
    addonsTitle: 'Proyectos acotados',
    toolbeltMore: ['Ver las 60+ herramientas', 'Ver menos'],
  },
  fr: {
    navCta: 'Réserver un appel',
    recs: 'Recommandations',
    hireAsk: 'Vous avez un système à construire ou recrutez un ingénieur senior ?',
    rateQ: 'Quel est votre tarif ?',
    existingQ: "Pouvez-vous travailler sur une base de code existante ?",
    existingA: "Oui. La plupart des revues de la Clinique d’Architecture partent d’un dépôt déjà en production, et Recovery Advisers a été refondu pendant que l’équipe continuait à l’utiliser chaque jour. Je lis d’abord le code, puis nous convenons de ce qui change et dans quel ordre.",
    dataQ: "Comment gérez-vous notre code et nos données ?",
    dataA: "Sur un produit existant, je travaille dans votre dépôt, avec des accès que vous accordez et pouvez retirer à tout moment. Sur un nouveau build, chaque jalon est poussé dans votre propre organisation GitHub ou GitLab une fois payé. Les données de production restent dans votre compte cloud : le développement se fait sur des données de test ou anonymisées, et les données de vos clients ne sont copiées sur la machine de personne. Les secrets vont dans votre gestionnaire de secrets, jamais dans le dépôt ni dans une conversation. Le NDA est signé avant le premier appel et couvre toute personne que j’associe à un projet plus large ; à la livraison, tous nos accès sont retirés et toute copie est supprimée.",
    rateIntro: 'Tarifs de départ :',
    rateOutro: 'Après un appel de 30 minutes, vous recevez un devis forfaitaire pour votre périmètre, jamais une facture horaire.',
    outcomes: {
      'yelo-sale': 'Les propriétaires de flottes vendent leurs véhicules aux enchères en direct, plus en circuit fermé',
      'qoralia': 'Les villes voient quels projets climatiques sont faisables et quelles subventions conviennent',
      'khebraos': 'Un formateur lance sa propre académie en arabe, avec des brouillons de cours rédigés par l’IA',
      'phonic-maps': 'Les avis et réponses de tous les établissements au même endroit',
      'recovery-advisers': 'Les clients suivent leur dossier en direct dans leur propre portail',
    },
    hi: 'Bonjour, je suis Ahmed. Vous travaillez directement avec moi, du premier appel au lancement.',
    heroSub: "Je conçois, construis et livre votre produit de bout en bout : web, mobile et IA, au forfait ou en régie mensuelle. Ma spécialité : les systèmes temps réel et multi-tenant, avec plus de six ans en production dans le Golfe, aux États-Unis et au Royaume-Uni.",
    proof: "Recommandé par des clients et des responsables chez Recovery Advisers, Yelo Sale, Phonic Maps, Compass Med et Ibdaa Course. Lire leurs avis ↓",
    caseCta: 'Besoin de quelque chose de similaire ?',
    caseService: {"build":"Vous prévoyez quelque chose de similaire ? Commencez par un développement au forfait","review":"Vous faites déjà tourner un système de ce type ? Commencez par une revue de code et d’architecture","monthly":"Un produit en ligne qui demande un renfort senior régulier ? Découvrir l’ingénierie au mois"},
    headings: {
      "Chaque système, livré et lié.": "Des produits en ligne que j’ai construits.",
      "Quatre étapes, puis on livre.": "Comment se déroule un projet.",
      "Trois façons de me mettre au travail.": "Trois façons de travailler ensemble.",
      "Ce que mes collègues ont vraiment dit.": "Ce que disent clients et collègues.",
      "Livrez le système dont vous avez vraiment besoin.": "Parlez-moi de ce que vous construisez.",
      "Des forfaits clairs, adaptés à vous.": "Des prix clairs, dès le départ.",
      "Les questions que tout le monde pose.": "Questions fréquentes.",
      "Six domaines que je maîtrise couramment.": "Ce que je construis.",
      "Domaines pour lesquels j'ai livré de vrais systèmes.": "Secteurs dans lesquels j’ai travaillé.",
      "Logos of teams & products I've shipped.": "Équipes et produits pour lesquels j’ai livré.",
      "Le stack, sans les mots à la mode.": "Ma stack technique.",
      "Ce que vous obtenez d'habitude vs. ce que j'apporte.": "Pourquoi les clients travaillent directement avec moi.",
      "Retrouvez-moi là où vous travaillez.": "Où me trouver.",
      'Concepts, démos et travaux récents.': 'Projets clients plus courts.',
      'Livré pour des équipes dans 17+ pays.': 'Clients et produits dans 17+ pays.',
    },
    text: [
      ["Every mark is a real product I built or contributed to — from Gulf SaaS platforms to a fleet of US & UK pharmacy brands. Hover to pause; click any logo to open its live site.", "Chaque nom est un vrai produit que j’ai construit ou auquel j’ai contribué, des plateformes SaaS du Golfe aux marques de pharmacies aux États-Unis et au Royaume-Uni. Chaque lien ouvre le site en ligne."],
      ['EAU, Arabie saoudite, États-Unis et Égypte.', 'EAU, Arabie saoudite, États-Unis, Royaume-Uni, Espagne et Égypte.'],
      ['Concepts de design, démos client et réalisations plus courtes — tous en ligne sur mon propre domaine, pour que vous cliquiez plutôt que de me croire sur parole. Chacun est étiqueté pour ce qu’il est vraiment.', 'Réalisations et démos client, en ligne sur mon propre domaine pour que vous cliquiez dessus. Chacune est étiquetée pour ce qu’elle est.'],
      ['Concepts & réalisations', 'Projets clients'],
      ['Apps Client · Employé · Manager — App Store et Play bientôt disponibles', 'Apps Client · Employé · Manager pour iOS et Android'],
      ["Recommandations de personnes qui m'ont encadré directement, vérifiées sur LinkedIn.", 'Des clients et des personnes qui m’ont encadré, avec leurs propres mots. La recommandation vérifiée sur LinkedIn est signalée.'],
      ["Revues d'architecture, conception système, audits de schéma et de code. L'appel de 30 minutes qui vous épargne une réécriture de six mois.", "Une revue écrite de votre architecture, de votre schéma et de votre code en cinq jours ouvrés, avant une décision difficile à défaire."],
      ["Code source, projets épinglés et notebooks ML.", "Mon code public. Le travail client reste privé."],
      ["ElastiCache, PayFort.", "ElastiCache."],
      ["Le portfolio complet — d'abord les SaaS phares, puis le reste. Chaque entrée renvoie directement au produit en ligne, à la fiche du store ou au panneau admin, extrait de mon profil GitHub.", "D’abord les SaaS phares, puis le reste. Chaque entrée renvoie au produit en ligne, à sa fiche sur les stores ou à son panneau d’administration."],
      ["Mon processus n'a rien de secret — il est juste discipliné. Même forme que la mission dure six semaines ou six mois.", "Rien de secret : les mêmes quatre étapes, que le travail dure six semaines ou six mois."],
      ["Vous préférez du sur-mesure ou du plus long terme ? Voici comment nous pouvons collaborer — chaque mission commence par un appel de 30 minutes.", "Du sur-mesure ou du plus long terme ? Voici comment nous pouvons collaborer. Chaque mission commence par un appel de 30 minutes."],
      ["Chaque projet est chiffré après un appel de 30 minutes — sans surprises, sans dérive horaire.", "Chaque projet est chiffré après un appel de 30 minutes : un build au prix fixe, une régie au forfait mensuel."],
      ["L'étendue d'un ingénieur senior, réduite à ce que je livre réellement — pas à ce qui figure sur le CV. La plupart des projets en couvrent deux ou trois à la fois.", "Ce que je construis le plus souvent. La plupart des projets en combinent deux ou trois."],
      ["Si la vôtre n'y est pas, posez-la directement — en bas de la page.", "Si la vôtre n’y est pas, posez-la-moi directement en bas de la page."],
      ["Ce que j'utilise vraiment, et pourquoi. Pas de framework du mois — juste les outils ennuyeux qui survivent au contact de la production.", "Ce que j’utilise, et pourquoi. Surtout des outils éprouvés qui tiennent en production."],
      ["Cinq principes que j'applique à chaque projet. Ce ne sont pas des lois — ce sont des a priori que je suis prêt à briser sur preuves.", "Cinq principes que j’applique à chaque projet, et que j’abandonne quand les faits disent le contraire."],
      ["Pas une liste pour se vanter — un cahier des charges. Si l'un de ces points manque sur votre projet actuel, c'est là que j'interviens.", "Ce à quoi vous pouvez vous attendre en travaillant avec moi."],
      ["Architecture, backend, web, mobile et infra — un seul ingénieur qui tient toute la corde.", "Architecture, backend, web, mobile et infra, avec un ingénieur senior responsable de l’ensemble."],
      ["Backend, web, mobile, infra — tenus ensemble par une seule personne.", "Backend, web, mobile et infra, avec une seule personne responsable de l’ensemble."],
      ["Deux appels, un document partagé et une définition claire du « terminé » avant de coder.", "L’appel de cadrage de 30 minutes, puis un périmètre écrit et un prix ferme sous 2 jours ouvrés, et une définition claire du « terminé » avant de coder."],
      ["Vous voyez un vrai logiciel en deux semaines, pas un diagramme de Gantt.", "Vous voyez un vrai logiciel en deux semaines, puis une démo chaque semaine sur une URL de préproduction que vous pouvez ouvrir."],
      ["Docs, runbooks et un README propre. Que votre équipe reprenne à la v2 ou que je reste en régie — la passation fait partie du travail.", "Docs, runbook et accès au déploiement, avec le code dans votre dépôt dès le premier jour et à vous une fois payé. Puis 30 jours de corrections, que votre équipe reprenne ou que je reste en régie."],
      ["Plateforme B2B2C d'enchères et de vente de véhicules — enchères en direct en temps réel sur web et mobile.", "Plateforme B2B2C d’enchères et de vente de véhicules, avec enchères en temps réel sur web, iOS et Android."],
      ["Plateforme de planification de décarbonation pour les municipalités — intervention climatique et financement assistés par IA.", "Plateforme de planification de décarbonation pour les municipalités, avec recherche de subventions et d’actions assistée par IA."],
      ["Plateforme d'académie tout-en-un arabe d'abord — lancez une école de marque sur utilisateur.khebraos.com.", "Plateforme d’académies arabe d’abord, où chaque école a son propre sous-domaine à sa marque."],
      ["Recouvrement de créances et gestion de dossiers — app interne + portail client multi-tenant, synchronisé par webhooks.", "Gestion de dossiers de recouvrement : une app interne, une app mobile pour l’équipe sur iOS et Android, et un portail client multi-tenant synchronisé par webhooks."],
    ],
    position: "Je traite un produit comme un seul système, pas comme un empilement de fonctionnalités. Je conçois la façon dont les pièces s’assemblent, je construis chaque couche et je reste responsable quand il faut passer à l’échelle.",
    contactTitle: 'Parlons-en.',
    projectForm: {"title": "Ou parlez-moi du projet ici", "sub": "Se remplit en deux minutes. Je réponds personnellement, généralement sous un jour.", "need": "Quel service correspond le mieux à votre besoin ?", "choose": "Choisissez…", "notSure": "Je ne sais pas encore", "name": "Votre nom", "email": "E-mail", "company": "Entreprise ou URL du produit", "optional": "facultatif", "brief": "Que construisez-vous, et qu’attendez-vous de moi ?", "briefPh": "Le produit, pour qui il est, où il en est aujourd’hui et le calendrier que vous visez.", "submit": "Envoyer les détails du projet", "note": "Pas de newsletter, pas de séquence. Vos informations n’arrivent que dans ma boîte mail.", "sentTitle": "Bien reçu, merci.", "sentBody": "Votre message est dans ma boîte mail. Je réponds personnellement, généralement sous un jour."},
    brandsSub: 'D’autres produits et équipes pour qui j’ai construit, au-delà des études de cas ci-dessus : d’une banque et d’une plateforme d’e-learning à des marques de pharmacies aux États-Unis et au Royaume-Uni. Chaque nom ouvre le site en ligne.',
    addonsTitle: 'Projets ciblés',
    toolbeltMore: ['Voir les 60+ outils', 'Voir moins'],
  },
};
// Case screenshots that replace the export's own (case name → root file,
// deployed by copyStaticAssets). Recovery Advisers: the export showed an empty
// dashboard; this is a live one with every figure and every client detail in
// the cases table (IDs, names, amounts, dates) blurred (client data stays
// private). Qoralia: the export showed the Spanish interface in every
// locale; this is the English one.
const CASE_SHOTS = { 'Recovery Advisers': '/recovery-advisers.jpg', 'Qoralia': '/qoralia.jpg' };
// The three highlight boxes on each project page, in plain words (slug →
// [value, label] × 3, per locale). The export's said "Webhook push", "HR
// layer", "GMB OAuth": true, but meaningless to the person paying. Facts
// only, from the case studies; no invented numbers.
const IMPACT_PLAIN = {
  en: {
    'yelo-sale': [['Live auctions', 'Bid from web or phone, in real time'], ['<200ms', 'From a bid to every screen'], ['ERP-synced', 'Invoices flow to Microsoft Dynamics']],
    'qoralia': [['Feasibility', 'Which climate projects can work'], ['AI answers', 'Grounded in climate research'], ['A space per city', 'Each team sees only its own']],
    'khebraos': [['Script to video', 'AI drafts the whole course'], ['6 steps', 'From idea to published course'], ['Arabic-first', 'Right-to-left, English too']],
    'phonic-maps': [['Google reviews', 'Every location synced automatically'], ['Bulk replies', 'One rule answers many locations'], ['Agency-ready', 'Resellers manage their own clients']],
    'recovery-advisers': [['Live portal', 'Clients see case updates as they happen'], ['6 stages', 'From first lead to final invoice'], ['HR built in', 'Contracts and goals in one place']],
  },
  ar: {
    'yelo-sale': [['مزادات حيّة', 'زايِد من الويب أو الجوال فورًا'], ['<٢٠٠ms', 'من المزايدة إلى كل شاشة'], ['مرتبط بـ ERP', 'الفواتير تصل إلى Microsoft Dynamics']],
    'qoralia': [['الجدوى', 'أي مشاريع المناخ ممكنة'], ['إجابات ذكية', 'مبنية على أبحاث المناخ'], ['مساحة لكل مدينة', 'كل فريق يرى بياناته فقط']],
    'khebraos': [['من النص إلى الفيديو', 'الذكاء الاصطناعي يصوغ الدورة كاملة'], ['٦ خطوات', 'من الفكرة إلى دورة منشورة'], ['عربي أولًا', 'من اليمين لليسار، والإنجليزية أيضًا']],
    'phonic-maps': [['تقييمات Google', 'كل الفروع تُزامَن تلقائيًا'], ['ردود جماعية', 'قاعدة واحدة تردّ على فروع كثيرة'], ['جاهز للوكالات', 'الموزّعون يديرون عملاءهم']],
    'recovery-advisers': [['بوابة حيّة', 'العملاء يرون تحديثات قضاياهم فورًا'], ['٦ مراحل', 'من أول عميل محتمل إلى الفاتورة'], ['الموارد البشرية مدمجة', 'العقود والأهداف في مكان واحد']],
  },
  de: {
    'yelo-sale': [['Live-Auktionen', 'Bieten per Web oder Handy, in Echtzeit'], ['<200ms', 'Vom Gebot auf jeden Bildschirm'], ['ERP-verbunden', 'Rechnungen fließen nach Microsoft Dynamics']],
    'qoralia': [['Machbarkeit', 'Welche Klimaprojekte funktionieren'], ['KI-Antworten', 'Gestützt auf Klimaforschung'], ['Je Stadt ein Bereich', 'Jedes Team sieht nur seine Daten']],
    'khebraos': [['Skript bis Video', 'Die KI entwirft den ganzen Kurs'], ['6 Schritte', 'Von der Idee zum veröffentlichten Kurs'], ['Arabisch zuerst', 'Von rechts nach links, auch Englisch']],
    'phonic-maps': [['Google-Bewertungen', 'Alle Standorte automatisch synchron'], ['Sammelantworten', 'Eine Regel für viele Standorte'], ['Agenturfähig', 'Wiederverkäufer betreuen eigene Kunden']],
    'recovery-advisers': [['Live-Portal', 'Mandanten sehen Updates sofort'], ['6 Stufen', 'Vom ersten Lead bis zur Rechnung'], ['HR integriert', 'Verträge und Ziele an einem Ort']],
  },
  es: {
    'yelo-sale': [['Subastas en vivo', 'Puja desde la web o el móvil, al instante'], ['<200ms', 'De la puja a cada pantalla'], ['Conectado al ERP', 'Las facturas llegan a Microsoft Dynamics']],
    'qoralia': [['Viabilidad', 'Qué proyectos climáticos funcionan'], ['Respuestas con IA', 'Basadas en investigación climática'], ['Un espacio por ciudad', 'Cada equipo ve solo lo suyo']],
    'khebraos': [['Del guion al vídeo', 'La IA redacta el curso entero'], ['6 pasos', 'De la idea al curso publicado'], ['Árabe primero', 'De derecha a izquierda, también en inglés']],
    'phonic-maps': [['Reseñas de Google', 'Todas las sedes sincronizadas'], ['Respuestas en bloque', 'Una regla responde a muchas sedes'], ['Listo para agencias', 'Los revendedores gestionan sus clientes']],
    'recovery-advisers': [['Portal en vivo', 'Los clientes ven cada avance al momento'], ['6 etapas', 'Del primer contacto a la factura'], ['RR. HH. integrado', 'Contratos y objetivos en un solo lugar']],
  },
  fr: {
    'yelo-sale': [['Enchères en direct', 'Enchérir sur le web ou mobile, en temps réel'], ['<200ms', 'De l’enchère à chaque écran'], ['Relié à l’ERP', 'Les factures partent vers Microsoft Dynamics']],
    'qoralia': [['Faisabilité', 'Quels projets climat peuvent aboutir'], ['Réponses IA', 'Fondées sur la recherche climat'], ['Un espace par ville', 'Chaque équipe ne voit que le sien']],
    'khebraos': [['Du script à la vidéo', 'L’IA rédige tout le cours'], ['6 étapes', 'De l’idée au cours publié'], ['Arabe d’abord', 'De droite à gauche, anglais aussi']],
    'phonic-maps': [['Avis Google', 'Tous les établissements synchronisés'], ['Réponses groupées', 'Une règle pour de nombreux sites'], ['Prêt pour les agences', 'Les revendeurs gèrent leurs clients']],
    'recovery-advisers': [['Portail en direct', 'Les clients voient chaque avancée'], ['6 étapes', 'Du premier contact à la facture'], ['RH intégrées', 'Contrats et objectifs au même endroit']],
  },
};
// /services/: each starting price also in dirhams (AED is pegged at 3.6725 to
// the dollar, so this cannot drift), rounded the way a person would price it.
const AED_PER_USD = 3.6725;
const PRICE_LOCALE = { en: 'en-AE', ar: 'ar-AE-u-nu-arab', de: 'de-DE', es: 'es-ES', fr: 'fr-FR' };
// /services/ commercial terms and layout (Oct 2026 sales reviews). The plans
// first contradicted each other (Partner read as a $9k build for $3.5k a month,
// "cancel anytime" sat over "30 days' notice", a "priority" reply matched the
// default, and nothing said when anyone pays). Then, with those fixed, the page
// was still hard for a client to read: seven offers, 27 bullets in engineer
// language, plan names that don't say what you get, and nothing telling a
// visitor which plan is theirs. Prices and terms are unchanged; the layout
// leads with a plain chooser, plain plan names and four plain bullets per plan,
// with the full lists one click away.
//   clinicCredit    new line in the review's full list: it counts toward a build
//   milestone       the build's stop-after-milestone-1 line, with what is owed
//   handover        the build's handoff line, merged with its "2 weeks
//                   post-launch support" line: the delivery step everywhere
//                   else promises 30 days of fixes after handover (owner,
//                   docs/STUDIO-SPEC.md 1.2), and the card said two weeks
//   partnerNote     the monthly plan's note line: "no lock-in", not "cancel anytime"
//   partnerHead     the monthly plan's list heading, its own scope
//   partnerPriority the monthly plan's response line (3rd item)
//   guideTitle/picks  "Which one is for me?": one situation per plan, linking to it
//   plain           each plan's plain name; the export's name (Architecture
//                   Clinic, Launchpad, Partner) stays as a small label above it
//   key             four plain bullets per plan; the full list moves behind `more`
//   smallerLabel/smallerNames  the three focused builds as one line under the
//                   plans, in plain names, prices read from the export
//   steps           how a project starts, in place of the note under the plans
//   fine            currency, VAT, when each plan is paid, one build at a time
//   demoTitle       the free demo band, now below the plans: for the undecided
const PRICING_TERMS = {
  en: {
    clinicCredit: "100% credited against a build started within 30 days of the review",
    handover: "Docs, runbook and handover, then 30 days of fixes",
    milestone: "Milestone 1 is week one. If you don't like the code, we stop there and you pay for that milestone only.",
    partnerNote: "per month · 40 hrs reserved · no lock-in",
    partnerHead: "What you get:",
    partnerPriority: "Same-business-day response (GMT+4)",
    guideTitle: "Which one is for me?",
    picks: ["I have a product and want a senior second opinion", "I need something built", "I need a senior engineer every month"],
    plain: ["Code & architecture review", "Fixed-price build", "Monthly engineering"],
    key: [["I read your code, database and setup", "A written report: what's risky and what to fix first", "A 45-minute call to go through it with your team", "Fully credited if you build with me within 30 days"], ["One clear part of your product, live in about 3 weeks", "Web, backend and hosting, handled end to end", "One fixed price, paid per milestone", "Not happy after week one? Stop, and pay only for that first milestone"], ["40 hours of senior engineering every month", "New features, fixes and scaling, in your order of priority", "Same-business-day replies (GMT+4)", "No lock-in: 30 days' notice"]],
    more: "Full details",
    smallerLabel: "Smaller fixed-price builds, 1–3 weeks each:",
    capacity: `${CAPACITY.availableNow ? 'Available to start now. ' : ''}I take ${CAPACITY.projectsPerQuarter} client projects per quarter, so each one gets a senior engineer’s full attention.`,
    smallerNames: ["Mobile app (iOS + Android)", "AI feature", "Real-time features"],
    steps: ["A 30-minute call about your project", "One fixed price for your scope", "Work starts on an agreed date"],
    fine: "Prices in USD, invoiced in USD or AED, excluding VAT where it applies. The review is paid upfront, builds per milestone, the monthly plan in advance. I take on one new build at a time.",
    demoTitle: "Not sure yet? Get one screen built, free.",
  },
  ar: {
    clinicCredit: "تُخصم قيمتها بالكامل من أي بناء يبدأ خلال ٣٠ يومًا من المراجعة",
    handover: "مستندات وكتاب تشغيل وتسليم، ثم ٣٠ يومًا من الإصلاحات",
    milestone: "المرحلة الأولى في الأسبوع الأول. إن لم يعجبك الكود، نتوقّف هناك ولا تدفع إلا قيمة تلك المرحلة.",
    partnerNote: "شهريًّا · ٤٠ ساعة محجوزة · دون التزام",
    partnerHead: "ما تحصل عليه:",
    partnerPriority: "ردّ في يوم العمل نفسه (GMT+4)",
    guideTitle: "أيّها يناسبني؟",
    picks: ["لديّ منتج وأريد رأيًا ثانيًا من خبير", "أحتاج إلى بناء شيء", "أحتاج مهندسًا خبيرًا كل شهر"],
    plain: ["مراجعة الكود والمعمارية", "بناء بسعر ثابت", "دعم هندسي شهري"],
    key: [["أقرأ الكود وقاعدة البيانات والبنية التحتية", "تقرير مكتوب: ما الخطر وما الذي يُصلح أولًا", "مكالمة ٤٥ دقيقة لمراجعته مع فريقك", "تُخصم قيمتها بالكامل إذا بدأنا البناء خلال ٣٠ يومًا"], ["جزء واضح من منتجك يعمل فعليًا خلال نحو ٣ أسابيع", "الويب والخادم والاستضافة من البداية للنهاية", "سعر ثابت واحد يُدفع على مراحل", "لم يعجبك الأسبوع الأول؟ نتوقّف ولا تدفع إلا قيمة المرحلة الأولى"], ["٤٠ ساعة من العمل الهندسي الخبير كل شهر", "ميزات جديدة وإصلاحات وتوسّع، بحسب أولوياتك", "ردّ في يوم العمل نفسه (GMT+4)", "دون التزام: إشعار ٣٠ يومًا"]],
    more: "التفاصيل الكاملة",
    smallerLabel: "مشاريع أصغر بسعر ثابت، من أسبوع إلى ٣ أسابيع لكلٍّ منها:",
    capacity: `${CAPACITY.availableNow ? 'متاح للبدء الآن. ' : ''}أقبل ${CAPACITY.projectsPerQuarter.toLocaleString('ar-EG')} مشاريع لعملاء كل ربع سنة، ليحصل كلٌّ منها على اهتمام كامل من مهندس أول.`,
    smallerNames: ["تطبيق جوال (iOS وAndroid)", "ميزة ذكاء اصطناعي", "ميزات فورية"],
    steps: ["مكالمة ٣٠ دقيقة عن مشروعك", "سعر ثابت واحد لنطاق العمل", "يبدأ العمل في موعد متفق عليه"],
    fine: "الأسعار بالدولار الأمريكي، والفوترة بالدولار أو الدرهم، ولا تشمل ضريبة القيمة المضافة حيث تنطبق. المراجعة تُدفع مقدّمًا، والبناء على مراحل، والدعم الشهري مقدّمًا. أتولّى بناءً جديدًا واحدًا في كل مرة.",
    demoTitle: "لم تقرّر بعد؟ احصل على شاشة واحدة مبنية مجانًا.",
  },
  de: {
    clinicCredit: "Voll angerechnet auf einen Build, der innerhalb von 30 Tagen nach dem Review startet",
    handover: "Docs, Runbook und Übergabe, danach 30 Tage Fehlerbehebung",
    milestone: "Meilenstein 1 fällt in Woche eins. Wenn der Code nicht gefällt, hören wir dort auf, und Sie zahlen nur diesen Meilenstein.",
    partnerNote: "pro Monat · 40 Std. reserviert · keine Bindung",
    partnerHead: "Das bekommen Sie:",
    partnerPriority: "Antwort am selben Werktag (GMT+4)",
    guideTitle: "Was passt zu mir?",
    picks: ["Ich habe ein Produkt und will eine zweite Meinung von einem Senior", "Ich will etwas bauen lassen", "Ich brauche jeden Monat einen Senior-Entwickler"],
    plain: ["Code- & Architektur-Review", "Entwicklung zum Festpreis", "Monatliche Entwicklung"],
    key: [["Ich lese Ihren Code, Ihre Datenbank und Ihr Setup", "Ein schriftlicher Bericht: was riskant ist und was zuerst zu beheben ist", "Ein 45-minütiger Call, um ihn mit Ihrem Team durchzugehen", "Voll angerechnet, wenn wir innerhalb von 30 Tagen bauen"], ["Ein klar definierter Teil Ihres Produkts, live in etwa 3 Wochen", "Web, Backend und Hosting aus einer Hand", "Ein Festpreis, bezahlt pro Meilenstein", "Nach Woche eins nicht überzeugt? Wir hören auf, Sie zahlen nur den ersten Meilenstein"], ["40 Stunden Senior-Entwicklung pro Monat", "Neue Features, Fixes und Skalierung nach Ihrer Priorität", "Antwort am selben Werktag (GMT+4)", "Keine Bindung: 30 Tage Kündigungsfrist"]],
    more: "Alle Details",
    smallerLabel: "Kleinere Festpreis-Projekte, je 1–3 Wochen:",
    capacity: `${CAPACITY.availableNow ? 'Ab sofort verfügbar. ' : ''}Ich übernehme ${CAPACITY.projectsPerQuarter} Kundenprojekte pro Quartal, damit jedes die volle Aufmerksamkeit eines Senior Engineers bekommt.`,
    smallerNames: ["Mobile App (iOS + Android)", "KI-Funktion", "Echtzeit-Funktionen"],
    steps: ["Ein 30-minütiger Call zu Ihrem Projekt", "Ein Festpreis für Ihren Umfang", "Start zum vereinbarten Termin"],
    fine: "Preise in USD, Rechnung in USD oder AED, zzgl. MwSt., sofern anwendbar. Das Review wird vorab bezahlt, Builds pro Meilenstein, der Monatsplan im Voraus. Ich nehme jeweils nur einen neuen Build an.",
    demoTitle: "Noch unsicher? Ein Screen, kostenlos gebaut.",
  },
  es: {
    clinicCredit: "Se descuenta al 100 % de un build que empiece dentro de los 30 días siguientes a la revisión",
    handover: "Documentación, runbook y entrega, y después 30 días de correcciones",
    milestone: "El hito 1 es la primera semana. Si no te convence el código, paramos ahí y solo pagas ese hito.",
    partnerNote: "por mes · 40 h reservadas · sin permanencia",
    partnerHead: "Qué incluye:",
    partnerPriority: "Respuesta el mismo día hábil (GMT+4)",
    guideTitle: "¿Cuál es para mí?",
    picks: ["Tengo un producto y quiero una segunda opinión senior", "Necesito construir algo", "Necesito un ingeniero senior cada mes"],
    plain: ["Revisión de código y arquitectura", "Desarrollo a precio cerrado", "Ingeniería mensual"],
    key: [["Leo tu código, tu base de datos y tu infraestructura", "Un informe por escrito: qué es arriesgado y qué arreglar primero", "Una llamada de 45 minutos para revisarlo con tu equipo", "Se descuenta entero si construimos juntos en 30 días"], ["Una parte clara de tu producto, en producción en unas 3 semanas", "Web, backend y hosting, de principio a fin", "Un precio cerrado, pagado por hitos", "¿No te convence la primera semana? Paramos y solo pagas ese primer hito"], ["40 horas de ingeniería senior cada mes", "Nuevas funciones, correcciones y escalado, según tus prioridades", "Respuesta el mismo día hábil (GMT+4)", "Sin permanencia: 30 días de aviso"]],
    more: "Todos los detalles",
    smallerLabel: "Proyectos más pequeños a precio cerrado, de 1 a 3 semanas cada uno:",
    capacity: `${CAPACITY.availableNow ? 'Disponible para empezar ya. ' : ''}Acepto ${CAPACITY.projectsPerQuarter} proyectos de clientes por trimestre, para que cada uno tenga toda la atención de un ingeniero senior.`,
    smallerNames: ["App móvil (iOS + Android)", "Función de IA", "Funciones en tiempo real"],
    steps: ["Una llamada de 30 minutos sobre tu proyecto", "Un precio cerrado para tu alcance", "El trabajo empieza en una fecha acordada"],
    fine: "Precios en USD, facturados en USD o AED, sin IVA cuando aplique. La revisión se paga por adelantado, los builds por hitos y el plan mensual por adelantado. Acepto un solo build nuevo a la vez.",
    demoTitle: "¿Aún no lo tienes claro? Te construyo una pantalla gratis.",
  },
  fr: {
    clinicCredit: "Déduite à 100 % d’un build démarré dans les 30 jours suivant la revue",
    handover: "Docs, runbook et passation, puis 30 jours de corrections",
    milestone: "Le jalon 1 tombe la première semaine. Si le code ne convient pas, on s’arrête là et vous ne payez que ce jalon.",
    partnerNote: "par mois · 40 h réservées · sans engagement",
    partnerHead: "Ce que vous obtenez :",
    partnerPriority: "Réponse dans la journée ouvrée (GMT+4)",
    guideTitle: "Laquelle est pour moi ?",
    picks: ["J’ai un produit et je veux un deuxième avis senior", "J’ai besoin de faire construire quelque chose", "J’ai besoin d’un ingénieur senior chaque mois"],
    plain: ["Revue de code et d’architecture", "Développement au forfait", "Ingénierie au mois"],
    key: [["Je lis votre code, votre base de données et votre infrastructure", "Un rapport écrit : ce qui est risqué et ce qu’il faut corriger en premier", "Un appel de 45 minutes pour le parcourir avec votre équipe", "Entièrement déduite si l’on construit ensemble sous 30 jours"], ["Une partie claire de votre produit, en ligne en 3 semaines environ", "Web, backend et hébergement, de bout en bout", "Un prix fixe, réglé par jalon", "Pas convaincu après la première semaine ? On s’arrête et vous ne payez que ce premier jalon"], ["40 heures d’ingénierie senior chaque mois", "Nouvelles fonctions, corrections et montée en charge, selon vos priorités", "Réponse dans la journée ouvrée (GMT+4)", "Sans engagement : préavis de 30 jours"]],
    more: "Tous les détails",
    smallerLabel: "Projets plus courts au forfait, 1 à 3 semaines chacun :",
    capacity: `${CAPACITY.availableNow ? 'Disponible dès maintenant. ' : ''}J’accepte ${CAPACITY.projectsPerQuarter} projets clients par trimestre, pour que chacun bénéficie de toute l’attention d’un ingénieur senior.`,
    smallerNames: ["Application mobile (iOS + Android)", "Fonction IA", "Fonctions temps réel"],
    steps: ["Un appel de 30 minutes sur votre projet", "Un prix fixe pour votre périmètre", "Le travail démarre à une date convenue"],
    fine: "Prix en USD, facturés en USD ou en AED, hors TVA le cas échéant. La revue se règle à l’avance, les builds par jalon, l’offre mensuelle à l’avance. Je prends un seul nouveau build à la fois.",
    demoTitle: "Pas encore sûr ? Un écran construit gratuitement.",
  },
};
// Home on a phone: three recommendations, the rest behind this button.
const MORE_RECS = {
  en: ['More recommendations', 'Show fewer'], ar: ['توصيات أخرى', 'عرض أقل'], de: ['Weitere Empfehlungen', 'Weniger anzeigen'],
  es: ['Más recomendaciones', 'Mostrar menos'], fr: ['Autres recommandations', 'Afficher moins'],
};
// Unrequested concept sites (dental clinics no one commissioned). They stay
// live and linked from /demo.html as samples of the free demo; /work/ shows
// client work only, so they leave its "smaller builds" list.
const CONCEPT_HOSTS = ['reform.iamahmedfarid.com', 'digitdental.iamahmedfarid.com', 'itqan.iamahmedfarid.com'];
// Which HUMAN_COPY headings/text a locale's pages actually used; reported after
// the render so a re-export that rewords one shows up as a warning.
const HUMAN_HITS = new Map();

// "Ways to work together" opens with a sentence about the price list above it
// ("Those are the packaged offers above."). A page without that list drops
// exactly this sentence, as the export words it in each locale.
const PACKAGED_ABOVE = {
  en: 'Those are the packaged offers above.',
  ar: 'تلك هي الباقات في الأعلى.',
  de: 'Das sind die Pakete oben.',
  es: 'Esos son los paquetes de arriba.',
  fr: 'Ce sont les forfaits ci-dessus.',
};

// Every page but home is cut from the home render and has no hero. The
// export's enhancement layer waits for `.hero-stats` before it starts, so on
// those pages it never started: no language menu, no Arabic numerals, a dead
// Personalize button. There it waits for the nav alone. Every other feature
// in the layer is null-safe when the hero is missing. A re-export that changes these strings
// leaves the page as before, and assertLocaleRouting then fails the build
// because the language menu is missing.
// The first-visit splash (the name on a black screen for 1.5s) is off on home
// too since the Oct 2026 review: it held back the first screen for exactly
// the visitor who has never seen the site.
// Matched on the extracted layer as the export ships it (already minified),
// tolerant of whitespace and quote style.
const ENHANCE_READY = /document\.querySelector\((['"])\.hero-stats\1\)\s*&&\s*(document\.querySelector\((['"])\.nav-links a\3\))/;
const ENHANCE_INTRO_SEEN = /if\s*\(\s*sessionStorage\.getItem\((['"])af_intro_done\1\)\s*\)\s*return/;
function enhanceForVariant(js, spec, lang) {
  if (!js) return js;
  // The intro splash never runs (below), but its markup ships in the script:
  // it names the studio, not a job title (company-only decision; a
  // DRIFT_GUARDS row refuses the old line).
  js = js.replace(/(class="intro-role">)[^<]*(<)/g, (m, a, b) => `${a}${(COMPANY[lang] || COMPANY.en).introRole}${b}`);
  const count = (rx) => (js.match(new RegExp(rx.source, 'g')) || []).length;
  if (spec.key === 'home') {
    if (count(ENHANCE_INTRO_SEEN) === 1) return js.replace(ENHANCE_INTRO_SEEN, 'return');
    console.warn('  ⚠ enhancement layer changed shape; the intro splash may still run on home');
    return js;
  }
  if (count(ENHANCE_READY) !== 1 || count(ENHANCE_INTRO_SEEN) !== 1) {
    console.warn(`  ⚠ enhancement layer changed shape; /${spec.suffix} runs without it (routing gate will flag the menu)`);
    return js;
  }
  return js.replace(ENHANCE_READY, '$2').replace(ENHANCE_INTRO_SEEN, 'return');
}

// Page-layout data for the in-page pass. Brand names are not translated, and
// the writing categories render in English on every locale.
const PAGE_LAYOUT = {
  flagship: FLAGSHIP.map((f) => f.name),
  flagships: FLAGSHIP,
  expectedCollapsed: 7,
  writingRank: ['Debugging', 'Testing', 'Fundamentals', 'Hiring', 'Career'],
};

// ── Page map ────────────────────────────────────────────────────────────────
// One table drives every page this build writes. Each locale is rendered ONCE
// (renderLocale) and every row below is a slice of that render (snapshotVariant)
// written to <locale>/<suffix>index.html (writeVariantPage). The shell, nav,
// fonts, reveals, texture and footer are identical by construction rather than
// by reimplementation, and adding a page is adding a row, not another render
// (a render is ~20s; a timeout in one refuses the whole build).
//
//   key          SEO[key] row, log label, and the page-type name
//   suffix       URL path under the locale ('' = the locale root)
//   sections     section keys kept (slicing only removes, so DOM order is the
//                export's own); see SECTION_KEYS / sectionKeyOf
//   keepUnknown  keep a section whose key is not in SECTION_KEYS (a re-export
//                added one) rather than dropping content silently
//   faq          'buyer' | 'other' | null — which FAQ items survive
//   anchors      'resolve': a #hash link whose id is not on this page points at
//                the page that owns it (LINK_OWNER); #top goes to the locale home
//   renumber     renumber the "· 01" eyebrows after the cut
//   work         how the case studies appear: 'teaser' puts a card per flagship
//                (linking to its own page) where the long write-ups were;
//                'single' makes the page ONE flagship's case study (the row's
//                `flagship`), with its own title and description cut from the
//                case itself, so no SEO[key] row exists for it
//   sortWriting  engineering topics before career notes in #writing
//   foldCases    fold Problem + Approach of the non-flagship cases
//   contactFirst 'project' puts the project path before the hiring path
//   promoteH1    promote the first section title to <h1> (no hero on the page)
//   hiring       keep the hiring path (CV) second in the contact block on a
//                page that leads with the project path (/contact/ only)
//   ld           extra JSON-LD for the page: 'service' (ProfessionalService),
//                'project' (CreativeWork), 'profile' (ProfilePage),
//                'contactpage' (ContactPage),
//                'collection' (CollectionPage), 'breadcrumb' (BreadcrumbList —
//                needs a NAV label), 'faq' (FAQPage from the FAQ items kept;
//                home shows the buyer questions without it, so the same
//                questions are not marked up twice on the site)
//   priority     sitemap priority (primaryPriority: the default locale's)
//   verify       floor for the built-output check: innerText length and
//                section[id] count, each floor(0.7 × the first green English
//                measurement). Deliberately resizing a page means re-measuring.
// Sections the export ships that no page publishes, on purpose. Removed from
// the render before the page inventory, so the inventory gate still proves
// everything else is published. "writing": six one-line teasers that all
// linked to the same LinkedIn feed, not to any post (Oct 2026 review).
// "bynumbers": a second row of four numbers right under the profile's own row
// of four (Oct 2026 UI review); the profile row stays. "experience" (the
// founder's employment timeline) and "github" (his personal repos): career
// content, off the site since the company-only decision (Nov 2026,
// docs/STUDIO-SPEC.md); the CV PDF still holds the timeline.
const RETIRED_SECTIONS = ['writing', 'bynumbers', 'experience', 'github'];
const SECTION_KEYS = [
  'top', 'trust', 'position', 'about', 'bynumbers', 'work', 'products', 'builds', 'build',
  'domains', 'brands', 'regions', 'depth', 'arch', 'github', 'experience', 'process', 'why',
  'testimonials', 'writing', 'pricing', 'services', 'faq', 'connect', 'contact',
];
// Built-output floors for the project pages, floor(0.7 × the first green
// English measurement) per page. Deliberately resizing a case study means
// re-measuring.
const PROJECT_VERIFY = {
  'yelo-sale': { minText: 3731, minSections: 1 },          // measured 5331 chars, 2 sections
  'qoralia': { minText: 2058, minSections: 1 },            // 2940
  'khebraos': { minText: 2058, minSections: 1 },           // 2941
  'phonic-maps': { minText: 2044, minSections: 1 },        // 2920
  'recovery-advisers': { minText: 2117, minSections: 1 },  // 3025
};
const PAGE_SPECS = [
  {
    // The client-facing front door: what I do, proof in numbers, the flagship
    // work, how I work, the ways to hire me, testimonials, contact. Everything
    // longer lives on its own page. The FAQ is the one section left off to hold
    // the page-height budget (desktop 9,000px, mobile 15,192px): its buyer
    // questions stay on /services/, which owns them (and old #faq links are
    // forwarded there).
    key: 'home', suffix: '',
    sections: ['top', 'trust', 'position', 'work', 'process', 'services', 'testimonials', 'contact'],
    keepUnknown: false, faq: null, anchors: 'resolve', renumber: true, work: 'teaser',
    sortWriting: false, foldCases: false, contactFirst: 'project', promoteH1: false,
    ld: ['service'], priority: '0.9', primaryPriority: '1.0',
    verify: { minText: 4809, minSections: 5 },   // measured 6871 chars, 8 sections (FAQ moved to /services/)
  },
  {
    key: 'services', suffix: 'services/',
    // No "ways to work together": it named the three price cards above it a
    // second time, differently. It stays on home, which has no price list.
    sections: ['pricing', 'build', 'domains', 'faq', 'contact'],
    keepUnknown: false, faq: 'buyer', anchors: 'resolve', renumber: true,
    sortWriting: false, foldCases: false, contactFirst: 'project', promoteH1: true,
    ld: ['service', 'faq', 'breadcrumb'], priority: '0.8',
    verify: { minText: 3865, minSections: 2 },     // measured 5522 chars, 4 sections
  },
  {
    key: 'work', suffix: 'work/',
    sections: ['work', 'products', 'builds', 'brands', 'regions', 'contact'],
    keepUnknown: false, faq: null, anchors: 'resolve', renumber: true, work: 'teaser',
    sortWriting: false, foldCases: true, contactFirst: 'project', promoteH1: true,
    ld: ['service', 'collection', 'breadcrumb'], priority: '0.8',
    verify: { minText: 5642, minSections: 4 },      // measured 8060 chars, 6 sections (Oct 2026: "What I build" and Industries moved to /services/, the further case studies became compact cards)
  },
  {
    // The company page (company-only decision, Nov 2026): the studio and its
    // founder, how a project runs, capabilities, principles, why clients pick
    // it, the general FAQ. A client page like the others: project path only.
    // The channel list (#connect) moved to /contact/, which the nav links to.
    key: 'about', suffix: 'about/',
    sections: ['about', 'process', 'depth', 'arch', 'why', 'faq', 'contact'],
    keepUnknown: true, faq: 'other', anchors: 'resolve', renumber: true,
    sortWriting: false, foldCases: false, contactFirst: 'project', promoteH1: true,
    ld: ['aboutpage', 'service', 'faq', 'breadcrumb'], priority: '0.6',
    verify: { minText: 5664, minSections: 4 },       // measured 8092 chars, 7 sections (Nov 2026: company page; Experience and GitHub retired, process added)
  },
  {
    // Every way to reach me, at an address the nav, an email signature or a
    // proposal can carry: the channels first, then the booking block with both
    // paths (a project first, then hiring).
    key: 'contact', suffix: 'contact/',
    sections: ['connect', 'contact'],
    keepUnknown: false, faq: null, anchors: 'resolve', renumber: true,
    sortWriting: false, foldCases: false, contactFirst: 'project', promoteH1: true,
    ld: ['service', 'contactpage', 'breadcrumb'], priority: '0.6',
    verify: { minText: 1318, minSections: 1 },        // measured 1883 chars, 2 sections
  },
  // One page per flagship case study, cut from the same #work section.
  ...FLAGSHIP.map((f) => ({
    key: `work-${f.slug}`, suffix: `work/${f.slug}/`, work: 'single', flagship: f,
    sections: ['work', 'contact'],
    keepUnknown: false, faq: null, anchors: 'resolve', renumber: true,
    sortWriting: false, foldCases: false, contactFirst: 'project', promoteH1: false,
    ld: ['service', 'project', 'breadcrumb'], priority: '0.7',
    verify: PROJECT_VERIFY[f.slug],
  })),
];

// Which page a section lives on, for links to it from a page that does not
// carry it. `contact` is on every page and `position` has no id, so neither
// is listed. Each value is a PAGE_SPECS key.
const LINK_OWNER = {
  top: 'home', 'what-i-do': 'home', trust: 'home', process: 'home', testimonials: 'home',
  about: 'about', depth: 'about', arch: 'about',
  why: 'about', connect: 'contact',   // no writing, bynumbers, experience or github: retired (RETIRED_SECTIONS)
  work: 'work', products: 'work', builds: 'work', build: 'services', domains: 'services',
  brands: 'work', regions: 'work',
  pricing: 'services', services: 'home', faq: 'services',
};

// The single-page site's deep links (/#brands, /#experience …) are still out
// there: LinkedIn posts, résumés, bookmarks. Home no longer carries those
// sections, so it forwards each such hash to the page that owns the section.
// Derived, not typed: an id is forwarded exactly when some other page owns it
// and home does not carry it, so moving a section needs no second edit here.
// Sections the export ships without an id (see sectionKeyOf): nothing can link
// to them, so there is nothing to forward.
const UNNAMED_SECTIONS = ['trust', 'position', 'domains'];
const NAV_LABELS = ['work', 'services', 'about', 'contact', 'caseStudy', 'allWork', 'moreWork', 'pricing'];
// The same holds on every other page: /about/#connect, bookmarked before the
// channel list moved to /contact/, forwards there. redirectsFor(page) is that
// page's map.
function redirectsFor(page) {
  const out = {};
  for (const [id, owner] of Object.entries(LINK_OWNER)) {
    if (owner === page.key || page.sections.includes(id) || UNNAMED_SECTIONS.includes(id)) continue;
    out[id] = PAGE_SPECS.find((spec) => spec.key === owner).suffix;
  }
  return out;
}

// Checked before anything renders: a table that drives every page would
// otherwise turn a typo (a section key, a missing SEO row for one locale) into a
// quietly thin page or a silently borrowed English title.
function assertPageSpecs(locales) {
  const bad = [];
  const keys = new Set();
  const suffixes = new Set();
  for (const spec of PAGE_SPECS) {
    if (keys.has(spec.key)) bad.push(`duplicate page key "${spec.key}"`);
    if (suffixes.has(spec.suffix)) bad.push(`${spec.key}: duplicate suffix "${spec.suffix}"`);
    keys.add(spec.key);
    suffixes.add(spec.suffix);
    if (!/^([a-z0-9]+(-[a-z0-9]+)*\/)*$/.test(spec.suffix))
      bad.push(`${spec.key}: suffix "${spec.suffix}" must be empty or lowercase path segments each ending in "/"`);
    for (const k of spec.sections) if (!SECTION_KEYS.includes(k)) bad.push(`${spec.key}: unknown section key "${k}"`);
    if (spec.ld.includes('faq') && !spec.faq) bad.push(`${spec.key}: ld "faq" but the page keeps no FAQ items`);
    if (!spec.verify || !(spec.verify.minText > 0) || !(spec.verify.minSections > 0)) bad.push(`${spec.key}: no verify floor`);
    for (const l of locales) {
      // A project page's title and description are cut from its case study.
      if (spec.work !== 'single') {
        const seo = (SEO[spec.key] || {})[l.lang];
        if (!seo || !seo.title || !seo.description) bad.push(`SEO.${spec.key}.${l.lang} is missing`);
        if (spec.ld.includes('breadcrumb') && !(NAV[l.lang] || {})[spec.key]) bad.push(`NAV.${l.lang}.${spec.key} is missing (breadcrumb name)`);
      }
    }
  }
  // Every page's navigation, breadcrumbs and cards read these labels.
  for (const l of locales) {
    for (const k of NAV_LABELS) if (!(NAV[l.lang] || {})[k]) bad.push(`NAV.${l.lang}.${k} is missing`);
  }
  // The flagships: a slug becomes a URL segment, so it is validated here, once,
  // before anything is written; every flagship has exactly one project page.
  const slugs = new Set();
  const names = new Set();
  for (const f of FLAGSHIP) {
    if (!f.name || typeof f.name !== 'string') bad.push(`FLAGSHIP entry without a name (${JSON.stringify(f)})`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug || '')) bad.push(`FLAGSHIP slug "${f.slug}" must be lowercase words joined by single hyphens`);
    if (slugs.has(f.slug)) bad.push(`FLAGSHIP slug "${f.slug}" is used twice`);
    if (names.has(f.name)) bad.push(`FLAGSHIP name "${f.name}" is used twice`);
    slugs.add(f.slug);
    names.add(f.name);
    if (PAGE_SPECS.filter((spec) => spec.work === 'single' && spec.flagship.slug === f.slug).length !== 1)
      bad.push(`FLAGSHIP "${f.slug}" has no (or more than one) project page in PAGE_SPECS`);
  }
  for (const spec of PAGE_SPECS)
    if (spec.work === 'single' && !FLAGSHIP.some((f) => f.slug === spec.flagship.slug)) bad.push(`${spec.key}: flagship "${spec.flagship.slug}" is not in FLAGSHIP`);
  for (const [id, owner] of Object.entries(LINK_OWNER)) if (!keys.has(owner)) bad.push(`LINK_OWNER ${id} → unknown page "${owner}"`);
  if (!PAGE_SPECS.some((spec) => spec.key === 'home' && spec.suffix === '')) bad.push('no home page at the locale root');
  if (bad.length) {
    const err = new Error('[build] page map invalid:\n' + bad.map((x) => `   ${x}`).join('\n'));
    err.fatal = true;
    throw err;
  }
}

// A section's key: its id, or — for the three the export ships without one —
// the thing that identifies it: the trust marquee (`section.trust`), "What I do"
// (the one holding `.position-grid`) and "Industries" (the one holding
// `.industries`). Serialised into the page (renderLocale), so it must stay
// self-contained.
function sectionKeyOf(sec) {
  if (sec.id) return sec.id;
  if (sec.classList.contains('trust')) return 'trust';
  if (sec.querySelector('.position-grid')) return 'position';
  if (sec.querySelector('.industries')) return 'domains';
  return '';
}

// Everything that does not depend on which page is being cut happens here,
// once per locale: render the export, convert image slots, fill the GitHub
// block, re-embed fonts, capture the head metadata, clean links — then park a
// pristine copy of the result for snapshotVariant to cut from.
async function renderLocale({ browser, loc, ghData, enhanceJS, locales }) {
  const { lang, src } = loc;
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1200, deviceScaleFactor: 2 });

  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  console.log(`→ [${lang}] Rendering export in headless Chromium…`);
  await page.goto(pathToFileURL(src).href, { waitUntil: 'load', timeout: 90000 });
  // Wait for React to mount the app and for image-slots to settle.
  await page.waitForSelector('#root > *', { timeout: 60000 });
  await page.waitForFunction(
    () => document.getElementById('root') && document.getElementById('root').innerText.length > 5000,
    { timeout: 60000 }
  );
  await new Promise((r) => setTimeout(r, 2500));

  // The one definition of "which section is this", shared with the cut below.
  await page.evaluate(`window.__afSectionKey = ${sectionKeyOf.toString()};`);

  console.log(`→ [${lang}] Transforming + extracting static DOM…`);
  const shared = await page.evaluate(async (ghUser, gh, hasEnhance, localeCodes, retired, companyFaq, buyerKeys) => {
    // ── Convert <image-slot> → <img> (image lives in shadow DOM otherwise) ──
    document.querySelectorAll('image-slot').forEach((slot) => {
      const src = slot.getAttribute('src') || '';
      const fit = slot.getAttribute('fit') || 'cover';
      const shape = (slot.getAttribute('shape') || 'rounded').toLowerCase();
      const position = slot.getAttribute('position') || '50% 50%';
      let radius = '';
      if (shape === 'circle') radius = '50%';
      else if (shape === 'pill') radius = '9999px';
      else if (shape === 'rounded') {
        const n = parseFloat(slot.getAttribute('radius'));
        radius = (Number.isFinite(n) ? n : 12) + 'px';
      }
      const mask = slot.getAttribute('mask');

      const wrap = document.createElement('div');
      wrap.className = slot.className;
      wrap.setAttribute('style',
        (slot.getAttribute('style') || '') +
        ';position:relative;overflow:hidden;' +
        (mask ? `clip-path:${mask};` : `border-radius:${radius};`));

      if (src) {
        const img = document.createElement('img');
        img.src = src;
        img.alt = slot.getAttribute('alt') || '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.setAttribute('style',
          `display:block;width:100%;height:100%;object-fit:${fit};object-position:${position};`);
        wrap.appendChild(img);
      } else {
        // No author image — keep the box so layout is preserved.
        wrap.style.background = 'rgba(255,255,255,.04)';
      }
      slot.replaceWith(wrap);
    });

    // ── Content self-heal: region badge counts ──────────────────────────────
    // The export hard-codes a count per region that can drift from the actual
    // number of countries listed (e.g. Africa showed "03" with 4 flags).
    // Recompute from the DOM so it's always right, across re-exports.
    document.querySelectorAll('.region-col').forEach((col) => {
      const n = col.querySelectorAll('.region-flag').length;
      const badge = col.querySelector('.region-n');
      if (badge && n > 0) badge.textContent = String(n).padStart(2, '0');
    });

    // ── Brand-logo resilience ───────────────────────────────────────────────
    // The React build gave brand/trust/company logos an onError handler that
    // fell back to a favicon/mono mark; that's lost in static output, so a
    // broken logo would show a broken-image icon and log a console error.
    // Restore graceful fallback, and point known-dead brand assets straight at
    // a favicon so there's no failed request in the console at all.
    document.querySelectorAll('img.logo-img, img.trust-mark, img.co-logo').forEach((img) => {
      const a = img.closest('a[href]');
      let host = '';
      try { host = a ? new URL(a.href).hostname : ''; } catch {}
      const fav = host ? `https://www.google.com/s2/favicons?domain=${host}&sz=128` : '';
      const src = img.getAttribute('src') || '';
      // Known-dead brand asset (ezhal-qtr.com root doesn't resolve) → favicon.
      if (fav && /ezhal-qtr\.com\/argon/i.test(src)) {
        img.setAttribute('src', fav);
      }
      // On any future failure: try the favicon once, then hide cleanly.
      if (!img.getAttribute('onerror')) {
        img.setAttribute('onerror',
          fav
            ? `if(this.src.indexOf('s2/favicons')<0){this.src='${fav}'}else{this.style.display='none'}`
            : `this.style.display='none'`);
      }
    });

    // ── GitHub section: keep the custom design, fill in REAL data ────────────
    // Restores the original hand-designed card/heatmap/repo cards. The React
    // build animated the heatmap in (and set its levels) via JS that no longer
    // runs in static output — the snapshot catches every cell hidden
    // (.cell-pre) at level 0. So we make the cells visible and assign real
    // contribution levels when they were fetched; without them the heatmap is
    // removed, never drawn from a made-up pattern.
    if (gh) {
      // Public-repos count appears TWICE: the stat card and the section intro
      // prose ("… — 16 public repos spanning TypeScript tooling …"). Only the
      // card used to be synced to the live count, so the two drifted apart as
      // repos were added — the card said 19 while the sentence still said 16.
      //
      // The prose is translated per locale, so matching the words "public
      // repos" would only fix English. Instead key off the NUMBER the export
      // shipped with (whatever the card reads before we overwrite it) and
      // replace that token in the intro. That works in every locale because
      // both places started from the same hardcoded value.
      // The Arabic export renders these counts in Arabic-Indic digits (٠-٩),
      // so both the comparison and the replacement have to be numeral-system
      // aware — otherwise the card ends up reading "19" next to prose reading
      // "١٦". Write the fresh value back in whichever system the export used.
      if (gh.publicRepos != null) {
        const AR = '٠١٢٣٤٥٦٧٨٩';
        const toWestern = (s) => s.replace(/[٠-٩]/g, (d) => String(AR.indexOf(d)));
        const matchDigits = (s, sample) =>
          /[٠-٩]/.test(sample) ? s.replace(/[0-9]/g, (d) => AR[Number(d)]) : s;

        const v = document.querySelector('#github .gh-stat .v');
        const staleRaw = v ? v.textContent.trim() : '';
        const staleWestern = toWestern(staleRaw);
        const freshWestern = String(gh.publicRepos);
        const freshLocal = matchDigits(freshWestern, staleRaw);

        if (v) v.textContent = freshLocal;

        if (/^\d+$/.test(staleWestern) && staleWestern !== freshWestern) {
          // Guard both sides with a non-digit (either numeral system) so "16"
          // inside a longer number is never partially rewritten.
          const nd = '[^0-9٠-٩]';
          const re = new RegExp('(^|' + nd + ')' + staleRaw + '(?=' + nd + '|$)', 'g');
          document.querySelectorAll('#github .section-sub').forEach((p) => {
            const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);
            nodes.forEach((n) => {
              if (n.nodeValue.includes(staleRaw)) {
                n.nodeValue = n.nodeValue.replace(re, (m, before) => before + freshLocal);
              }
            });
          });
        }
      }

      const cells = [...document.querySelectorAll('#github .gh-heat .cell')];
      if (cells.length) {
        const real = gh.calendar && gh.calendar.length ? gh.calendar : null;
        if (real) {
          const levels = cells.map((_, i) => {
            const idx = real.length - cells.length + i;
            return idx >= 0 ? real[idx] : 0;
          });
          cells.forEach((c, i) => c.setAttribute('data-l', String(levels[i])));
        } else {
          // No real calendar (no token, API down): drop the heatmap rather
          // than draw a made-up pattern under a "last 12 months" caption. The
          // card keeps its link to the live graph on GitHub.
          document.querySelectorAll('#github .gh-heat, #github .gh-heat-foot').forEach((el) => el.remove());
        }
        // If the enhancement layer is included it owns the ripple-in animation
        // (cell-pre → cell-in on scroll). Without it, reveal the cells now so
        // the heatmap isn't stuck hidden.
        if (!hasEnhance) {
          cells.forEach((c) => { c.classList.remove('cell-pre'); c.classList.add('cell-in'); c.style.removeProperty('--wd'); });
        }
        // Drop the "· illustrative" qualifier only when the data is actually real.
        if (real) {
          document.querySelectorAll('#github .gh-heat-foot span').forEach((s) => {
            if (/illustrative/i.test(s.textContent)) {
              s.textContent = s.textContent.replace(/\s*[·.|-]?\s*illustrative/i, '').trim() || 'Contribution activity';
            }
          });
        }
      }

      // ── Pinned repos, live ────────────────────────────────────────────────
      // The six repo cards were a hand-maintained list baked into the export,
      // so every time the pins were rearranged on GitHub the site showed the
      // old six. Rewrite them from the real pinnedItems instead. Repo names and
      // GitHub's own descriptions are not translated, in the same way the
      // brand and tech tokens elsewhere on the page aren't.
      //
      // Falls back to the export's cards whenever the fetch produced nothing
      // (no token locally, API down, rate limit) — a stale list still beats an
      // empty section.
      if (gh.pinned && gh.pinned.length) {
        const list = document.querySelector('#github .gh-repos');
        const cards = list ? [...list.querySelectorAll('.gh-repo')] : [];
        if (cards.length) {
          const template = cards[0];
          // "Pinned" is the label the export uses in the stats slot of each
          // card; it is translated per locale, so reuse whatever this export
          // already had rather than hardcoding an English word.
          const pinnedLabel =
            template.querySelector('.gh-repo-stats span:last-child')?.textContent?.trim() || 'Pinned';

          const built = gh.pinned.map((p) => {
            const el = template.cloneNode(true);
            el.querySelector('.name').textContent = p.name;
            const meta = el.querySelector('.meta');
            if (meta) meta.textContent = p.vis;
            const desc = el.querySelector('p');
            if (desc) desc.textContent = p.desc;
            const stats = el.querySelectorAll('.gh-repo-stats span');
            if (stats[0]) stats[0].textContent = p.lang;
            if (stats[1]) stats[1].textContent = pinnedLabel;
            // A private pin has no public page to open, so it stays plain text.
            if (!p.url || p.vis === 'Private') return el;
            const a = document.createElement('a');
            a.href = p.url;
            a.target = '_blank';
            a.rel = 'noreferrer';
            a.style.color = 'inherit';
            a.style.textDecoration = 'none';
            a.appendChild(el);
            return a;
          });

          cards.forEach((c) => c.remove());
          built.reverse().forEach((el) => list.insertBefore(el, list.firstChild));

          // The "Pinned projects" stat counts them — keep it honest if the
          // number of pins ever changes from six.
          const stat = [...document.querySelectorAll('#github .gh-stat')].find(
            (s) => s.querySelector('.v')?.textContent?.trim() === String(cards.length)
          );
          const sv = stat?.querySelector('.v');
          if (sv && cards.length !== gh.pinned.length) {
            const AR2 = '٠١٢٣٤٥٦٧٨٩';
            sv.textContent = /[٠-٩]/.test(sv.textContent)
              ? String(gh.pinned.length).replace(/[0-9]/g, (d) => AR2[Number(d)])
              : String(gh.pinned.length);
          }
        }
      }

      // The repo cards are real repos with real descriptions — drop the
      // "illustrative" metadata disclaimer.
      document.querySelectorAll('#github .fineprint').forEach((el) => {
        if (/illustrative/i.test(el.textContent)) el.remove();
      });
    }

    // ── Re-embed blob: fonts (and any blob assets) as data: URLs ────────────
    const styleEls = [...document.querySelectorAll('style')];
    let css = styleEls.map((s) => s.textContent).join('\n');
    const blobUrls = [...new Set((css.match(/blob:[^"')\s]+/g) || []))];
    const blobToDataUrl = (blob) =>
      new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = rej;
        fr.readAsDataURL(blob);
      });
    for (const u of blobUrls) {
      try {
        const blob = await fetch(u).then((r) => r.blob());
        const dataUrl = await blobToDataUrl(blob);
        css = css.split(u).join(dataUrl);
      } catch (e) {
        /* leave as-is; worst case a font falls back */
      }
    }

    // ── Capture head metadata (rebuilt clean on the Node side) ──────────────
    const pick = (sel) => [...document.querySelectorAll(sel)].map((el) => el.outerHTML);
    const meta = [
      ...pick('meta[name="description"]'),
      ...pick('meta[name="author"]'),
      ...pick('meta[name="theme-color"]'),
      ...pick('meta[property^="og:"]'),
      ...pick('meta[name^="twitter:"]'),
      ...pick('link[rel="icon"]'),
      ...pick('link[rel="canonical"]'),
      ...pick('link[rel="apple-touch-icon"]'),
      ...pick('script[type="application/ld+json"]'),
    ];
    const title = document.title;
    const lang = document.documentElement.getAttribute('lang') || 'en';
    const bodyClass = document.body.className || '';
    const rootAttrs = {};
    for (const a of document.documentElement.attributes) rootAttrs[a.name] = a.value;
    // Body data-* (e.g. data-grain) drives texture/theme rules — preserve them.
    const bodyAttrs = {};
    for (const a of document.body.attributes) if (a.name.startsWith('data-')) bodyAttrs[a.name] = a.value;

    // ── Link hygiene ────────────────────────────────────────────────────
    // Compass Med serves its site over HTTPS (search engines index the https
    // pages); the export still links the http:// form.
    document.querySelectorAll('a[href^="http://www.compass-egy.com"], a[href^="http://compass-egy.com"]').forEach((a) => {
      a.setAttribute('href', a.getAttribute('href').replace(/^http:/, 'https:'));
    });
    // LinkedIn appends a tracking/geo parameter to company URLs copied from
    // the app; the bare URL resolves to the same page.
    document.querySelectorAll('a[href*="linkedin.com/company/"]').forEach((a) => {
      try {
        const u = new URL(a.getAttribute('href'));
        if (!u.searchParams.has('originalSubdomain')) return;
        u.searchParams.delete('originalSubdomain');
        a.setAttribute('href', u.toString());
      } catch { /* not a parseable URL — leave it */ }
    });

    // Footer email: let it break after the "@" rather than mid-domain in a
    // narrow footer column.
    document.querySelectorAll('footer a[href^="mailto:"]').forEach((a) => {
      if (a.children.length || !a.textContent.includes('@')) return;
      const [local, domain] = a.textContent.split('@');
      a.textContent = local + '@';
      a.appendChild(document.createElement('wbr'));
      a.appendChild(document.createTextNode(domain));
    });

    // The export ships its OWN language switcher (`.locale`), but in static
    // output the snapshot bakes in a DEAD copy — its click handlers don't
    // survive, and the enhancement JS rebuilds a fresh, live one at runtime
    // (correct dropdown + deployed-URL routing). So remove every baked copy
    // here; the runtime build produces exactly one working switcher. (If a
    // future export ships no such JS, the assembler injects a static fallback.)
    const ownSwitchers = [...document.querySelectorAll('.locale, .lang-switcher, [data-locale-switcher]')];
    const hasOwnSwitcher = ownSwitchers.length > 0;
    ownSwitchers.forEach((el) => el.remove());
    document.querySelectorAll('a[href]').forEach((a) => {
      const bare = (a.getAttribute('href') || '').replace(/^\.?\//, '');
      if (bare === 'index.html') a.setAttribute('href', '/');
      else {
        const m = /^index\.([a-z]{2})\.html$/.exec(bare);
        if (m && localeCodes.includes(m[1])) a.setAttribute('href', `/${m[1]}/`);
      }
    });

    // Sections taken off the site on purpose (RETIRED_SECTIONS), before the
    // inventory: what is not published is then not counted as lost.
    const retiredMissing = [];
    retired.forEach((id) => {
      const sec = document.getElementById(id);
      if (sec && sec.tagName === 'SECTION') sec.remove();
      else retiredMissing.push(id);
    });

    // The general FAQ (the items that are not a buyer's, /about/'s): the
    // export's three were a candidate's ("full-time, freelance, or both?");
    // they become the studio's (company-copy.mjs) before the inventory, so
    // the inventory counts the questions that are actually published.
    const generalFaq = [...document.querySelectorAll('.faq-item')]
      .filter((item) => !buyerKeys.some((k) => (item.textContent || '').slice(0, 120).includes(k)));
    const faqRewritten = generalFaq.length === companyFaq.length && generalFaq.every((item) =>
      (item.querySelector('.faq-q .text') || item.querySelector('.faq-q')) && item.querySelector('.faq-a'));
    if (faqRewritten) {
      generalFaq.forEach((item, i) => {
        (item.querySelector('.faq-q .text') || item.querySelector('.faq-q')).textContent = companyFaq[i][0];
        const a = item.querySelector('.faq-a');
        const p = a.querySelector('p') || a;
        p.textContent = companyFaq[i][1];
      });
    }

    // ── Inventory + pristine copy ───────────────────────────────────────
    // What the export holds, so the Node side can prove every section, case
    // study and FAQ question is published on some page. The pristine copy is
    // what each page is cut from; it is taken after every transform above and
    // before any cut.
    const root = document.getElementById('root');
    const topSections = [...root.querySelectorAll('section')].filter((s) => !s.parentElement.closest('section'));
    const pristineKeys = topSections.map((s) => window.__afSectionKey(s));
    const caseNames = [...root.querySelectorAll('article.case .case-name')].map((e) => (e.textContent || '').trim());
    const faqQs = [...root.querySelectorAll('.faq-item')]
      .map((item) => (item.querySelector('.faq-q .text') || item.querySelector('.faq-q'))?.textContent?.trim() || '')
      .filter(Boolean);
    window.__afPristine = root.cloneNode(true);

    return {
      title, lang, meta, css, bodyClass, rootAttrs, bodyAttrs, hasOwnSwitcher,
      blobCount: blobUrls.length, pristineKeys, caseNames, faqQs, retiredMissing, faqRewritten,
    };
  }, GH_USER, ghData, !!enhanceJS, locales.map((l) => l.lang), RETIRED_SECTIONS,
    (COMPANY[lang] || COMPANY.en).faq, FAQ_BUYER_KEYS[lang] || FAQ_BUYER_KEYS.en);
  // A candidate's FAQ left on a company site is a broken page, not a style
  // issue: refuse rather than publish it.
  if (!shared.faqRewritten) {
    throw Object.assign(new Error(`[build] [${lang}] the general FAQ items could not be rewritten for the studio (expected ${(COMPANY[lang] || COMPANY.en).faq.length} non-buyer items with a question and an answer) — update company-copy.mjs to the export`), { fatal: true });
  }

  if (pageErrors.length) {
    console.log(`  [${lang}] (${pageErrors.length} non-fatal page errors during render — expected for blocked external assets)`);
  }
  console.log(`  [${lang}] re-embedded ${shared.blobCount} blob asset(s) as data: URLs`);
  for (const id of shared.retiredMissing || []) console.warn(`  [${lang}] ⚠ retired section "${id}" is not a <section id="${id}"> in the export — nothing removed`);

  try { assertFlagshipsRendered(lang, shared.caseNames); }
  catch (e) { await page.close().catch(() => {}); throw e; }
  return { page, shared };
}

// The flagships are found in the render by name (FLAGSHIP). A re-export that
// renames or drops one would otherwise quietly lose its project page and its
// card: fail the build instead.
function assertFlagshipsRendered(lang, caseNames) {
  const missing = FLAGSHIP.filter((f) => !caseNames.includes(f.name)).map((f) => f.name);
  if (!missing.length) return;
  throw Object.assign(new Error(
    `[build] [${lang}] flagship case stud${missing.length > 1 ? 'ies' : 'y'} not found in the export: ${missing.join(', ')}.\n` +
    `   Found: ${caseNames.join(', ') || '(none)'}. Rename the entry in FLAGSHIP (site-facts.mjs) to match the export.`), { fatal: true });
}

// An error thrown inside page.evaluate comes back from puppeteer as a plain
// Error, never a TypeError/ReferenceError, so nothing downstream could tell a
// bug in a page cut from a flaky render. Every one is tagged fatal: it is
// reported by message and the build is refused.
async function fatalIfThrown(label, pending) {
  try { return await pending; } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    err.message = `[build] ${label}: the page cut failed in the browser — ${err.message}`;
    err.fatal = true;
    throw err;
  }
}

// One cut of the pristine render: restore a fresh copy of the page, remove what
// this page does not carry, and apply the per-page passes. replaceWith, not
// innerHTML: the copy keeps the exact nodes and attributes the render produced.
// The callback is synchronous on purpose — nothing may run between the swap
// and the read of `body` (the export's own observers would get a turn).
async function snapshotVariant({ page, spec, lang, locales }) {
  const prefix = lang === 'en' ? '/' : `/${lang}/`;
  console.log(`→ [${lang}] Cutting ${spec.key} page…`);
  const snap = await fatalIfThrown(`[${lang}] ${spec.key}`, page.evaluate((pageSpec, localeCodes, faqBuyerKeys, localePrefix, layout, knownKeys, links, labels, copy) => {
    document.getElementById('root').replaceWith(window.__afPristine.cloneNode(true));
    const warnings = [];
    // The portrait lives in #about, which home does not keep; take a copy
    // before the slice so the closing block can show who you will talk to.
    const portraitImg = document.querySelector('.about-portrait img')?.cloneNode(true) || null;

    // ── Slice the page ──────────────────────────────────────────────────
    // The freelance offer and the hiring pitch are both in this render. Which
    // sections survive depends on the page (PAGE_SPECS); the rest are removed
    // from the DOM before the snapshot is taken.
    // Every <section>, not just section[id] — three of them carry no id at all
    // (the trust marquee and two unnamed bands), and filtering on `[id]` left
    // them on /services showing the hiring pitch above the price list.
    // The three price cards, read before the cut: home names each way to work
    // by its package and starting price, as /services/ shows them.
    const priceCards = [...document.querySelectorAll('#pricing .price-grid > .price-card')].map((c) => ({
      name: (c.querySelector('.price-name')?.textContent || '').trim(),
      amount: [...(c.querySelector('.price-amount')?.childNodes || [])].map((n) => (n.textContent || '').trim()).filter(Boolean).join(' '),
      note: ((c.querySelector('.price-note')?.textContent || '').split(' · ')[0] || '').trim(),
      tag: (c.querySelector('.price-tag')?.textContent || '').trim(),
      popular: c.classList.contains('is-popular'),
    }));
    const keptKeys = [];
    document.querySelectorAll('section').forEach((sec) => {
      if (sec.parentElement.closest('section')) return;   // goes with its parent
      const key = window.__afSectionKey(sec);
      const known = knownKeys.includes(key);
      if (pageSpec.sections.includes(key) || (pageSpec.keepUnknown && !known)) {
        keptKeys.push(key);
        // "What I do" ships without an id; the hero's scroll cue points at it.
        if (key === 'position' && !sec.id) sec.id = 'what-i-do';
        if (!known) warnings.push(`section "${key || '(unnamed)'}" is not in the page map — kept on ${pageSpec.key}`);
      } else {
        sec.remove();
      }
    });
    // The FAQ is split item by item rather than wholesale: three of its
    // questions belong to a buyer, the rest to anyone.
    if (pageSpec.faq) {
      document.querySelectorAll('.faq-item').forEach((item) => {
        const q = (item.textContent || '').slice(0, 120);
        const isBuyer = faqBuyerKeys.some((k) => q.includes(k));
        if (pageSpec.faq === 'buyer' ? !isBuyer : isBuyer) item.remove();
      });
    }
    // Case screenshots replaced before the cards copy them (CASE_SHOTS).
    document.querySelectorAll('article.case').forEach((art) => {
      const src = copy.caseShots[(art.querySelector('.case-name')?.textContent || '').trim()];
      if (!src) return;
      const shot = [...art.querySelectorAll('img')].find((i) => !i.closest('.case-links') && !i.classList.contains('chip-fav'));
      if (shot) { shot.setAttribute('src', src); shot.removeAttribute('srcset'); }
      else warnings.push(`case shot: no screenshot to replace in ${src}'s case — left as exported`);
    });
    // The practice name next to the person's (STUDIO), in the nav and the
    // footer. A brand name: the same in every locale.
    const navName = document.querySelector('nav .brand > span:last-child');
    if (navName && navName.textContent.trim() === 'Ahmed Farid') {
      const st = document.createElement('span');
      st.className = 'brand-studio';
      st.textContent = copy.studio;
      // Inside the name's span, so the Latin "Ahmed Farid Studio" keeps its
      // order in right-to-left pages too.
      navName.append(' ', st);
    } else if (!document.querySelector('nav .brand-studio')) warnings.push('studio: nav brand not found — name left as exported');
    const footBrand = document.querySelector('footer .foot-brand');
    if (footBrand && !footBrand.querySelector('.foot-studio')) {
      const st = document.createElement('span');
      st.className = 'foot-studio';
      st.textContent = copy.studio;
      footBrand.append(' ', st);
    }
    // Who the work was for, next to each case's number: a client project or a
    // role held there (CASE_PROVENANCE). Cards copy it below; a case without
    // an entry gets no label, and the page-roles gate fails the build.
    document.querySelectorAll('article.case').forEach((art) => {
      const kind = copy.provenance[(art.querySelector('.case-name')?.textContent || '').trim()];
      const num = art.querySelector('.case-num');
      if (!kind || !num || art.querySelector('.case-prov')) return;
      const tag = document.createElement('span');
      tag.className = 'case-prov';
      tag.setAttribute('data-prov', kind);
      tag.textContent = copy.provLabel[kind];
      num.after(tag);
    });
    // ── Case studies: cards and project pages ───────────────────────────
    // The five flagships are written up in full on a page each. Where the long
    // write-ups sat, a card per flagship links to its page (home, /work/); on a
    // project page the section is that one case study. Cards mirror the
    // export's own product cards (writing-card …), so they need no new styling.
    // Nothing injected here carries `reveal`: it would wait for a scroll
    // observer the card does not need.
    let project = null;
    if (pageSpec.work) {
      const workSec = document.getElementById('work');
      const articles = workSec ? [...workSec.querySelectorAll('article.case')] : [];
      const nameOf = (c) => (c.querySelector('.case-name')?.textContent || '').trim();
      const caseFor = (f) => articles.find((c) => nameOf(c) === f.name);
      const missing = layout.flagships.filter((f) => !caseFor(f));
      const holder = articles.length ? articles[0].parentElement : null;
      if (!workSec || missing.length || !holder || !articles.every((c) => c.parentElement === holder)) {
        warnings.push(`work: flagship cases not found or not in one list (${missing.map((f) => f.name).join(', ') || 'layout'}) — left as exported`);
      } else {
        // The flagships' numbers follow FLAGSHIP's order (client projects
        // first), not the export's, so the cards read 01, 02, 03 … in the
        // order they are shown. Arabic keeps its own digits.
        layout.flagships.forEach((f, i) => {
          const num = caseFor(f).querySelector('.case-num');
          if (!num) return;
          num.textContent = num.textContent.replace(/([0-9]+|[\u0660-\u0669]+)\s*$/, (m) => {
            const n = String(i + 1).padStart(m.trim().length, '0');
            return /[\u0660-\u0669]/.test(m) ? n.replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d))) : n;
          });
        });
        const el = (tag, cls, text) => {
          const e = document.createElement(tag);
          if (cls) e.className = cls;
          if (text != null) e.textContent = text;
          return e;
        };
        const card = (f) => {
          const art = caseFor(f);
          const a = el('a', 'writing-card');
          a.setAttribute('href', `${localePrefix}work/${f.slug}/`);
          a.setAttribute('data-flagship', f.slug);
          // The case study's own product screenshot (not a link favicon) on top.
          const shot = [...art.querySelectorAll('img')].find((i) => !i.closest('.case-links') && !i.classList.contains('chip-fav'));
          if (shot) {
            const box = el('div', 'wc-shot');
            const im = shot.cloneNode(true);
            im.removeAttribute('style');
            im.setAttribute('alt', '');
            box.appendChild(im);
            a.appendChild(box);
          }
          const head = el('div', 'writing-card-head');
          head.appendChild(el('span', 'writing-card-cat', (art.querySelector('.case-num')?.textContent || '').trim()));
          const prov = art.querySelector('.case-prov');
          if (prov) { const p = el('span', 'writing-card-prov', prov.textContent); p.setAttribute('data-prov', prov.getAttribute('data-prov')); head.appendChild(p); }
          a.append(head, el('h3', 'writing-card-title', f.name),
            el('p', 'writing-card-desc', (art.querySelector('.case-tagline')?.textContent || '').trim()));
          // What it changed for the people using it, in plain words
          // (HUMAN_COPY outcomes). Without one, a highlight from the case
          // study's impact cells — the first with a number in it, else the
          // first — verbatim, so nothing is invented.
          const outcome = (copy.human.outcomes || {})[f.slug];
          const cells = [...art.querySelectorAll('.case-impact-cell')]
            .map((c) => ({ v: (c.querySelector('.v')?.textContent || '').trim(), l: (c.querySelector('.l')?.textContent || '').trim() }))
            .filter((c) => c.v);
          const pick = cells.find((c) => /[0-9\u0660-\u0669]/.test(c.v)) || cells[0];
          if (outcome) {
            a.appendChild(el('p', 'wc-impact wc-outcome', outcome));
          } else if (pick) {
            const hl = el('p', 'wc-impact');
            hl.append(el('strong', null, pick.v), document.createTextNode(pick.l ? ` · ${pick.l}` : ''));
            a.appendChild(hl);
          }
          const stack = art.querySelector('.case-stack');
          if (stack) a.appendChild(stack.cloneNode(true));
          a.appendChild(el('span', 'writing-card-arr', `${labels.caseStudy} →`));
          return a;
        };
        const grid = (list) => {
          const g = el('div', 'writing-grid');
          list.forEach((f) => g.appendChild(card(f)));
          return g;
        };
        const allWork = () => {
          const w = el('div', 'work-more');
          const a = el('a', 'btn btn-ghost', `${labels.allWork} →`);
          a.setAttribute('href', `${localePrefix}work/`);
          w.appendChild(a);
          return w;
        };
        if (pageSpec.work === 'teaser') {
          const g = grid(layout.flagships);
          g.classList.add('flagship-grid');
          if (pageSpec.key === 'home') {
            articles.forEach((c) => c.remove());
            holder.replaceWith(g);
            g.after(allWork());
          } else {
            layout.flagships.forEach((f) => caseFor(f).remove());
            g.classList.add('work-flagships');
            holder.before(g);
          }
        } else if (pageSpec.work === 'single') {
          const f = pageSpec.flagship;
          const art = caseFor(f);
          const more = grid(layout.flagships.filter((x) => x.slug !== f.slug));
          project = {
            name: f.name, slug: f.slug,
            // The copy pairs (HUMAN_COPY text) rewrite the tagline on the page
            // later in this pass; the title, description, JSON-LD and llms.txt
            // are cut from this string, so it gets the same rewrite now.
            tagline: copy.human.text.reduce((t, [from, to]) => t.split(from).join(to), (art.querySelector('.case-tagline')?.textContent || '').trim()),
            chips: [...art.querySelectorAll('.case-stack .chip')].map((c) => (c.textContent || '').trim()).filter(Boolean),
            shot: ([...art.querySelectorAll('img')].find((i) => !i.closest('.case-links') && !i.classList.contains('chip-fav'))?.getAttribute('src')) || '',
            // The deep dive’s second block (the hard part), for llms.txt.
            hard: ([...art.querySelectorAll('.dd-block')][1]?.querySelector('p')?.textContent || '').trim(),
          };
          articles.forEach((c) => { if (c !== art) c.remove(); });
          const wrap = workSec.querySelector(':scope > .wrap');
          if (!wrap) throw new Error(`${pageSpec.key}: #work has no ":scope > .wrap" column to build the project page in`);
          const head = wrap.querySelector(':scope > .section-head');
          if (head) head.remove();
          workSec.id = 'case';
          // The case name is the page's heading.
          const title = art.querySelector('.case-name');
          if (!title) throw new Error(`${pageSpec.key}: the case has no .case-name to promote to the page heading`);
          const h1 = document.createElement('h1');
          for (const attr of title.attributes) h1.setAttribute(attr.name, attr.value);
          while (title.firstChild) h1.appendChild(title.firstChild);
          title.replaceWith(h1);
          // The full write-up, open: it is what the page is for.
          art.querySelectorAll('.deepdive').forEach((dd) => {
            dd.classList.add('open');
            const toggle = dd.querySelector('.deepdive-toggle');
            if (toggle) toggle.setAttribute('aria-expanded', 'true');
          });
          const crumbs = el('nav', 'crumbs');
          crumbs.setAttribute('aria-label', 'Breadcrumb');
          const ol = el('ol');
          [[localePrefix, copy.foot.name], [`${localePrefix}work/`, labels.work]].forEach(([href, text]) => {
            const li = el('li');
            const a = el('a', null, text);
            a.setAttribute('href', href);
            li.appendChild(a);
            ol.appendChild(li);
          });
          const here = el('li', null, f.name);
          here.setAttribute('aria-current', 'page');
          ol.appendChild(here);
          crumbs.appendChild(ol);
          wrap.insertBefore(crumbs, wrap.firstChild);
          wrap.append(el('h2', 'fineprint', labels.moreWork), more, allWork());
        }
      }
    }
    // The navigation is the same four links on every page, each a page of its
    // own. The export's six in-page anchors (Work, Brands, Engineering,
    // Experience, Process, FAQ) described a single long page. Numbers are taken
    // from the links being replaced, so Arabic keeps its Arabic-Indic digits.
    {
      const here = pageSpec.key;
      const items = [
        { key: 'work', href: `${localePrefix}work/`, label: labels.work },
        { key: 'services', href: `${localePrefix}services/`, label: labels.services },
        { key: 'about', href: `${localePrefix}about/`, label: labels.about },
        { key: 'contact', href: `${localePrefix}contact/`, label: labels.contact },
      ];
      const fill = (container, existing, anchorBefore) => {
        const nums = existing.slice(0, items.length).map((a) => (a.querySelector('.idx') || {}).textContent);
        existing.forEach((a) => a.remove());
        items.forEach((it, i) => {
          const a = document.createElement('a');
          a.setAttribute('href', it.href);
          if (it.key === here) a.setAttribute('aria-current', 'page');
          const idx = document.createElement('span');
          idx.className = 'idx';
          idx.textContent = nums[i] || String(i + 1).padStart(2, '0');
          a.append(idx, document.createTextNode(it.label));
          container.insertBefore(a, anchorBefore);
        });
      };
      const links = document.querySelector('#root > nav .nav-links');
      const drawer = document.querySelector('#root > nav .nav-mobile');
      if (links) fill(links, [...links.querySelectorAll(':scope > a')], null);
      else warnings.push('nav: .nav-links not found — navigation left as exported');
      if (drawer) {
        const own = [...drawer.querySelectorAll(':scope > a')].filter((a) => !a.classList.contains('nav-mobile-avail') && !a.classList.contains('nav-mobile-cta'));
        fill(drawer, own, drawer.querySelector(':scope > .nav-mobile-cta'));
      } else warnings.push('nav: .nav-mobile not found — drawer left as exported');
    }
    // The hero's animated "Scroll" cue sat about 1,000px down, below the first
    // screen on every laptop, so it only appeared once the visitor was already
    // scrolling. It goes.
    document.querySelectorAll('.hero-scroll').forEach((e) => e.remove());
    // Home: the hero's second ghost button was "Download CV" — the hiring path.
    // A client's next question is what it costs and how it works, so it goes to
    // Services & pricing. The CV stays in the footer, on /about/ and in the
    // hiring path of the contact block.
    if (pageSpec.key === 'home') {
      const cv = document.querySelector('.hero-meta a[href$="Ahmed-Farid-CV.pdf"]');
      if (cv) {
        cv.setAttribute('href', `${localePrefix}services/`);
        cv.removeAttribute('download');
        cv.textContent = `${labels.pricing} →`;
      } else warnings.push('hero: the CV button was not found — left as exported');
    }
    // "Ways to work together" opens with "Those are the packaged offers above."
    // On a page without the price list there is no "above"; drop that sentence.
    // It is matched as the locale's own sentence, not "everything up to the
    // first full stop", so a reworded sub-line is warned about, not trimmed.
    if (!pageSpec.sections.includes('pricing') && pageSpec.sections.includes('services')) {
      const sub = document.querySelector('#services .section-sub');
      const text = sub ? sub.textContent.trim() : '';
      if (sub && !sub.children.length && text.startsWith(copy.packagedAbove)) {
        sub.textContent = text.slice(copy.packagedAbove.length).trim();
      } else warnings.push(`services: the "packaged offers above" sentence (${copy.packagedAbove}) was not found at the start of #services .section-sub — left as exported`);
    }
    // Home: the four service cards run full-time role first, which is the
    // hiring path. For a client the fixed-scope build, the retainer and the
    // advisory call come first and the role last. The cards are found by
    // heading (HOME_SERVICE_ORDER); their numbers and stagger delays belong to
    // the position, so they stay put while the cards move. /services/ keeps the
    // export's order.
    if (pageSpec.key === 'home') {
      const grid = document.querySelector('#services .services-grid');
      const cards = grid ? [...grid.querySelectorAll(':scope > .service-card')] : [];
      const headingOf = (c) => (c.querySelector('.service-t')?.textContent || '').trim();
      const ordered = copy.serviceOrder.map((t) => cards.find((c) => headingOf(c) === t));
      if (grid && cards.length === ordered.length && ordered.every(Boolean)) {
        const nums = cards.map((c) => c.querySelector('.service-num')?.textContent);
        const delays = cards.map((c) => c.style.transitionDelay);
        ordered.forEach((c, i) => {
          grid.appendChild(c);
          const num = c.querySelector('.service-num');
          if (num && nums[i] != null) num.textContent = nums[i];
          c.style.transitionDelay = delays[i];
        });
        // The full-time role is a hiring path: on home the client sees the
        // three ways to buy, and the role stays on /services/ and /about/.
        ordered[ordered.length - 1].remove();
        const title = document.querySelector('#services .section-title');
        const first = title && [...title.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
        const [from, to] = copy.home.svcHeading;
        if (first && first.textContent.trimStart().startsWith(from)) first.textContent = first.textContent.replace(from, to);
        else warnings.push(`services: heading does not start with "${from}" — left as exported while showing three cards`);
      } else {
        warnings.push(`services: the four cards were not found by heading (${copy.serviceOrder.join(' | ')}) — left in the export's order`);
      }
    }
    // Home, buyer-facing: the hero says what is sold, the primary button books
    // the call (same link and words as the closing block), "See selected work"
    // goes (the work is the next thing on the page), the product strip is
    // labelled as products, and the closing block shows who answers.
    if (pageSpec.key === 'home') {
      const H = copy.home;
      const tag = document.querySelector('#top .hero-tag');
      for (const [cls, text] of Object.entries(H.tag)) {
        const span = tag && tag.querySelector(`.${cls}`);
        if (span) span.textContent = text;
        else warnings.push(`hero: .hero-tag .${cls} not found — left as exported`);
      }
      const heroBtns = document.querySelector('#top .hero-meta');
      const primary = heroBtns && heroBtns.querySelector('a.btn-primary');
      const call = document.querySelector('#contact a[href*="calendly.com"]');
      const callText = call ? [...call.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() : '';
      const label = primary && [...primary.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
      if (primary && call && callText && label) {
        primary.setAttribute('href', call.getAttribute('href'));
        primary.setAttribute('target', '_blank');
        primary.setAttribute('rel', 'noreferrer');
        label.textContent = `${callText} `;
        heroBtns.querySelectorAll('a[href="#work"]').forEach((a) => a.remove());
      } else warnings.push('hero: primary button or the scoping-call link not found — hero buttons left as exported');
      // The free demo leads the hero (owner decision, Nov 2026): the step that
      // costs a visitor nothing comes first, the call second as the ghost
      // button, and Services stays in the nav. The promise sits right under
      // the buttons so the offer reads in one glance.
      if (H.heroDemo && heroBtns && primary) {
        const demo = document.createElement('a');
        demo.className = 'btn btn-primary hero-demo-btn';
        demo.setAttribute('href', '/demo.html');
        demo.setAttribute('data-umami-event', 'hero-demo');
        demo.append(`${H.heroDemo} `);
        const arrow = primary.querySelector('svg');
        if (arrow) demo.appendChild(arrow.cloneNode(true));
        primary.classList.remove('btn-primary');
        primary.classList.add('btn-ghost');
        heroBtns.querySelectorAll('a[href$="services/"]').forEach((a) => a.remove());
        heroBtns.prepend(demo);
        const note = document.createElement('p');
        note.className = 'hero-demo-note';
        note.textContent = H.heroDemoNote;
        heroBtns.after(note);
        // Named blocks so phones can lift the buttons above the long
        // paragraph (CSS order below): on a 390px screen they sat under the fold.
        heroBtns.parentElement.classList.add('hero-cta-block');
        const subBlock = document.querySelector('#top .hero-sub');
        if (subBlock && subBlock.parentElement !== heroBtns.parentElement) subBlock.parentElement.classList.add('hero-sub-block');
      } else warnings.push('hero: no free-demo button (HOME_COPY.heroDemo or the hero buttons missing)');
      const trustLabel = document.querySelector('.trust .trust-label');
      if (trustLabel) trustLabel.innerHTML = H.trust;
      else warnings.push('trust: .trust-label not found — left as exported');
      const paths = document.querySelector('#contact .contact-paths');
      if (paths) {
        const person = document.createElement('div');
        person.className = 'cta-person';
        if (portraitImg) {
          portraitImg.removeAttribute('style');
          portraitImg.setAttribute('alt', '');
          person.appendChild(portraitImg);
        }
        const who = document.createElement('span');
        who.textContent = H.direct;
        person.appendChild(who);
        paths.before(person);
        const alt = document.createElement('p');
        alt.className = 'contact-alt';
        alt.appendChild(document.createTextNode(`${H.notReady} `));
        // The free demo first (the strongest low-commitment step), then the
        // checklist.
        if (H.demo) {
          const dm = document.createElement('a');
          dm.setAttribute('href', '/demo.html');
          dm.textContent = H.demo;
          alt.append(dm, ' · ');
        }
        const lm = document.createElement('a');
        lm.setAttribute('href', '/checklist.html');
        lm.textContent = H.checklist;
        alt.appendChild(lm);
        paths.after(alt);
      } else warnings.push('contact: .contact-paths not found — no portrait or checklist line');
      // The free demo under the three ways to work: most visitors land on
      // home and never reach /services/, where the offer is laid out.
      const svcGrid = document.querySelector('#services .services-grid');
      if (svcGrid && H.demoBand) {
        const band = document.createElement('p');
        band.className = 'svc-demo';
        const tag = document.createElement('span');
        tag.className = 'svc-demo-tag';
        tag.textContent = H.demoTag;
        const a = document.createElement('a');
        a.setAttribute('href', '/demo.html');
        a.textContent = H.demoBand;
        band.append(tag, a);
        svcGrid.after(band);
      } else warnings.push('home: #services grid not found — free demo band not added');
    }
    document.querySelectorAll('.is-popular .price-badge').forEach((b) => { b.textContent = copy.home.recommended; });

    // ── Reads as a person, sells to a client (HUMAN_COPY) ───────────────
    const H2 = copy.human;
    const humanHits = [];
    // Section headings: one plain line, no gold-italic second half.
    const norm = (s) => s.replace(/\s+/g, ' ').trim();
    document.querySelectorAll('.section-title, #contact.cta h2').forEach((h) => {
      // A <br> separates words, but contributes nothing to textContent.
      const key = norm([...h.childNodes].map((n) => (n.nodeName === 'BR' ? ' ' : n.textContent)).join(''));
      if (Object.prototype.hasOwnProperty.call(H2.headings, key)) {
        h.textContent = H2.headings[key];
        humanHits.push(`h:${key}`);
      }
    });
    // Prose: exact fragments, so a reworded export is left alone, not mangled.
    if (H2.text.length) {
      const walker = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        for (const [from, to] of H2.text) {
          if (n.nodeValue.includes(from)) { n.nodeValue = n.nodeValue.split(from).join(to); humanHits.push(`t:${from}`); }
        }
      }
    }
    // An avatar's alt is the person's name: when a pair renames them, the alt
    // follows, so a screen reader hears what the page shows.
    document.querySelectorAll('#root img[alt]').forEach((img) => {
      for (const [from, to] of H2.text) if (img.alt === from) img.alt = to;
    });
    const statement = document.querySelector('.position-statement');
    if (statement && H2.position) { statement.textContent = H2.position; humanHits.push('position'); }
    // Section numbers ("What I do · 01") and the export's build stamp read as a
    // template; the copyright line keeps the year and the name.
    document.querySelectorAll('.eyebrow').forEach((e) => {
      for (const n of e.childNodes) if (n.nodeType === 3) n.nodeValue = n.nodeValue.replace(/\s*·\s*[0-9٠-٩]{1,2}\s*$/, '');
    });
    document.querySelectorAll('.foot-bottom > span').forEach((s) => {
      const t = (s.textContent || '').trim();
      if (/^v\.\d{4}\.\d{1,2}$/.test(t)) s.remove();
      else if (t.startsWith('©')) {
        // The business line: studio, place, since when, privacy. The year is
        // the export's own (it moves with each re-export).
        const year = (t.match(/\d{4}/) || [String(new Date().getFullYear())])[0];
        const F = copy.foot;
        s.textContent = `© ${year} ${F.name}`;
        // Latin name inside an RTL footer: without this the © and the year
        // swap ends ("Ahmed Farid Studio 2026 ©").
        if (localePrefix === '/ar/') s.setAttribute('dir', 'ltr');
        const facts = document.createElement('span');
        facts.textContent = `${F.place} · ${F.since} ${F.founded}`;
        const priv = document.createElement('a');
        priv.setAttribute('href', '/privacy/');
        priv.className = 'foot-privacy';
        priv.textContent = F.privacy;
        if (localePrefix !== '/') priv.setAttribute('hreflang', 'en');
        s.after(facts, priv);
      }
    });
    // Company-only (Nov 2026): the footer, which every page and the standalone
    // pages share, carries no CV and no personal social accounts. LinkedIn and
    // GitHub stay: the founder's, and /contact/ says so.
    {
      const personal = /instagram\.com|\/\/(www\.)?x\.com|youtube\.com|tiktok\.com|behance\.net/;
      document.querySelectorAll('footer .foot-col a').forEach((a) => {
        const href = a.getAttribute('href') || '';
        if (href.endsWith('Ahmed-Farid-CV.pdf') || personal.test(href)) (a.closest('li') || a).remove();
      });
      const tag = document.querySelector('footer .foot-tag');
      if (tag) tag.textContent = copy.company.footTag;
      else warnings.push('footer: .foot-tag not found — the tagline is left as exported');
    }
    // The footer's services link said "Freelance & consulting"; it is the
    // same page the nav calls Services.
    document.querySelectorAll(`.foot-col a[href="${localePrefix}services/"]`).forEach((a) => { a.textContent = labels.services; });
    // The footer's first column named five in-page sections, three of them
    // on other pages; it lists the nav's four pages and the write-ups instead.
    {
      const list = document.querySelector('footer .foot-col ul');
      const tpl = list && list.querySelector(':scope > li');
      if (tpl && tpl.querySelector('a')) {
        // Plus the write-ups, which exist in English only (/insights/).
        list.replaceChildren(...['work', 'services', 'about', 'contact', 'insights'].map((k) => {
          const li = tpl.cloneNode(true);
          const a = li.querySelector('a');
          for (const at of [...a.attributes]) if (at.name !== 'class') a.removeAttribute(at.name);
          a.setAttribute('href', k === 'insights' ? '/insights/' : `${localePrefix}${k}/`);
          a.textContent = labels[k];
          return li;
        }));
      } else warnings.push('footer: the first link column was not found — left as exported');
    }
    // Testimonials: the one about working with the business comes first; the
    // other praises a Flutter developer, which is the secondary lane.
    const tests = document.querySelector('.tests');
    if (tests && tests.children.length === 2) tests.prepend(tests.lastElementChild);
    // Home hero: a face and a first name before the buttons.
    if (pageSpec.key === 'home') {
      const sub = document.querySelector('#top .hero-sub');
      if (sub && portraitImg && H2.hi) {
        const hi = document.createElement('div');
        hi.className = 'hero-person';
        const img = portraitImg.cloneNode(true);
        img.removeAttribute('style');
        img.setAttribute('alt', '');
        img.setAttribute('width', '40');
        img.setAttribute('height', '40');
        img.setAttribute('loading', 'eager');   // first screen: never deferred
        hi.appendChild(img);
        const span = document.createElement('span');
        span.textContent = H2.hi;
        hi.appendChild(span);
        sub.after(hi);
        // Buyer-first copy under the headline: what is delivered and how it is
        // bought, then the specialty (HUMAN_COPY.heroSub).
        if (H2.heroSub) sub.textContent = H2.heroSub;
        // Proof right under the buttons: who recommends him, linked to the
        // recommendations further down. Below the buttons, not above, so the
        // call button stays where it was on a phone's first screen.
        if (H2.proof && document.getElementById('testimonials')) {
          const proof = document.createElement('a');
          proof.className = 'hero-proof';
          proof.href = '#testimonials';
          proof.setAttribute('data-umami-event', 'hero-proof');
          proof.textContent = H2.proof;
          const meta = document.querySelector('#top .hero-demo-note') || document.querySelector('#top .hero-meta');
          (meta || hi).after(proof);
        }
      } else warnings.push('hero: .hero-sub or the portrait not found — no hero portrait');
    }
    // Project pages: the short "Problem" repeats the write-up's first block,
    // and "Read the case study" is a toggle for a page that is the case
    // study. The side column, empty under the links, gets the call button.
    if (pageSpec.work === 'single') {
      document.querySelectorAll('#case .case-block.problem').forEach((b) => b.remove());
      document.querySelectorAll('#case .deepdive-toggle').forEach((b) => b.remove());
      const meta = document.querySelector('#case .case-meta');
      const call = document.querySelector('#contact a[href*="calendly.com"]');
      if (meta && call && H2.caseCta) {
        const box = document.createElement('div');
        box.className = 'case-cta';
        const p = document.createElement('p');
        p.textContent = H2.caseCta;
        box.appendChild(p);
        box.appendChild(call.cloneNode(true));
        // The plan a visitor in the same situation would start with, so a
        // case study leads to an offer and not only to a call. Worded about
        // the visitor, never about the case: an in-house role is not a
        // studio engagement (docs/STUDIO-SPEC.md R1).
        const plan = copy.caseService[pageSpec.flagship.slug];
        const svcText = plan && H2.caseService && H2.caseService[plan];
        if (svcText) {
          const svc = document.createElement('a');
          svc.className = 'case-service';
          svc.setAttribute('href', `${localePrefix}services/#plan-${plan}`);
          svc.textContent = `${svcText} ${document.documentElement.dir === 'rtl' ? '←' : '→'}`;
          box.appendChild(svc);
        } else warnings.push(`case: no CASE_SERVICE plan or caseService copy for ${pageSpec.flagship.slug} — no service link`);
        meta.appendChild(box);
      } else warnings.push('case: .case-meta or the scoping-call link not found — no side-column call button');
    }
    // About: the portrait badge said "Open to work · Now", which on a client
    // site reads as job hunting.
    document.querySelectorAll('.about-portrait-badge').forEach((b) => b.remove());
    // Ibdaa Course left alpha: production is ibdaacourse.com, and the
    // "working title, pending the client's brand" note is out of date.
    document.querySelectorAll('a[href^="https://alpha.ibdaacourse.com"]').forEach((a) => {
      a.setAttribute('href', a.getAttribute('href').replace('https://alpha.ibdaacourse.com', 'https://ibdaacourse.com'));
    });
    document.querySelectorAll('.shot-url').forEach((u) => {
      for (const n of u.childNodes) if (n.nodeType === 3 && n.nodeValue.trim() === 'alpha.ibdaacourse.com') n.nodeValue = 'ibdaacourse.com';
    });
    document.querySelectorAll('article.case').forEach((art) => {
      if ((art.querySelector('.case-name')?.textContent || '').trim() !== 'Ibdaa Course') return;
      art.querySelectorAll('.case-meta > .fineprint').forEach((f, i) => { if (i > 0) f.remove(); });
    });
    // Nav: no "01 02 03" index numbers, and the pill beside the links books
    // the call instead of repeating the Contact link.
    document.querySelectorAll('.nav .idx').forEach((e) => e.remove());
    const navCall = document.querySelector('#contact a[href*="calendly.com"]');
    if (navCall && H2.navCta) {
      document.querySelectorAll('a.nav-cta, a.nav-mobile-avail').forEach((a) => {
        a.setAttribute('href', navCall.getAttribute('href'));
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noreferrer');
        for (const n of [...a.childNodes]) if (n.nodeType === 3) n.remove();
        a.appendChild(document.createTextNode(H2.navCta));
      });
    } else warnings.push('nav: scoping-call link not found — nav pill left as exported');
    // /work/: the logo wall loaded each mark from the product's site or from
    // Google's favicon service, so most rendered as blank tiles. Plain linked
    // names instead, once each (the marquee repeats every tile).
    if (pageSpec.key === 'work') {
      const wall = document.querySelector('#brands .logo-wall');
      if (wall) {
        const wrap = document.createElement('div');
        wrap.className = 'wrap';
        const list = document.createElement('div');
        list.className = 'brand-list';
        const seen = new Set();
        wall.querySelectorAll('a.logo-tile').forEach((t) => {
          const href = t.getAttribute('href');
          const name = (t.querySelector('.logo-tile-cap')?.textContent || t.getAttribute('title') || '').trim();
          if (!href || !name || seen.has(href)) return;
          seen.add(href);
          const a = document.createElement('a');
          a.className = 'chip';
          a.setAttribute('href', href);
          a.setAttribute('target', '_blank');
          a.setAttribute('rel', 'noreferrer');
          a.textContent = name;
          list.appendChild(a);
        });
        wrap.appendChild(list);
        wall.replaceWith(wrap);
      } else warnings.push('brands: .logo-wall not found — left as exported');
      // The cards above already show the case studies; the name list keeps
      // the products and teams that have no card, and says so.
      const squash = (t) => (t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const carded = new Set([...document.querySelectorAll('#work .writing-card-title, #work .case-name, #products .writing-card-title, #builds .writing-card-title')]
        .map((h) => squash(h.textContent)).filter(Boolean));
      const chips = [...document.querySelectorAll('#brands .brand-list > a.chip')];
      const dupes = chips.filter((c) => carded.has(squash(c.textContent)));
      if (dupes.length && dupes.length < chips.length) dupes.forEach((c) => c.remove());
      else warnings.push(`brands: ${dupes.length} of ${chips.length} names match a card — list left whole`);
      const brandsSub = document.querySelector('#brands .section-sub');
      if (brandsSub && H2.brandsSub) brandsSub.textContent = H2.brandsSub;
      else warnings.push('brands: no .section-sub or brandsSub — subtitle left as exported');
      // Further cases: one label for all of them ("PLATFORM / 08" stood out
      // among seven "CASE / 0n").
      const nums = [...document.querySelectorAll('#work .cases .case-num')];
      const label = (nums[0]?.textContent || '').split(' / ')[0];
      if (label && nums.every((n) => n.textContent.includes(' / '))) {
        nums.forEach((n) => { n.textContent = `${label} / ${n.textContent.split(' / ').slice(1).join(' / ')}`; });
      } else warnings.push('work: case labels not in "LABEL / NN" form — left as exported');
    }
    // /contact/: the page is the channel list, so its h1 says what to do.
    if (pageSpec.key === 'contact') {
      const t = document.querySelector('#connect .section-title');
      if (t && H2.contactTitle) t.textContent = H2.contactTitle;
      else warnings.push('contact: #connect title or contactTitle missing — heading left as exported');
      // A short project form under the channels, for a visitor who would
      // rather write than book a call or open a mail app. It posts through
      // FormSubmit like the demo and checklist forms; FormSubmit sends the
      // visitor back with ?sent=1, which swaps the form for a thank-you.
      const f = H2.projectForm;
      const grid = document.querySelector('#connect .connect-grid');
      const wrap = grid && grid.closest('.wrap');
      if (f && wrap) {
        const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
        const box = el('div', 'pf');
        box.id = 'project';
        box.append(el('h2', null, f.title), el('p', 'pf-sub', f.sub));
        const form = el('form');
        form.setAttribute('action', copy.formAction);
        form.setAttribute('method', 'POST');
        const hidden = { _subject: `Project enquiry (${document.documentElement.lang || 'en'}) — iamahmedfarid.com`, _template: 'table', _captcha: 'false', _next: `${copy.siteUrl}${localePrefix}contact/?sent=1#project` };
        for (const [k, v] of Object.entries(hidden)) { const i = el('input'); i.type = 'hidden'; i.name = k; i.value = v; form.appendChild(i); }
        const hp = el('input', 'hp');
        Object.assign(hp, { type: 'text', name: '_honey', tabIndex: -1, autocomplete: 'off' });
        hp.setAttribute('aria-hidden', 'true');
        form.appendChild(hp);
        const field = (id, label, input, full, optional) => {
          const wrapF = el('div', full ? 'pf-field full' : 'pf-field');
          const l = el('label', null, label);
          l.htmlFor = id;
          if (optional) l.append(' ', el('span', 'opt', `(${f.optional})`));
          input.id = id;
          wrapF.append(l, input);
          form.appendChild(wrapF);
        };
        const inp = (type, name, attrs) => { const i = el('input'); i.type = type; i.name = name; for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v); return i; };
        field('pf-name', f.name, inp('text', 'Name', { required: '', autocomplete: 'name' }));
        field('pf-email', f.email, inp('email', 'Email', { required: '', autocomplete: 'email', dir: 'ltr' }));
        field('pf-company', f.company, inp('text', 'Company or URL', { autocomplete: 'url', inputmode: 'url', dir: 'ltr' }), true, true);
        // Optional: which plan is closest, in the plan names /services/ uses,
        // so an enquiry arrives already sorted. Never required.
        const need = el('select');
        need.name = 'Closest service';
        for (const [v, t] of [['', f.choose], ...copy.pricing.plain.map((p) => [p, p]), [f.notSure, f.notSure]]) {
          const o = el('option', null, t);
          o.value = v;
          need.appendChild(o);
        }
        field('pf-need', f.need, need, true, true);
        // Where the visitor came from (first page, campaign tag, referring
        // site), filled in by the attribution script; it travels with the
        // message to the inbox and never to analytics (docs/MEASUREMENT.md).
        const src = inp('hidden', 'Source', {});
        form.appendChild(src);
        const ta = el('textarea');
        ta.name = 'Project';
        ta.required = true;
        ta.rows = 5;
        ta.setAttribute('placeholder', f.briefPh);
        field('pf-brief', f.brief, ta, true);
        const btn = el('button', 'btn btn-primary', f.submit);
        btn.type = 'submit';
        btn.setAttribute('data-umami-event', 'project-form');
        form.append(btn, el('p', 'pf-note', f.note));
        const sent = el('div', 'pf-sent');
        sent.setAttribute('role', 'status');
        sent.append(el('h3', null, f.sentTitle), el('p', null, f.sentBody));
        box.append(form, sent);
        const flag = el('script');
        flag.textContent = "if(/[?&]sent=1(&|$)/.test(location.search))document.getElementById('project').classList.add('is-sent')";
        box.appendChild(flag);
        wrap.appendChild(box);
      } else warnings.push('contact: no projectForm copy or no #connect .connect-grid — no project form');
    }
    // /services/: what I build and the industries sit after the price list
    // (the export orders them before it).
    if (pageSpec.key === 'services') {
      const pricing = document.getElementById('pricing');
      const build = document.getElementById('build');
      const domains = document.querySelector('.industries')?.closest('section');
      if (pricing && build && domains) { pricing.after(build); build.after(domains); }
      else warnings.push('services: #pricing, #build or the industries section not found — left in export order');
      // The focused builds under the price cards get a heading of their own.
      const addons = document.querySelector('#pricing .addons-grid');
      if (addons && H2.addonsTitle) {
        const h = document.createElement('h3');
        h.className = 'addons-title';
        h.textContent = H2.addonsTitle;
        addons.before(h);
      } else warnings.push('services: .addons-grid or addonsTitle missing — no heading');
      // "What I build": the glyph tiles (◐ ◧ …) read as placeholder icons.
      const icos = document.querySelectorAll('#build .build-card > .ico');
      if (icos.length) icos.forEach((e) => e.remove());
      else warnings.push('services: no .build-card icons found');
    }
    // The testimonials are recommendations; "Trust signals" was the marketer
    // talking to himself.
    const recsEyebrow = document.querySelector('.tests')?.closest('section')?.querySelector('.eyebrow');
    if (recsEyebrow && H2.recs) {
      const t = [...recsEyebrow.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
      if (t) { t.textContent = H2.recs; humanHits.push('k:recs'); }
    }
    // /work/ is client work: the concept sites leave the smaller-builds list.
    const builds = document.getElementById('builds');
    if (builds) {
      const hostOf = (a) => { try { return new URL(a.getAttribute('href')).host; } catch { return ''; } };
      const concepts = [...builds.querySelectorAll('a.writing-card')].filter((a) => copy.conceptHosts.includes(hostOf(a)));
      if (concepts.length === copy.conceptHosts.length) concepts.forEach((a) => a.remove());
      else warnings.push(`builds: expected ${copy.conceptHosts.length} concept cards, found ${concepts.length} — left as exported`);
    }
    // Project pages: the same plain line the flagship card carries, under the
    // tagline, so the page says what changed before how it was built.
    if (pageSpec.work === 'single') {
      const outcome = (H2.outcomes || {})[pageSpec.flagship.slug];
      const tagline = document.querySelector('#case .case-tagline');
      if (outcome && tagline) {
        const p = document.createElement('p');
        p.className = 'case-outcome';
        p.textContent = outcome;
        tagline.after(p);
      } else warnings.push('case: no outcome line or .case-tagline — none added');
      // A flagship with an engineering write-up links to it, at the end of
      // the case study (the write-up is in English; the label says so).
      const writeUp = copy.insights.find((a) => a.related === pageSpec.flagship.slug);
      const body = document.querySelector('#case .case-body');
      if (writeUp && body) {
        const p = document.createElement('p');
        p.className = 'case-writeup';
        const a = document.createElement('a');
        a.setAttribute('href', `/insights/${writeUp.slug}/`);
        a.textContent = `${writeUp.title} →`;
        p.append(`${labels.writeUp}: `, a);
        body.appendChild(p);
      } else if (writeUp) warnings.push('case: no .case-body for the write-up link');
    }
    // Client testimonials (CLIENT_QUOTES) first, cut from the export's own card
    // so they look the same, without the LinkedIn badge and link: those mark
    // recommendations that are on LinkedIn. The Flutter-developer
    // recommendation goes; it pitched the secondary lane.
    const testsGrid = document.querySelector('.tests');
    if (testsGrid && copy.clientQuotes.length) {
      const cards = [...testsGrid.querySelectorAll(':scope > .test')];
      const whoOf = (c) => (c.querySelector('.who')?.textContent || '').trim();
      const template = cards.find((c) => whoOf(c) !== 'Abdullah Mohamed');
      if (template && template.querySelector('.test-quote') && template.querySelector('.av') && template.querySelector('.role')) {
        cards.filter((c) => whoOf(c) === 'Abdullah Mohamed').forEach((c) => c.remove());
        const first = testsGrid.querySelector(':scope > .test');
        copy.clientQuotes.forEach((q) => {
          const card = template.cloneNode(true);
          card.setAttribute('data-prov', q.provenance);
          card.querySelectorAll('.test-verified, .test-link').forEach((e) => e.remove());
          card.querySelector('.test-quote').textContent = `"${q.quote}"`;
          const av = card.querySelector('.av');
          av.textContent = q.initials;
          av.setAttribute('aria-hidden', 'true');
          card.querySelector('.who').textContent = q.name;
          card.querySelector('.role').textContent = q.role;
          // A quote about a flagship links to its case study: the proof
          // behind the praise is one click away.
          if (q.caseStudy) {
            const a = document.createElement('a');
            a.className = 'test-case';
            a.setAttribute('href', `${localePrefix}work/${q.caseStudy.slug}/`);
            a.textContent = `${q.caseStudy.name} · ${labels.caseStudy} →`;
            card.querySelector('.test-quote').after(a);
          }
          testsGrid.insertBefore(card, first);
        });
        testsGrid.classList.add('tests-many');
      } else warnings.push('testimonials: no card to copy the client quotes from — left as exported');
    }
    // Every testimonial says whose it is (docs/STUDIO-SPEC.md R1): a client
    // project, or a company where Ahmed held a role (CASE_PROVENANCE, found by
    // the company named in the card's role line). assertPageRoles fails the
    // build if a card is left without one.
    if (testsGrid) {
      const companies = Object.keys(copy.provenance);
      testsGrid.querySelectorAll(':scope > .test').forEach((card) => {
        let prov = card.getAttribute('data-prov');
        if (!prov) {
          const role = card.querySelector('.role')?.textContent || '';
          const co = companies.find((c) => role.includes(c));
          prov = co ? copy.provenance[co] : '';
        }
        const quote = card.querySelector('.test-quote');
        if (!prov || !quote || card.querySelector('.test-prov')) return;
        card.setAttribute('data-prov', prov);
        const tag = document.createElement('span');
        tag.className = 'test-prov';
        tag.setAttribute('data-prov', prov);
        tag.textContent = copy.provLabel[prov];
        quote.before(tag);
      });
    }
    // Project pages: the highlight boxes in plain words (IMPACT_PLAIN).
    if (pageSpec.work === 'single') {
      const plain = copy.impact[pageSpec.flagship.slug];
      const cells = [...document.querySelectorAll('#case .case-impact-cell')];
      if (plain && cells.length === plain.length && cells.every((c) => c.querySelector('.v') && c.querySelector('.l'))) {
        cells.forEach((c, i) => { c.querySelector('.v').textContent = plain[i][0]; c.querySelector('.l').textContent = plain[i][1]; });
      } else warnings.push(`case: ${cells.length} highlight boxes, expected ${plain ? plain.length : 'a plain set'} — left as exported`);
    }
    // Project pages: the terminal-style box ("→ Real-time WebSocket live
    // bidding …") restated what the highlights and the Architecture section
    // already say; /work/ hides it in its list, and the case page drops it.
    if (pageSpec.work === 'single') {
      const mock = document.querySelector('#case .case-mock');
      if (mock) mock.remove();
      else warnings.push('case: no terminal-style box found — nothing removed');
    }
    // /services/: the starting price in dirhams too, under each dollar price.
    if (pageSpec.key === 'services') {
      const fmt = new Intl.NumberFormat(copy.priceLocale, { style: 'currency', currency: 'AED', currencyDisplay: 'code', maximumFractionDigits: 0, useGrouping: 'always' });
      const amounts = [...document.querySelectorAll('#pricing .price-grid > .price-card .price-amount')];
      amounts.forEach((a) => {
        const digits = (a.textContent || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[^0-9]/g, '');
        const usd = Number(digits);
        if (!usd) { warnings.push('services: a price card amount has no number — no AED line'); return; }
        const line = document.createElement('div');
        line.className = 'price-aed';
        // A round number reads as a price someone set; 33,050 reads as a
        // currency widget. Nearest 100 under 10,000, nearest 500 above.
        const aed = usd * copy.aedRate;
        const step = aed < 10000 ? 100 : 500;
        line.textContent = `≈ ${fmt.format(Math.round(aed / step) * step)}`;
        a.after(line);
      });
      if (amounts.length !== 3) warnings.push(`services: expected 3 price cards for the AED line, found ${amounts.length}`);
      // Commercial terms (PRICING_TERMS). Each piece is found by position in
      // its card, behind a count check; the two lines that get overwritten
      // (Launchpad’s milestone, Partner’s response time) are also matched by
      // content, so a re-export that reorders a list warns instead of
      // replacing the wrong line.
      const T = copy.pricing;
      const [clinic, launch, partner] = [...document.querySelectorAll('#pricing .price-grid > .price-card')];
      const feats = (card) => (card ? [...card.querySelectorAll('.price-feats > li')] : []);
      const setLi = (li, text) => {
        const tick = li.querySelector('.price-check');
        li.replaceChildren(...(tick ? [tick] : []), document.createTextNode(text));
      };
      const cl = feats(clinic);
      if (cl.length === 6) {
        const li = cl[5].cloneNode(true);
        setLi(li, T.clinicCredit);
        cl[5].after(li);
      } else warnings.push(`services: Clinic has ${cl.length} features, expected 6 — no credit line`);
      const lp = feats(launch);
      if (lp.length === 9 && /[1١]|الأولى/.test(lp[8].textContent)) setLi(lp[8], T.milestone);
      else warnings.push('services: Launchpad milestone line not found — left as exported');
      // "Docs, runbooks and a clean handoff" + "2 weeks post-launch support"
      // become one line that says what the process step says: 30 days of
      // fixes. Matched on the "2" (or "أسبوعان") so a re-export that changes
      // the list warns instead of overwriting the wrong line.
      if (lp.length === 9 && /\b2\b|[٢]|أسبوعان/.test(lp[6].textContent) && T.handover) {
        setLi(lp[5], T.handover);
        lp[6].remove();
      } else warnings.push('services: Launchpad support line not found — left as exported');
      const pt = feats(partner);
      const pNote = partner && partner.querySelector('.price-note');
      const pHead = partner && partner.querySelector('.price-feats-head');
      if (pt.length === 7 && pNote && pHead && /[1١]|واحد/.test(pt[2].textContent)) {
        pNote.textContent = T.partnerNote;
        pHead.textContent = T.partnerHead;
        setLi(pt[2], T.partnerPriority);
      } else warnings.push(`services: Partner card not as expected (${pt.length} features) — left as exported`);
      // Layout for a client, not an engineer (PRICING_TERMS doc): chooser,
      // plain names, four plain bullets, full lists behind a toggle, the
      // focused builds as one line, the free demo after the plans, and the
      // note under the plans as three steps plus one line of terms.
      const grid = document.querySelector('#pricing .price-grid');
      const plans = [clinic, launch, partner];
      const rtlArrow = document.documentElement.dir === 'rtl' ? '←' : '→';
      if (grid && plans.every(Boolean)) {
        const ids = ['plan-review', 'plan-build', 'plan-monthly'];
        const amounts = plans.map((c) => [...(c.querySelector('.price-amount')?.childNodes || [])].map((n) => (n.textContent || '').trim()).filter(Boolean).join(' '));
        plans.forEach((c, i) => {
          c.id = ids[i];
          const name = c.querySelector('.price-name');
          const list = c.querySelector('.price-feats');
          if (!name || !list) { warnings.push(`services: plan ${i + 1} has no name or list — left as exported`); return; }
          const brand = document.createElement('span');
          brand.className = 'price-brand';
          brand.textContent = name.textContent.trim();
          name.before(brand);
          name.textContent = T.plain[i];
          const head = c.querySelector('.price-feats-head');
          const more = document.createElement('details');
          more.className = 'price-more';
          const sum = document.createElement('summary');
          sum.textContent = T.more;
          more.append(sum);
          const key = list.cloneNode(false);
          key.classList.add('price-key');
          const tpl = list.querySelector(':scope > li');
          T.key[i].forEach((t) => {
            const li = tpl.cloneNode(true);
            setLi(li, t);
            key.append(li);
          });
          (head || list).before(key);
          key.after(more);
          if (head) more.append(head);
          more.append(list);
        });
        // FAQ answer and llms.txt read these: plain name first, then the label.
        priceCards.forEach((pc, i) => { if (T.plain[i]) pc.name = `${T.plain[i]} (${pc.name})`; });
        const guide = document.createElement('nav');
        guide.className = 'plan-guide';
        guide.setAttribute('aria-label', T.guideTitle);
        const gt = document.createElement('p');
        gt.className = 'plan-guide-title';
        gt.textContent = T.guideTitle;
        guide.append(gt);
        T.picks.forEach((q, i) => {
          const a = document.createElement('a');
          a.className = 'plan-pick';
          a.href = `#${ids[i]}`;
          const qs = document.createElement('span');
          qs.className = 'plan-pick-q';
          qs.textContent = q;
          const as = document.createElement('span');
          as.className = 'plan-pick-a';
          as.textContent = `${T.plain[i]} · ${amounts[i]} ${rtlArrow}`;
          a.append(qs, as);
          guide.append(a);
        });
        // The free demo band sat above the plans; the chooser takes its place
        // and the band moves below them.
        const demo = grid.previousElementSibling && grid.previousElementSibling.querySelector('a[href="/demo.html"]') ? grid.previousElementSibling : null;
        grid.before(guide);
        const addonsTitle = document.querySelector('#pricing .addons-title');
        const addonsGrid = document.querySelector('#pricing .addons-grid');
        const addons = addonsGrid ? [...addonsGrid.querySelectorAll('.addon-card')] : [];
        let after = grid;
        if (addons.length === T.smallerNames.length) {
          const line = document.createElement('p');
          line.className = 'price-smaller';
          const parts = addons.map((c, i) => `${T.smallerNames[i]} ${(c.querySelector('.addon-price')?.textContent || '').trim()}`);
          line.textContent = `${T.smallerLabel} ${parts.join(' · ')}`;
          grid.after(line);
          after = line;
          addonsTitle?.remove();
          addonsGrid.remove();
        } else warnings.push(`services: ${addons.length} focused builds, expected ${T.smallerNames.length} — left as exported`);
        // How many projects a quarter (CAPACITY), under the plans.
        if (T.capacity) {
          const cap = document.createElement('p');
          cap.className = 'price-smaller price-capacity';
          cap.textContent = T.capacity;
          after.after(cap);
          after = cap;
        }
        if (demo) {
          const title = demo.querySelector('.price-name');
          if (title) title.textContent = T.demoTitle;
          demo.style.marginBottom = '';
          demo.classList.add('price-demo');
          after.after(demo);
        } else warnings.push('services: free demo band not found above the plans — left in place');
      } else warnings.push('services: price grid or plans not found — layout left as exported');
      const foot = document.querySelector('#pricing .price-foot');
      const footNote = foot && foot.querySelector('.price-foot-note');
      if (foot && footNote) {
        const steps = document.createElement('ol');
        steps.className = 'price-steps';
        T.steps.forEach((t) => { const li = document.createElement('li'); li.textContent = t; steps.append(li); });
        footNote.replaceWith(steps);
        const terms = document.createElement('p');
        terms.className = 'price-terms';
        terms.textContent = T.fine;
        foot.after(terms);
      } else warnings.push('services: the note under the plans was not found — terms left out');
    }
    // /about/ is the company page (company-only decision, Nov 2026): the
    // GitHub and Experience sections are retired (RETIRED_SECTIONS); the
    // profile block becomes the studio and its founder (company-copy.mjs).
    // No CV button and no résumé items (the award and teaching cards): the
    // page sells the studio, it does not apply for a job.
    if (pageSpec.key === 'about') {
      const A = copy.company.about;
      const sec = document.getElementById('about');
      const eyebrow = sec && sec.querySelector('.eyebrow');
      const eyebrowText = eyebrow && [...eyebrow.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
      const h = sec && sec.querySelector('.about-h');
      const ps = sec ? [...sec.querySelectorAll('.about-p')] : [];
      const facts = sec ? [...sec.querySelectorAll('.about-fact')] : [];
      if (eyebrowText && h && ps.length === A.p.length && facts.length === A.facts.length && facts.every((f) => f.querySelector('.v') && f.querySelector('.l'))) {
        eyebrowText.textContent = A.eyebrow;
        const em = document.createElement('em');
        em.textContent = A.h1[1];
        h.replaceChildren(A.h1[0], em, A.h1[2]);
        ps.forEach((p, i) => { p.textContent = A.p[i]; });
        facts.forEach((f, i) => { f.querySelector('.v').textContent = A.facts[i][0]; f.querySelector('.l').textContent = A.facts[i][1]; });
      } else warnings.push('about: the profile block (eyebrow, heading, 2 paragraphs, 4 facts) was not found — left as exported');
      document.querySelectorAll('#about .about-award').forEach((e) => (e.closest('.reveal') || e).remove());
      document.querySelectorAll('#about .about-cta a[href$="Ahmed-Farid-CV.pdf"]').forEach((a) => a.remove());
      const portrait = document.querySelector('#about .about-portrait img');
      if (portrait) { portrait.setAttribute('loading', 'eager'); portrait.setAttribute('fetchpriority', 'high'); portrait.setAttribute('alt', A.portraitAlt); }
      else warnings.push('about: portrait image not found — left lazy');
      // Toolbelt: the core stack stays visible; the long tail (60+ items) sits
      // behind a native checkbox + label, so it works without the enhancement
      // script. The label stays visible in both states, so keyboard focus
      // never lands on something hidden.
      const grid = document.querySelector('.toolbelt .toolbelt-grid');
      const groups = grid ? [...grid.children] : [];
      if (groups.length > 1 && copy.human.toolbeltMore) {
        groups.slice(1).forEach((g) => g.classList.add('tb-extra'));
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.id = 'tb-more';
        cb.className = 'tb-more-cb';
        const label = document.createElement('label');
        label.htmlFor = 'tb-more';
        label.className = 'tb-more btn btn-ghost';
        const [more, fewer] = copy.human.toolbeltMore;
        const sMore = document.createElement('span');
        sMore.className = 'tb-more-show';
        sMore.textContent = more;
        const sFewer = document.createElement('span');
        sFewer.className = 'tb-more-hide';
        sFewer.textContent = fewer;
        label.append(sMore, sFewer);
        grid.before(cb);
        grid.after(label);
      } else warnings.push('about: toolbelt groups not found — left fully expanded');
    }
    // Home on a phone: three recommendations, the rest behind a button. A
    // native checkbox + label, so it works without the enhancement script.
    {
      const grid = document.querySelector('.tests.tests-many');
      const cards = grid ? [...grid.querySelectorAll(':scope > .test')] : [];
      if (grid && cards.length > 3) {
        cards.slice(3).forEach((c) => c.classList.add('test-extra'));
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.id = 'tests-more';
        cb.className = 'tests-more-cb';
        const label = document.createElement('label');
        label.setAttribute('for', 'tests-more');
        label.className = 'tests-more btn btn-ghost';
        // Both texts are in the label; CSS shows the one that fits the state,
        // so the focused control never disappears from under the keyboard.
        const [more, fewer] = copy.moreRecs;
        const sMore = document.createElement('span');
        sMore.className = 'tests-more-show';
        sMore.textContent = more;
        const sFewer = document.createElement('span');
        sFewer.className = 'tests-more-hide';
        sFewer.textContent = fewer;
        label.append(sMore, sFewer);
        grid.before(cb);
        grid.after(label);
      }
    }
    // Numbered lists read as a template: "What I do" /01–/04 and the ways to
    // work 01–03. The process steps keep theirs; they are a sequence.
    document.querySelectorAll('.position-list .num, .service-card .service-num').forEach((e) => e.remove());
    // Home: each way to work carries its package name and starting price from
    // /services/ (the cards there were named differently and showed no price).
    // Matched by position: build → the middle card, retainer → the last,
    // advisory → the first, as the export orders the price list. The order is
    // confirmed, not assumed: the build is the recommended card, and it is in
    // the middle; a re-export that moves it gets no package lines and a warning.
    if (pageSpec.key === 'home') {
      const cards = [...document.querySelectorAll('#services .services-grid > .service-card')];
      const titleOf = (c) => (c.querySelector('.service-t')?.textContent || '').trim();
      const toPrice = [1, 2, 0];
      if (priceCards.length === 3 && priceCards.every((p) => p.name && p.amount) && cards.length === 3 &&
          priceCards.findIndex((p) => p.popular) === 1 &&
          cards.every((c, i) => titleOf(c) === copy.serviceOrder[i])) {
        cards.forEach((c, i) => {
          const p = priceCards[toPrice[i]];
          const line = document.createElement('p');
          line.className = 'service-pkg';
          line.textContent = [p.name, p.amount, p.note].filter(Boolean).join(' · ');
          c.querySelector('.service-t').after(line);
        });
      } else warnings.push('services: price cards or the three home cards not found as expected — no package line');
    }
    // /services/: "What's your rate?" answered "it depends" under the prices.
    // The answer now repeats them, read from the cards on the same page.
    if (pageSpec.key === 'services' && H2.rateQ) {
      const item = [...document.querySelectorAll('.faq-item')].find((i) => norm(i.querySelector('.faq-q .text')?.textContent || '') === norm(H2.rateQ));
      const answer = item && item.querySelector('.faq-a');
      if (answer && priceCards.length && priceCards.every((p) => p.name && p.amount)) {
        // French sets a space before the colon and the semicolon; Arabic has
        // its own semicolon.
        const fr = localePrefix === '/fr/';
        const sep = localePrefix === '/ar/' ? '؛ ' : fr ? ' ; ' : '; ';
        const list = priceCards.map((p) => `${p.name}${fr ? ' :' : ':'} ${p.amount}${p.note ? ` (${p.note})` : ''}`).join(sep);
        answer.textContent = `${H2.rateIntro} ${list}. ${H2.rateOutro}`;
        humanHits.push('k:rateQ');
      } else warnings.push(`services: the rate question (${H2.rateQ}) or the price cards not found — answer left as exported`);
    }
    // /services/: "Can you work on an existing codebase?", the first question
    // of a company with a product already in production. Cloned from the rate
    // question (same markup and accordion), so the FAQPage data picks it up.
    if (pageSpec.key === 'services' && H2.existingQ) {
      const tpl = [...document.querySelectorAll('.faq-item')].find((i) => norm(i.querySelector('.faq-q .text')?.textContent || '') === norm(H2.rateQ));
      const q = tpl && tpl.querySelector('.faq-q .text');
      const a = tpl && tpl.querySelector('.faq-a');
      if (q && a) {
        const item = tpl.cloneNode(true);
        item.setAttribute('data-open', 'false');
        item.querySelector('.faq-q .text').textContent = H2.existingQ;
        const ans = item.querySelector('.faq-a');
        ans.textContent = H2.existingA;
        ans.removeAttribute('id');
        tpl.before(item);
        humanHits.push('k:existingQ');
      } else warnings.push('services: no FAQ item to clone for the existing-codebase question');
    }
    // /services/: "How do you handle our code and data?", asked by any
    // company before it grants repo or cloud access. Same clone, placed after
    // the existing-codebase question.
    if (pageSpec.key === 'services' && H2.dataQ) {
      const tpl = [...document.querySelectorAll('.faq-item')].find((i) => norm(i.querySelector('.faq-q .text')?.textContent || '') === norm(H2.rateQ));
      if (tpl && tpl.querySelector('.faq-q .text') && tpl.querySelector('.faq-a')) {
        const item = tpl.cloneNode(true);
        item.setAttribute('data-open', 'false');
        item.querySelector('.faq-q .text').textContent = H2.dataQ;
        const ans = item.querySelector('.faq-a');
        ans.textContent = H2.dataA;
        ans.removeAttribute('id');
        tpl.before(item);
        humanHits.push('k:dataQ');
      } else warnings.push('services: no FAQ item to clone for the code-and-data question');
    }

    // Nav and footer links point at sections that may not be on this page.
    // One that is here stays an in-page link; one that lives on another page
    // becomes a link to that page, so nothing resolves to a dead anchor. An id
    // nobody owns is left alone for the dead-anchor gate to fail on.
    if (pageSpec.anchors === 'resolve') {
      document.querySelectorAll('a[href^="#"]').forEach((a) => {
        const id = a.getAttribute('href').slice(1);
        if (id && document.getElementById(id)) return;
        if (id === 'top') { a.setAttribute('href', localePrefix); return; }
        if (!id) return;
        const owner = Object.prototype.hasOwnProperty.call(links.owner, id) ? links.owner[id] : undefined;
        const ownerPath = owner ? links.paths[owner] : undefined;
        if (ownerPath != null) a.setAttribute('href', `${localePrefix}${ownerPath}#${id}`);
      });
    }

    if (pageSpec.renumber) {
      // Section numbers are displayed. After the cut they would read 13, 14,
      // 15 on a page whose first section is the first thing on it.
      let n = 0;
      document.querySelectorAll('section .eyebrow').forEach((eb) => {
        if (!/·\s*[0-9٠-٩]{2}\s*$/.test(eb.textContent || '')) return;
        n += 1;
        const ar = /[٠-٩]/.test(eb.textContent);
        const num = String(n).padStart(2, '0');
        const shown = ar ? num.replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]) : num;
        eb.textContent = (eb.textContent || '').replace(/·\s*[0-9٠-٩]{2}\s*$/, '· ' + shown);
      });
    }

    if (pageSpec.sortWriting) {
      // ── Writing: engineering topics before career notes ───────────────
      // Stable sort by category rank; unknown categories keep their order at
      // the end. Every card still links to the same LinkedIn activity feed —
      // per-post URLs are not invented here.
      const grid = document.querySelector('#writing .writing-grid');
      if (grid) {
        const cards = [...grid.querySelectorAll(':scope > .writing-card')];
        const rank = (c) => {
          const cat = (c.querySelector('.writing-card-cat')?.textContent || '').trim();
          const i = layout.writingRank.indexOf(cat);
          return i < 0 ? layout.writingRank.length : i;
        };
        const unknown = cards.filter((c) => rank(c) === layout.writingRank.length);
        if (unknown.length) warnings.push(`writing: ${unknown.length} card(s) with an unranked category`);
        cards.map((c, i) => ({ c, i, r: rank(c) }))
          .sort((x, y) => x.r - y.r || x.i - y.i)
          .forEach(({ c }) => grid.appendChild(c));
      } else {
        warnings.push('writing: #writing .writing-grid not found');
      }
    }

    if (pageSpec.foldCases) {
      // ── Case studies: progressive disclosure ───────────────────────────
      // The five flagship cases stay fully open. The others keep their
      // header, screenshot, Impact and tech notes visible, and fold Problem +
      // Approach into a native <details>: indexed by search engines, opened
      // by find-in-page, keyboard-accessible, no JS required.
      const cases = [...document.querySelectorAll('article.case')].filter((c) => {
        const name = (c.querySelector('.case-name')?.textContent || '').trim();
        return !layout.flagship.includes(name);
      });
      if (cases.length !== layout.expectedCollapsed) {
        warnings.push(`cases: expected ${layout.expectedCollapsed} non-flagship cases, found ${cases.length} — disclosure skipped`);
      } else {
        cases.forEach((c) => {
          const body = c.querySelector('.case-body');
          const problem = body && body.querySelector(':scope > .case-block.problem');
          if (!problem) { warnings.push('cases: a case has no Problem block'); return; }
          const moved = [];
          for (let n = problem; n; n = n.nextElementSibling) {
            if (n.querySelector('.case-impact') || n.classList.contains('case-mock')) break;
            moved.push(n);
          }
          const labels = moved
            .map((n) => (n.querySelector(':scope > .lbl')?.textContent || '').trim())
            .filter(Boolean).slice(0, 2);
          const details = document.createElement('details');
          details.className = 'case-more';
          const summary = document.createElement('summary');
          summary.className = 'case-more-summary';
          const text = document.createElement('span');
          text.textContent = labels.join(' · ');
          const chev = document.createElement('span');
          chev.className = 'case-more-chev';
          chev.setAttribute('aria-hidden', 'true');
          chev.textContent = '↓';
          summary.append(text, chev);
          const inner = document.createElement('div');
          inner.className = 'case-more-inner';
          body.insertBefore(details, problem);
          moved.forEach((n) => {
            if (n.classList.contains('reveal')) n.classList.add('in');
            n.classList.remove('reveal');
            inner.appendChild(n);
          });
          details.append(summary, inner);
          // A long list after the impact strip (the RevealSite pharmacy
          // fleet, each app with its store links) folds in too: /work/ shows
          // these cases as compact cards.
          body.querySelectorAll(':scope > .case-block').forEach((b) => {
            if (b.querySelector('[class^="fleet-"]')) {
              if (b.classList.contains('reveal')) b.classList.add('in');
              b.classList.remove('reveal');
              inner.appendChild(b);
            }
          });
        });
      }
    }

    // Language links keep the visitor on the page they are reading: on a
    // page under a suffix (/services/) each language goes to that language's
    // same page. The drawer links are baked into the snapshot; the runtime
    // menu is fixed up by the vanilla layer (it is built after the snapshot
    // by the export's script).
    if (pageSpec.suffix) {
      document.querySelectorAll('a.dl-lang[hreflang]').forEach((a) => {
        const code = a.getAttribute('hreflang');
        if (localeCodes.includes(code)) a.setAttribute('href', (code === 'en' ? '/' : `/${code}/`) + pageSpec.suffix);
      });
    }

    // On client pages the contact block leads with the project path (call,
    // WhatsApp, brief); the hiring path is then dropped below, and stays
    // (first) on /about/ only.
    if (pageSpec.contactFirst === 'project') {
      const paths = document.querySelectorAll('#contact .contact-paths > .contact-path');
      if (paths.length === 2) paths[0].parentNode.insertBefore(paths[1], paths[0]);
      else warnings.push(`${pageSpec.key}: expected 2 contact paths, found ${paths.length}`);
      // The questions a buyer asks before booking — response time, NDA, IP,
      // who invoices, capacity — answered under the project path.
      const projectPath = [...document.querySelectorAll('#contact .contact-path')].find((p) => p.querySelector('a[href*="calendly.com"]'));
      if (projectPath) {
        const ul = document.createElement('ul');
        ul.className = 'contact-terms';
        copy.home.terms.forEach((t) => { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
        projectPath.after(ul);
      } else warnings.push(`${pageSpec.key}: no scoping-call path found for the terms row`);
    }

    // The hiring path (CV, "contact me about a senior role") belongs to
    // /about/ (first) and /contact/ (second, `hiring`). Every other page is a
    // client page: its closing block keeps the
    // project path only, and drops the opening question's "or hiring a senior
    // engineer?" half by dropping that question.
    if (pageSpec.contactFirst !== 'hire' && !pageSpec.hiring) {
      const paths = [...document.querySelectorAll('#contact .contact-paths > .contact-path')];
      const hire = paths.filter((p) => !p.querySelector('a[href*="calendly.com"]'));
      if (paths.length === 2 && hire.length === 1) hire[0].remove();
      else warnings.push(`${pageSpec.key}: expected one project and one hiring path in #contact, found ${paths.length} — left as exported`);
      const sub = document.querySelector('#contact .cta-inner > div > p');
      const text = sub ? norm(sub.textContent || '') : '';
      if (sub && H2.hireAsk && text.startsWith(norm(H2.hireAsk))) {
        sub.textContent = text.slice(norm(H2.hireAsk).length).trim();
        humanHits.push('k:hireAsk');
      } else warnings.push(`${pageSpec.key}: the closing question (${H2.hireAsk}) was not found at the start of #contact's line — left as exported`);
    }

    // Right-to-left pages read arrows the other way: "→" after an Arabic label
    // points back at the text. Only text with Arabic in it, or an arrow on its
    // own (a list bullet), is turned, so a Latin run keeps its own direction.
    if (localePrefix === '/ar/') {
      const walker = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeValue.includes('→') && (/[\u0600-\u06FF]/.test(n.nodeValue) || n.nodeValue.trim() === '→')) n.nodeValue = n.nodeValue.replace(/→/g, '←');
      }
    }

    // ── Accessibility structure ─────────────────────────────────────────
    // Done here, before the snapshot, so it is in the static HTML rather than
    // depending on the enhancement JS having run.
    //
    // A <main> around everything between the nav and the footer: the landmark
    // a screen reader jumps to, and the target of the skip link. Every section
    // is a direct child of #root and no rule targets `main` or `#root >`, so
    // re-parenting them changes nothing visually.
    const root = document.getElementById('root');
    const navEl = root && root.querySelector(':scope > nav');
    const footEl = root && root.querySelector(':scope > footer');
    if (navEl && footEl && !document.getElementById('main')) {
      const main = document.createElement('main');
      main.id = 'main';
      main.tabIndex = -1;   // so the skip link moves focus, not just scroll
      root.insertBefore(main, navEl.nextSibling);
      while (main.nextSibling && main.nextSibling !== footEl) main.appendChild(main.nextSibling);
    }

    // A page cut from the home render has lost the hero — its <h1> — and
    // would open on an <h2>. Promote the first section title. Its look is
    // carried by `.section-title` (and `.section-title em`), not by the tag,
    // so the swap is invisible.
    if (pageSpec.promoteH1 && !document.querySelector('h1')) {
      const first = document.querySelector('#main h2');
      if (first) {
        const h1 = document.createElement('h1');
        for (const a of first.attributes) h1.setAttribute(a.name, a.value);
        while (first.firstChild) h1.appendChild(first.firstChild);
        first.replaceWith(h1);
      }
    }

    // Studio voice (studio-voice.mjs): the last copy pass, so it sees each
    // line in its final form whichever layer wrote it. Whole text nodes by
    // default; a 'part' row replaces inside a longer one.
    if (copy.voice.length) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const tag = n.parentElement && n.parentElement.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE') continue;
        for (const [from, to, mode] of copy.voice) {
          if (mode === 'part' ? n.nodeValue.includes(from) : n.nodeValue.trim() === from) {
            n.nodeValue = mode === 'part' ? n.nodeValue.split(from).join(to) : n.nodeValue.replace(from, to);
            humanHits.push(`v:${from}`);
          }
        }
      }
    }

    // Company copy (company-copy.mjs): after the studio voice, the very last
    // copy pass. It sets elements, not exact sentences, so a reworded export
    // cannot bring the personal version back; an element a page should carry
    // and does not is a warning for that page.
    {
      const C = copy.company;
      const missing = (what) => warnings.push(`company copy: ${what} not found — left as exported`);
      const setText = (sel, text) => { const e = document.querySelector(sel); if (e) e.textContent = text; else missing(sel); };
      const head = (id, h2, sub) => {
        const sec = document.getElementById(id);
        const hd = sec && sec.querySelector('.section-head');
        if (!hd) return missing(`#${id} .section-head`);
        const t = hd.querySelector('.section-title');
        const p = hd.querySelector('.section-sub');
        if (h2) { if (t) t.textContent = h2; else missing(`#${id} .section-title`); }
        if (sub) { if (p) p.textContent = sub; else missing(`#${id} .section-sub`); }
      };
      const eyebrowOf = (id, text) => {
        const e = document.querySelector(`#${id} .section-head .eyebrow`);
        const n = e && [...e.childNodes].find((x) => x.nodeType === 3 && x.textContent.trim());
        if (n) n.textContent = text; else missing(`#${id} eyebrow`);
      };
      const replaceIn = (root, from, to) => {
        let hit = false;
        const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) {
          if (n.nodeValue.includes(from)) { n.nodeValue = n.nodeValue.split(from).join(to); hit = true; }
        }
        return hit;
      };
      const has = (id) => pageSpec.sections.includes(id) && document.getElementById(id);
      document.querySelectorAll('.nav-mobile-cta').forEach((e) => { e.textContent = C.navCta; });
      if (pageSpec.key === 'home') {
        const h1 = document.querySelector('.hero-h1');
        if (h1) h1.innerHTML = C.heroH1; else missing('.hero-h1');
        setText('.hero-person span', C.hi);
        setText('.hero-proof', C.proof);
        const stats = [...document.querySelectorAll('.hero-stats .hero-stat')];
        const countries = stats.find((st) => /17|١٧/.test(st.querySelector('.num')?.textContent || ''));
        const lbl = countries && countries.querySelector('.lbl');
        if (lbl) lbl.textContent = C.countriesLabel; else missing('.hero-stat 17+ label');
      }
      if (has('work')) head('work', C.work.h2, C.work.sub);
      if (has('testimonials')) head('testimonials', C.tests.h2, C.tests.sub);
      if (has('products')) {
        head('products', C.products.h2, C.products.sub);
        if (C.products.eyebrow) eyebrowOf('products', C.products.eyebrow);
      }
      if (has('builds')) head('builds', null, C.builds.sub);
      if (has('brands')) head('brands', C.brands.h2, C.brands.sub);
      if (has('regions')) head('regions', C.regions.h2);
      if (has('connect')) {
        head('connect', C.contactTitle);
        document.querySelectorAll('#connect .connect-meta').forEach((m) => {
          const name = (m.querySelector('.connect-name')?.textContent || '').trim();
          const d = m.querySelector('.connect-desc');
          if (d && C.connect[name]) d.textContent = C.connect[name];
        });
      }
      if (pageSpec.key === 'about') {
        eyebrowOf('depth', C.depth.eyebrow);
        head('depth', C.depth.h2, C.depth.sub);
        setText('.toolbelt-head p', C.depth.toolbelt);
        eyebrowOf('arch', C.arch.eyebrow);
        const at = document.querySelector('#arch .section-title');
        if (at) {
          const em = document.createElement('em');
          em.textContent = C.arch.h2[1];
          at.replaceChildren(C.arch.h2[0], em);
        } else missing('#arch .section-title');
        head('arch', null, C.arch.sub);
        const arch = document.getElementById('arch');
        for (const [from, to] of C.archParts) if (!arch || !replaceIn(arch, from, to)) missing(`#arch "${from}"`);
        eyebrowOf('why', C.why.eyebrow);
        head('why', C.why.h2, C.why.sub);
        const them = document.querySelectorAll('#why .l.them');
        const us = document.querySelectorAll('#why .l.me');
        const vs = [...document.querySelectorAll('#why .v:not(.them)')];
        if (them.length && us.length === them.length && vs.length === us.length) {
          them.forEach((e) => { e.textContent = C.why.them; });
          us.forEach((e) => { e.textContent = C.why.us; });
          vs[1].textContent = C.why.v2;
        } else missing('#why comparison cells');
      }
    }

    // Explain the offer in the buyer’s situation before naming the package.
    // Run after company/studio copy and package lines, keeping prices, demo,
    // case provenance and delivery commitments unchanged in every locale.
    {
      const B = copy.buyer;
      const set = (selector, text) => {
        const element = document.querySelector(selector);
        if (element) element.textContent = text;
        else warnings.push(`buyer copy: ${selector} not found`);
      };
      const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
      const arrow = document.documentElement.dir === 'rtl' ? '←' : '→';
      // Plan ids in the order of the /services/ cards, which is also the
      // order of the plain names in PRICING_TERMS (copy.pricing.plain).
      const PLANS = ['review', 'build', 'monthly'];
      const contactFor = (plan) => `${localePrefix}contact/?plan=${plan}#project`;
      if (pageSpec.key === 'home') {
        const title = document.querySelector('#top .hero-h1');
        if (title) { title.innerHTML = B.hero; title.classList.add('buyer-hero'); }
        else warnings.push('buyer copy: home hero title not found');
        set('#top .hero-sub', B.sub);
        set('#services .section-title', B.servicesTitle);
        set('#services .section-sub', B.servicesSub);
        // Each card is matched to its plan by the price it shows, so a
        // re-export that reorders the cards cannot send a visitor to the
        // wrong plan. B.services is in build / monthly / review order.
        const byPrice = [['1200', 'review'], ['9000', 'build'], ['3500', 'monthly']];
        const digits = (t) => (t || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
        const cards = [...document.querySelectorAll('#services .services-grid > .service-card')];
        if (cards.length !== B.services.length) throw new Error('Buyer copy: expected three home service cards');
        cards.forEach((card) => {
          const heading = card.querySelector('.service-t');
          const description = card.querySelector('.service-p');
          const link = card.querySelector('a.service-link');
          const plan = (byPrice.find(([p]) => digits(card.querySelector('.service-pkg')?.textContent).includes(p)) || [])[1];
          if (!heading || !description || !link || !plan) throw new Error('Buyer copy: home service card without a heading, text, link or recognised price');
          const s = B.services[['build', 'monthly', 'review'].indexOf(plan)];
          heading.textContent = s[0];
          description.textContent = s[1];
          link.textContent = s[2];
          link.setAttribute('href', `${localePrefix}services/#plan-${plan}`);
        });
      }
      if (pageSpec.key === 'home' || pageSpec.key === 'work') set('#work .section-sub', B.work);
      if (pageSpec.sections.includes('contact')) {
        set('#contact.cta h2, #contact.cta h1', B.contactTitle);
        set('#contact .cta-inner > div > p', B.contactSub);
      }
      // /services/: the chooser names the same three situations as the home
      // cards; each plan says who it suits and where its scope ends, using
      // only terms the card already states; its button opens the project
      // form with that plan chosen; and the delivery terms a buyer checks
      // before committing sit right under the prices (STUDIO-SPEC 1.2/1.3).
      if (pageSpec.key === 'services') {
        document.querySelectorAll('#pricing .plan-guide .plan-pick-q').forEach((q, i) => { if (B.picks[i]) q.textContent = B.picks[i]; });
        PLANS.forEach((plan, i) => {
          const card = document.getElementById(`plan-${plan}`);
          const tag = card && card.querySelector('.price-tag');
          const key = card && card.querySelector('.price-key');
          const cta = card && card.querySelector('a.price-cta');
          if (!tag || !key || !cta) { warnings.push(`buyer copy: #plan-${plan} has no tagline, key list or button — fit, scope and form link left out`); return; }
          const line = (cls, label, text) => { const p = el('p', cls); p.append(el('span', 'price-fit-l', label), document.createTextNode(text)); return p; };
          tag.after(line('price-fit', B.fitLabel, B.fit[i]));
          key.after(line('price-fit price-limit', B.limitLabel, B.limit[i]));
          cta.setAttribute('href', contactFor(plan));
        });
        const terms = document.querySelector('#pricing .price-terms');
        if (terms) {
          const box = el('div', 'assure');
          box.id = 'terms';
          box.append(el('h2', 'assure-title', B.assure.title), el('p', 'assure-sub', B.assure.sub));
          const dl = el('dl', 'assure-list');
          for (const [term, text] of B.assure.items) { const row = el('div'); row.append(el('dt', null, term), el('dd', null, text)); dl.append(row); }
          box.append(dl);
          terms.after(box);
        } else warnings.push('buyer copy: /services/ price terms not found — "before you commit" left out');
      }
      // Case studies, in the order a buyer reads them: the business problem
      // and who uses the product, the live product, what was built and what
      // it does, then the engineering. The role line keeps saying whether it
      // was a client project or a role Ahmed held (STUDIO-SPEC R1, item 7),
      // in the third person. It ends with the next step for the same kind
      // of project (CASE_SERVICE), and the form opens with that plan chosen.
      if (pageSpec.work === 'single') {
        const C = B.case;
        const slug = pageSpec.flagship.slug;
        const plan = copy.caseService[slug];
        const body = document.querySelector('#case .case-body');
        const shot = body && body.querySelector(':scope > .case-shot');
        const blocks = body ? [...body.querySelectorAll(':scope > .case-block')] : [];
        const approach = blocks.find((b) => !b.querySelector('.case-impact'));
        const impact = blocks.find((b) => b.querySelector('.case-impact'));
        const dd = body ? [...body.querySelectorAll('.deepdive-inner > .dd-block')] : [];
        const problemP = dd[0] && dd[0].querySelector(':scope > p');
        const role = body && body.querySelector('.deepdive-inner > .dd-role .lbl');
        const prov = document.querySelector('#case .case-prov')?.getAttribute('data-prov');
        if (shot && approach && impact && dd.length === 4 && problemP && role && C.usersBy[slug] && ['client', 'employment'].includes(prov)) {
          const lead = (label, text) => { const b = el('div', 'case-block case-lead'); b.append(el('span', 'lbl', label), el('p', null, text)); return b; };
          shot.before(lead(C.problem, problemP.textContent.trim()), lead(C.users, C.usersBy[slug]));
          dd[0].remove();
          approach.querySelector('.lbl').textContent = C.built;
          impact.querySelector('.lbl').textContent = C.does;
          role.textContent = C.role[prov];
          const svcText = copy.human.caseService && copy.human.caseService[plan];
          const next = el('div', 'case-next');
          const go = el('a', 'btn btn-primary', `${C.nextCta} ${arrow}`);
          go.setAttribute('href', contactFor(plan));
          next.append(el('p', null, C.next), go);
          if (svcText) {
            const svc = el('a', 'case-service', `${svcText} ${arrow}`);
            svc.setAttribute('href', `${localePrefix}services/#plan-${plan}`);
            next.append(svc);
          }
          body.append(next);
        } else warnings.push(`buyer copy: case ${slug} is not laid out as expected (problem, approach, impact, deep dive, role, provenance) — left in the export’s order`);
      }
      if (pageSpec.key === 'contact') {
        set('#connect .section-title', B.contactTitle);
        set('.pf-sub', B.formSub);
        // The closing block repeated the h1 word for word; on this page it
        // offers the call instead.
        set('#contact.cta h2, #contact.cta h1', B.talk.title);
        set('#contact .cta-inner > div > p', B.talk.sub);
        // Discovery-led form: who uses it, what happens today and what should
        // change, whether a product exists, any deadline or constraint. Only
        // name, email and the main question stay required; FormSubmit, the
        // honeypot, _next and the submit event are untouched.
        const F = B.form;
        const P = copy.human.projectForm;
        const form = document.querySelector('#project form');
        const wrapOf = (id) => document.getElementById(id)?.closest('.pf-field');
        const btn = form && form.querySelector('button[type="submit"]');
        const [briefW, companyW, needW] = ['pf-brief', 'pf-company', 'pf-need'].map(wrapOf);
        if (form && btn && briefW && companyW && needW && P) {
          const label = (w, text, optional) => {
            const l = w.querySelector('label');
            l.replaceChildren(document.createTextNode(text));
            if (optional) l.append(' ', el('span', 'opt', `(${P.optional})`));
          };
          const newField = (id, name, text, input, full) => {
            const w = el('div', full ? 'pf-field full' : 'pf-field');
            const l = el('label');
            l.htmlFor = id;
            w.append(l, input);
            input.id = id;
            input.name = name;
            label(w, text, true);
            return w;
          };
          const text = (ph) => { const i = el('input'); i.type = 'text'; if (ph) i.setAttribute('placeholder', ph); return i; };
          const whoW = newField('pf-who', 'Who will use it', F.who, text(F.whoPh), true);
          const existing = el('select');
          for (const [v, t] of [['', P.choose], ...F.existingOpts.map((o) => [o, o])]) { const o = el('option', null, t); o.value = v; existing.append(o); }
          const existingW = newField('pf-existing', 'Existing product', F.existing, existing, false);
          const deadlineW = newField('pf-deadline', 'Deadline or constraint', F.deadline, text(F.deadlinePh), false);
          label(briefW, F.brief, false);
          document.getElementById('pf-brief').setAttribute('placeholder', F.briefPh);
          label(companyW, F.company, true);
          companyW.classList.remove('full');
          needW.classList.remove('full');
          for (const w of [whoW, briefW, existingW, companyW, deadlineW, needW]) btn.before(w);
          const after = el('div', 'pf-next');
          const ol = el('ol');
          F.next.forEach((t) => ol.append(el('li', null, t)));
          after.append(el('p', 'pf-next-t', F.nextTitle), ol);
          (form.querySelector('.pf-note') || btn).after(after);
          // ?plan=review|build|monthly (the /services/ and case-study buttons)
          // chooses that plan in the optional "closest service" select.
          const names = Object.fromEntries(PLANS.map((p, i) => [p, copy.pricing.plain[i]]));
          const pick = el('script');
          pick.textContent = `(function(){var m=/[?&]plan=(review|build|monthly)(&|$)/.exec(location.search),s=document.getElementById('pf-need'),v=${JSON.stringify(names)};if(m&&s)s.value=v[m[1]]})()`;
          form.after(pick);
        } else warnings.push('buyer copy: /contact/ project form not as expected — discovery fields left out');
      }
    }

    // Analytics (docs/MEASUREMENT.md). The offer buttons all point at
    // #contact, which no CLICK_EVENTS pattern matches, so they counted
    // nothing; each now says which plan it was for. Booking links say where
    // they sit, which the attribution script also passes to Calendly. The
    // event name is set here with its property because tagClicks skips any
    // tag that already carries a data-umami-event attribute.
    const PLAN_BY_PRICE = [['1200', 'review'], ['9000', 'build'], ['3500', 'monthly']];
    const digitsOf = (t) => (t || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
    // `where` says which page the plan click came from (home cards, the
    // /services/ price cards, a case study), so plan interest can be split
    // by the page that produced it.
    const planCta = (a, plan, where) => { a.setAttribute('data-umami-event', 'plan'); a.setAttribute('data-umami-event-plan', plan); a.setAttribute('data-umami-event-where', where); };
    document.querySelectorAll('#services .service-card').forEach((card) => {
      const a = card.querySelector('a.service-link');
      const hit = PLAN_BY_PRICE.find(([p]) => digitsOf(card.querySelector('.service-pkg')?.textContent).includes(p));
      if (a && hit) planCta(a, hit[1], 'home');
      else warnings.push('home: a service card has no recognised price or service link — its click is not tagged');
    });
    if (pageSpec.key === 'services') {
      for (const plan of ['review', 'build', 'monthly']) {
        const a = document.querySelector(`#plan-${plan} a.price-cta`);
        if (a) planCta(a, plan, 'services');
        else warnings.push(`services: #plan-${plan} has no .price-cta — its click is not tagged`);
      }
    }
    // Case studies: the button to the form is plan interest; the links to the
    // plan's description stay `services` clicks, now with the plan and page.
    if (pageSpec.work === 'single') {
      const plan = copy.caseService[pageSpec.flagship.slug];
      document.querySelectorAll('#case .case-next a.btn').forEach((a) => planCta(a, plan, 'case'));
      document.querySelectorAll('#case a.case-service').forEach((a) => {
        a.setAttribute('data-umami-event', 'services');
        a.setAttribute('data-umami-event-plan', plan);
        a.setAttribute('data-umami-event-where', 'case');
      });
    }
    document.querySelectorAll('a[href*="calendly.com"]').forEach((a) => {
      const where = a.closest('.case-cta') ? 'case'
        : a.closest('.nav, .nav-mobile') || a.matches('.nav-cta, .nav-mobile-avail') ? 'nav'
        : a.closest('#top') ? 'hero'
        : a.closest('#pricing') ? 'pricing'
        : a.closest('#contact') ? 'contact'
        : a.closest('#connect') ? 'connect'
        : 'other';
      a.setAttribute('data-umami-event', 'book-call');
      a.setAttribute('data-umami-event-where', where);
    });

    // The FAQ accordion toggled a data attribute nothing but CSS could see, so
    // a screen reader announced every question as a plain button with no state.
    document.querySelectorAll('.faq-item').forEach((item, i) => {
      const q = item.querySelector('.faq-q');
      const a = item.querySelector('.faq-a');
      if (!q || !a) return;
      if (!a.id) a.id = `faq-a-${i + 1}`;
      q.setAttribute('aria-controls', a.id);
      q.setAttribute('aria-expanded', item.getAttribute('data-open') === 'true' ? 'true' : 'false');
    });

    // Extract FAQ Q&A from the rendered DOM (per locale) so the Node side can
    // emit FAQPage structured data — rich results in Google and clean,
    // quotable Q&A for AI assistants. Grounded in the page's real content.
    const faq = [...document.querySelectorAll('.faq-item')]
      .map((item) => ({
        q: (item.querySelector('.faq-q .text') || item.querySelector('.faq-q'))?.textContent?.trim() || '',
        a: (item.querySelector('.faq-a')?.textContent || '').trim(),
      }))
      .filter((x) => x.q && x.a);

    return {
      faq, warnings, keptKeys, project, humanHits,
      priceCards: pageSpec.key === 'services' ? priceCards : null,
      caseNames: [...document.querySelectorAll('article.case .case-name')].map((e) => (e.textContent || '').trim()),
      body: document.getElementById('root').innerHTML,
    };
  }, spec, locales.map((l) => l.lang), FAQ_BUYER_KEYS[lang] || FAQ_BUYER_KEYS.en, prefix, PAGE_LAYOUT, SECTION_KEYS,
    { owner: LINK_OWNER, paths: Object.fromEntries(PAGE_SPECS.map((s) => [s.key, s.suffix])) },
    NAV[lang],
    { packagedAbove: PACKAGED_ABOVE[lang] || PACKAGED_ABOVE.en, serviceOrder: HOME_SERVICE_ORDER[lang] || HOME_SERVICE_ORDER.en, home: HOME_COPY[lang] || HOME_COPY.en, human: HUMAN_COPY[lang] || HUMAN_COPY.en, buyer: BUYER_COPY[lang] || BUYER_COPY.en, conceptHosts: CONCEPT_HOSTS, insights: INSIGHTS.map(({ slug, title, related }) => ({ slug, title, related })), caseShots: CASE_SHOTS, studio: STUDIO.suffix, foot: { name: STUDIO.name, founded: STUDIO.since, ...(STUDIO_FOOT[lang] || STUDIO_FOOT.en) }, voice: STUDIO_VOICE[lang] || [], company: COMPANY[lang] || COMPANY.en, caseService: CASE_SERVICE, provenance: CASE_PROVENANCE, provLabel: PROVENANCE_LABEL[lang] || PROVENANCE_LABEL.en, formAction: `https://formsubmit.co/${CONTACT.email}`, siteUrl: SITE_URL, impact: IMPACT_PLAIN[lang] || IMPACT_PLAIN.en, aedRate: AED_PER_USD, priceLocale: PRICE_LOCALE[lang] || 'en-AE', pricing: PRICING_TERMS[lang] || PRICING_TERMS.en, moreRecs: MORE_RECS[lang] || MORE_RECS.en,
      clientQuotes: CLIENT_QUOTES.map((q) => ({ provenance: q.provenance, name: q.name[lang] || q.name.en, initials: q.initials[lang] || q.initials.en, role: q.role[lang] || q.role.en, quote: q.quote[lang] || q.quote.en,
        caseStudy: q.caseStudy ? { slug: q.caseStudy, name: FLAGSHIP.find((f) => f.slug === q.caseStudy).name } : null })) }));

  // Layout passes are best-effort: a re-export that renames a class leaves the
  // page as the export drew it, which is valid, so warn rather than fail.
  for (const w of snap.warnings || []) console.warn(`  [${lang}/${spec.key}] ⚠ ${w}`);
  const hits = HUMAN_HITS.get(lang) || new Set();
  for (const h of snap.humanHits || []) hits.add(h);
  HUMAN_HITS.set(lang, hits);
  return snap;
}

// JSON-LD goes inside a <script>, where a "<" in any string (an FAQ answer, a
// case name) could close the tag early. Every block is serialised through here.
const ldJson = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');

// A project page's title and description, from the case study's own text and
// nothing else. Title leads with what was built (the tagline up to its first
// dash or colon), because that is what a buyer searches; when that runs past
// the head limit it falls back to the name and the first two stack chips.
// Google appends the site name itself. Description: the tagline, then as many
// tech chips as fit.
const PROJECT_DESCRIPTION_MAX = 165;
function projectSeo(project, lang) {
  const { name, tagline, chips } = project;
  // The tagline is all the page's title and description are made from. Without
  // one they would be the bare name: refuse rather than publish that.
  if (!tagline) {
    throw Object.assign(new Error(`[build] [${lang}] ${name}: the case has no .case-tagline, so its page has no title or description to build.`), { fatal: true });
  }
  // The title keeps the tagline's first clause: up to a dash, a colon, a
  // comma, or the word that starts the second half ("with", "where", and
  // their de/es/fr counterparts).
  const cut = tagline.search(/ — | – | ?: |, |، | with | where | mit | con | donde | avec | où /);
  const clause = (cut > 0 ? tagline.slice(0, cut) : tagline).replace(/\.$/, '').trim();
  const label = NAV[lang].caseStudy;
  let title = `${clause} — ${label}: ${name}`;
  if (title.length > HEAD_LIMITS.title) title = [`${label}: ${name}`, chips.slice(0, 2).join(', ')].filter(Boolean).join(' — ');
  let description;
  if (tagline.length > PROJECT_DESCRIPTION_MAX) {
    const head = tagline.slice(0, PROJECT_DESCRIPTION_MAX - 1);
    description = head.slice(0, head.lastIndexOf(' ')).replace(/[\s,.;:—–-]+$/, '') + '…';
  } else {
    const keep = [...chips];
    const joined = () => (keep.length ? `${tagline} ${keep.join(' · ')}` : tagline);
    while (keep.length && joined().length > PROJECT_DESCRIPTION_MAX) keep.pop();
    description = joined();
  }
  return { title, description };
}

// ── One shared stylesheet ──────────────────────────────────────────────────
// Every page carried the same ~117 KB of CSS inline, so each page view
// downloaded it again. The page’s own style blocks (everything but the small
// <noscript> fallback) move to one content-hashed file in /assets/, written
// once and cached across pages and locales. The blocks sit next to each other
// in the head, so joining them keeps the cascade order.
const SITE_CSS_MIN = 4096;
async function externalizeCss(html) {
  const { createHash } = await import('node:crypto');
  const blocks = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].filter((m) => m[1].length >= SITE_CSS_MIN);
  if (!blocks.length) throw Object.assign(new Error('[build] no page stylesheet found to move to /assets/'), { fatal: true });
  const css = blocks.map((m) => m[1]).join('');
  const file = `/assets/site-${createHash('sha1').update(css).digest('hex').slice(0, 12)}.css`;
  const disk = path.join(DIST, file.slice(1));
  if (!existsSync(disk)) await writeFile(disk, css, 'utf8');
  // The fonts are declared inside that file, so the browser would find them
  // only after downloading it. Preload the two used above the fold on every
  // page: the Latin subsets of Geist (text) and JetBrains Mono (nav, labels).
  const preload = [...css.matchAll(/@font-face\{([^}]*)\}/g)]
    .map((m) => m[1])
    .filter((f) => /font-family:\s*['"]?(Geist|JetBrains Mono)['"]?;/.test(f) && /unicode-range:\s*U\+0000-00FF/.test(f))
    .map((f) => (/url\("?(\/assets\/[0-9a-f]+\.woff2)"?\)/.exec(f) || [])[1])
    .filter(Boolean);
  const preloadTags = [...new Set(preload)]
    .map((href) => `<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`).join('');
  let first = true;
  return html.replace(/<style>([\s\S]*?)<\/style>/g, (m, body) => {
    if (body.length < SITE_CSS_MIN) return m;
    if (!first) return '';
    first = false;
    return `${preloadTags}<link rel="stylesheet" href="${file}">`;
  });
}

// Steps that read CSS back out of a built page (the standalone shell, the
// share-card fonts) get the shared stylesheet inlined again, in place.
async function withLinkedCss(html) {
  for (const m of [...html.matchAll(/<link rel="stylesheet" href="(\/assets\/site-[0-9a-f]{12}\.css)">/g)]) {
    const css = await readFile(path.join(DIST, m[1].slice(1)), 'utf8');
    // A function, not a string: CSS like [href$='x'] holds "$'", which a
    // replacement string would expand.
    html = html.replace(m[0], () => `<style>${css}</style>`);
  }
  return html;
}

// Node-side assembly of one page: head, structured data, document, externalised
// assets, minify, write. Driven by the page's spec; `shared` is the locale's
// render result, `snap` this page's cut of it.
// The export embeds its case screenshots as JPEG data URLs. Chromium (already
// running for the render) re-encodes each one as WebP once; the smaller of the
// two is written. Keyed by content in assetSeen like every other asset.
let webpTab = null;
async function toWebp(browser, buf) {
  if (!browser) return null;
  if (!webpTab) webpTab = await browser.newPage();
  // An image Chromium cannot decode keeps its original bytes (null = no WebP).
  const b64 = await webpTab.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const out = c.toDataURL('image/webp', 0.82);
    return out.startsWith('data:image/webp') ? out.slice(out.indexOf(',') + 1) : null;
  }, `data:image/jpeg;base64,${buf.toString('base64')}`).catch(() => null);
  return b64 ? Buffer.from(b64, 'base64') : null;
}

async function writeVariantPage({ loc, spec, shared, snap, locales, enhanceJS, assetSeen, browser }) {
  const { lang, dir, urlPath } = loc;
  const multi = locales.length > 1;
  const outDir = path.join(loc.outDir, spec.suffix);
  const result = { ...shared, ...snap };

  await mkdir(outDir, { recursive: true });

  // ── Assemble the static document ──────────────────────────────────────────
  // Force this locale's lang (and RTL direction for Arabic) onto <html> while
  // preserving the export's other root attributes (notably data-theme="dark"
  // and any other captured data-*). lang/dir are set explicitly below, so we
  // drop any captured lang/dir to avoid duplicates.
  // Force dark as the default theme (the headless snapshot captures light from
  // prefers-color-scheme). Client JS still honors a returning visitor's choice.
  if (result.rootAttrs['data-theme']) result.rootAttrs['data-theme'] = 'dark';
  const dataAttrs = Object.entries(result.rootAttrs)
    .filter(([k]) => (k.startsWith('data-') || k === 'lang' || k === 'dir'))
    .filter(([k]) => k !== 'lang' && k !== 'dir')
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');
  const langDirAttrs = `lang="${lang}"${dir === 'rtl' ? ' dir="rtl"' : ''}`;
  const htmlAttrs = [langDirAttrs, dataAttrs].filter(Boolean).join(' ');
  const bodyDataAttrs = Object.entries(result.bodyAttrs || {})
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');

  // Point og:image / twitter:image at the generated 1200×630 card (drop the
  // square-avatar one from the export) and ensure og:url is present.
  // A project page shares its own card (generateCaseOgImages): the project's
  // name and screenshot, which is what a case-study link on LinkedIn should show.
  // Arabic pages share the Arabic cards (ogCardFor).
  const ogImg = `${SITE_URL}/${ogCardFor(lang, spec.flagship && spec.flagship.slug).file}`;
  const ogAlt = lang === 'ar'
    ? (spec.flagship ? `${spec.flagship.name} — ${OG_MAIN.ar.caseAlt}` : OG_MAIN.ar.alt)
    : (spec.flagship ? `${spec.flagship.name} — case study by Ahmed Farid Studio` : OG_MAIN.en.alt);

  // What the studio sells (its ProfessionalService node, home and /about/).
  const studioOffers = [
    { '@type': 'Offer', itemOffered: { '@type': 'Service', name: 'Fixed-price product build', serviceType: 'Custom software development' } },
    { '@type': 'Offer', itemOffered: { '@type': 'Service', name: 'Monthly engineering retainer', serviceType: 'Software development' } },
    { '@type': 'Offer', itemOffered: { '@type': 'Service', name: 'Code & architecture review', serviceType: 'Technical consulting' } },
  ];
  // Canonical Person structured data — used to inject a block if the export has
  // none, and to enrich an existing export block with fields it may lack.
  const personLd = {
    '@context': 'https://schema.org',
    '@type': 'Person',
    '@id': `${SITE_URL}/#person`,
    name: 'Ahmed Farid',
    // The founder of the studio, not a candidate (company-only decision, Nov
    // 2026): no `seeks`, and the offers belong to the studio (#service).
    jobTitle: `Founder, ${STUDIO.name}`,
    description:
      `Founder of ${STUDIO.name}, a software development studio in ${LOCATION.city}. ${YEARS_PROSE.en[0].toUpperCase()}${YEARS_PROSE.en.slice(1)} ` +
      'building real-time, multi-tenant SaaS, AI tools and mobile apps shipped to production across the Gulf, US and UK.',
    url: `${SITE_URL}/about/`,
    image: `${SITE_URL}/og.png`,
    email: CONTACT.email,
    nationality: { '@type': 'Country', name: 'Egypt' },
    // Nationality stays Egyptian — that is a fact about him, not about where he
    // works from. Address/homeLocation say where the founder (and the studio) is.
    // worksFor stays as the fact it is; whether to show it is an owner decision
    // (docs/STUDIO-SPEC.md, company-only decision, open items).
    address: { '@type': 'PostalAddress', addressLocality: LOCATION.city, addressCountry: LOCATION.countryCode },
    homeLocation: { '@type': 'Place', name: LOCATION_LABEL },
    worksFor: { '@type': 'Organization', name: 'Recovery Advisers' },
    alumniOf: { '@type': 'CollegeOrUniversity', name: 'Helwan University' },
    knowsLanguage: ['English', 'Arabic'],
    knowsAbout: [
      'Laravel', 'PHP', 'Next.js', 'React', 'React Native', 'TypeScript', 'FastAPI', 'Python',
      'Flutter', 'AWS', 'PostgreSQL', 'Multi-tenant SaaS', 'Real-time systems',
      'AI integration', 'Software Architecture',
    ],
    // The founder's professional profiles only (company-only decision): the
    // personal social accounts left the footer and llms.txt too.
    sameAs: [
      CONTACT.linkedin,
      CONTACT.github,
    ],
  };

  // Enrich an existing Person JSON-LD from the export with any fields it's
  // missing (skills, affiliations, occupation, offers, @id, …) — keeps the
  // export's own values untouched (name/sameAs/etc.), just fills the gaps that
  // help search engines and AI assistants understand and recommend the person.
  result.meta = result.meta.map((m) => {
    const mm = /^(<script[^>]*ld\+json[^>]*>)([\s\S]*?)(<\/script>)$/i.exec(m.trim());
    if (!mm) return m;
    try {
      const obj = JSON.parse(mm[2]);
      if (obj && obj['@type'] === 'Person') {
        for (const k of Object.keys(personLd)) {
          if (k === '@context' || k === '@type' || k === 'name') continue;
          if (obj[k] == null) obj[k] = personLd[k];
        }
        // Facts owned by site-facts.mjs win over whatever the export says, so
        // a stale years/location claim in the export cannot reach JSON-LD.
        for (const k of ['description', 'address', 'homeLocation', 'jobTitle', 'sameAs']) obj[k] = personLd[k];
        // A candidate's fields never reach a company page, whatever the export ships.
        delete obj.seeks;
        delete obj.makesOffer;
        delete obj.hasOccupation;
        return `${mm[1]}${ldJson(obj)}${mm[3]}`;
      }
    } catch { /* leave malformed ld+json untouched */ }
    return m;
  });

  // /services is its own page per locale, with its own canonical: pointing it
  // at the home page told search engines to drop it.
  const pageSuffix = spec.suffix;
  const pageUrl = `${SITE_URL}${urlPath}${pageSuffix}`;
  const project = snap.project;      // a project page's case study (spec.work === 'single')
  if (spec.work === 'single' && !project) {
    throw Object.assign(new Error(`[build] [${lang}] ${spec.key}: the flagship case study could not be cut from the render.`), { fatal: true });
  }
  // SEO[key][lang] is present for every other page × locale: assertPageSpecs
  const seo = spec.work === 'single' ? projectSeo(project, lang) : SEO[spec.key][lang];
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  // Point og:image / twitter:image at the generated card (drop the export's
  // square-avatar one), set og:url to THIS locale's URL, and override the
  // export's canonical with this locale's canonical.
  const hasLd = result.meta.some((m) => /ld\+json/i.test(m));
  // Drop tags we (re)generate deterministically below so they never duplicate:
  // og:image/url, canonical, robots, og:site_name, og:locale.
  const cleanedMeta = result.meta.filter(
    (m) =>
      !/og:image|twitter:image|og:url|og:site_name|og:locale/i.test(m) &&
      !/name=["']?description["'\s>]|og:title|og:description|twitter:title|twitter:description/i.test(m) &&
      !/rel=["']?canonical/i.test(m) &&
      !/rel=["']?(icon|apple-touch-icon)["'\s>]/i.test(m) &&
      !/name=["']?robots/i.test(m)
  );
  // Facebook-style locale codes per language, plus alternates for the others.
  const ogLocale = { en: 'en_US', ar: 'ar_AR', de: 'de_DE', es: 'es_ES', fr: 'fr_FR' };
  const ogMeta = [
    // Let Google show large image previews + full-length snippets (better CTR).
    `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">`,
    `<meta name="description" content="${esc(seo.description)}">`,
    `<link rel="canonical" href="${pageUrl}">`,
    `<meta property="og:title" content="${esc(seo.title)}">`,
    `<meta property="og:description" content="${esc(seo.description)}">`,
    `<meta name="twitter:title" content="${esc(seo.title)}">`,
    `<meta name="twitter:description" content="${esc(seo.description)}">`,
    `<meta property="og:site_name" content="${STUDIO.name}">`,
    `<meta property="og:locale" content="${ogLocale[lang] || 'en_US'}">`,
    ...(multi
      ? locales
          .filter((l) => l.lang !== lang)
          .map((l) => `<meta property="og:locale:alternate" content="${ogLocale[l.lang] || l.lang}">`)
      : []),
    `<meta property="og:url" content="${pageUrl}">`,
    `<meta property="og:image" content="${ogImg}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:type" content="image/png">`,
    `<meta property="og:image:alt" content="${esc(ogAlt)}">`,
    `<meta name="twitter:image" content="${ogImg}">`,
  ].join('\n');

  // hreflang alternates — only meaningful when more than one locale exists.
  // Lists every locale plus x-default → English root.
  const hreflang = multi
    ? locales
        .map((l) => `<link rel="alternate" hreflang="${l.lang}" href="${SITE_URL}${l.urlPath}${pageSuffix}">`)
        .concat(`<link rel="alternate" hreflang="x-default" href="${SITE_URL}/${pageSuffix}">`)
        .join('\n')
    : '';

  const headMeta = `${cleanedMeta.join('\n')}\n${ogMeta}${hreflang ? '\n' + hreflang : ''}`;

  // ── Structured data ───────────────────────────────────────────────────────
  // Person: inject our full block only if the export shipped none (otherwise
  // the export's own block, enriched above, is used). WebSite: always emitted
  // for site identity. FAQPage: emitted from the page's real FAQ so Google can
  // show FAQ rich results and AI assistants get clean, quotable Q&A.
  const webSiteLd = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${SITE_URL}/#website`,
    url: `${SITE_URL}/`,
    name: STUDIO.name,
    alternateName: 'Ahmed Farid',
    inLanguage: lang,
    publisher: { '@id': `${SITE_URL}/#service` },
  };
  const faqLd =
    spec.ld.includes('faq') && result.faq && result.faq.length
      ? {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          '@id': `${pageUrl}#faq`,
          inLanguage: lang,
          mainEntity: result.faq.map((f) => ({
            '@type': 'Question',
            name: f.q,
            acceptedAnswer: { '@type': 'Answer', text: f.a },
          })),
        }
      : null;
  // Per-page types named by the spec (see PAGE_SPECS.ld).
  const pageNode = {
    '@context': 'https://schema.org',
    url: pageUrl,
    name: seo.title,
    description: seo.description,
    inLanguage: lang,
    isPartOf: { '@id': `${SITE_URL}/#website` },
  };
  const pageLd = [
    spec.ld.includes('profile')
      ? { ...pageNode, '@type': 'ProfilePage', '@id': `${pageUrl}#profile`, mainEntity: { '@id': `${SITE_URL}/#person` } }
      : null,
    spec.ld.includes('contactpage')
      ? { ...pageNode, '@type': 'ContactPage', '@id': `${pageUrl}#page`, about: { '@id': `${SITE_URL}/#service` } }
      : null,
    spec.ld.includes('collection')
      ? {
          ...pageNode, '@type': 'CollectionPage', '@id': `${pageUrl}#page`, about: { '@id': `${SITE_URL}/#service` },
          mainEntity: {
            '@type': 'ItemList',
            itemListElement: FLAGSHIP.map((f, i) => ({ '@type': 'ListItem', position: i + 1, name: f.name, url: `${pageUrl}${f.slug}/` })),
          },
        }
      : null,
    spec.ld.includes('aboutpage')
      ? { ...pageNode, '@type': 'AboutPage', '@id': `${pageUrl}#page`, mainEntity: { '@id': `${SITE_URL}/#service` } }
      : null,
    // The studio: a business name, not a registered company (no legalName
    // until docs/STUDIO-SPEC.md I3 exists; DRIFT_GUARDS refuse LLC & co.).
    // On every page, so each page's #service reference (WebSite.publisher,
    // ContactPage/CollectionPage/AboutPage) resolves on that page.
    spec.ld.includes('service')
      ? {
          '@context': 'https://schema.org', '@type': 'ProfessionalService', '@id': `${SITE_URL}/#service`,
          name: STUDIO.name, alternateName: 'Ahmed Farid', foundingDate: String(STUDIO.since), url: `${SITE_URL}/`,
          description: SEO.home[lang].description, inLanguage: lang,
          founder: { '@id': `${SITE_URL}/#person` }, address: personLd.address, email: CONTACT.email,
          areaServed: ['United Arab Emirates', 'Saudi Arabia', 'Gulf Cooperation Council', 'Worldwide (remote)'],
          knowsAbout: ['Custom software development', 'SaaS product engineering', 'Web application development',
            'Mobile app development', 'AI integration', 'Software architecture', 'Legacy modernization'],
          sameAs: [CONTACT.linkedin, CONTACT.github], makesOffer: studioOffers,
        }
      : null,
    spec.ld.includes('project')
      ? {
          '@context': 'https://schema.org', '@type': 'CreativeWork', '@id': `${pageUrl}#work`, url: pageUrl,
          name: project.name, description: project.tagline, inLanguage: lang,
          creator: { '@id': `${SITE_URL}/#person` }, keywords: project.chips.join(', '),
          isPartOf: { '@id': `${SITE_URL}${urlPath}work/#page` },
        }
      : null,
  ].filter(Boolean);
  const breadcrumbLd = spec.ld.includes('breadcrumb')
    ? {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        '@id': `${pageUrl}#breadcrumb`,
        itemListElement: (spec.work === 'single'
          ? [[STUDIO.name, `${SITE_URL}${urlPath}`], [NAV[lang].work, `${SITE_URL}${urlPath}work/`], [project.name, pageUrl]]
          : [[STUDIO.name, `${SITE_URL}${urlPath}`], [NAV[lang][spec.key], pageUrl]]
        ).map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })),
      }
    : null;
  const jsonLd = [
    hasLd ? '' : `<script type="application/ld+json">${ldJson(personLd)}</script>`,
    `<script type="application/ld+json">${ldJson(webSiteLd)}</script>`,
    ...pageLd.map((o) => `<script type="application/ld+json">${ldJson(o)}</script>`),
    faqLd ? `<script type="application/ld+json">${ldJson(faqLd)}</script>` : '',
    breadcrumbLd ? `<script type="application/ld+json">${ldJson(breadcrumbLd)}</script>` : '',
  ].filter(Boolean).join('\n');

  // ── Language switcher (only when multiple locales exist) ──────────────────
  // Minimal, on-theme: mono font, accent color, fixed top-right, sits below the
  // nav (z-index < nav). When only English exists this is empty → no visual
  // change vs today.
  const langName = { en: 'EN', es: 'ES', fr: 'FR', ar: 'AR', de: 'DE', pt: 'PT', it: 'IT' };
  // Prefer the export's OWN switcher (the .locale globe dropdown built by the
  // enhancement JS). Current exports build a single switcher that routes by
  // deployed URL (/es/, /fr/) on the live site and by filename in the design
  // preview, and queue not-yet-shipped languages as "soon" — so Claude design
  // stays the single source of truth. We only fall back to injecting our own
  // reliable static switcher if a future export ships without one.
  const hasDesignSwitcher =
    !!enhanceJS && enhanceJS.includes('localeSwitcher') && enhanceJS.includes('locale-menu');
  const injectSwitcher = multi && !hasDesignSwitcher;
  const switcherCss = injectSwitcher ? `
.locale{display:none!important}
.lang-switch{position:fixed;top:18px;right:20px;z-index:120;display:flex;gap:2px;align-items:center;
  font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;letter-spacing:.08em;
  padding:4px 6px;border-radius:99px;background:rgba(11,13,16,.55);backdrop-filter:blur(8px);
  border:1px solid rgba(255,255,255,.12)}
.lang-switch a{color:#a8a297;text-decoration:none;padding:3px 7px;border-radius:99px;transition:color .15s,background .15s}
.lang-switch a:hover{color:#F4F1EA}
.lang-switch a[aria-current="true"]{color:#0B0D10;background:#E6C8A0;font-weight:600}
[dir="rtl"] .lang-switch{right:auto;left:16px}` : '';
  const switcher = injectSwitcher
    ? `<nav class="lang-switch" aria-label="Language">` +
      locales
        .map((l) =>
          `<a href="${l.urlPath}${pageSuffix}" hreflang="${l.lang}"${l.lang === lang ? ' aria-current="true"' : ''}>` +
          `${langName[l.lang] || l.lang.toUpperCase()}</a>`)
        .join('') +
      `</nav>`
    : '';

  const interactivity = `
// Minimal vanilla interactivity — replaces the React runtime for the few
// dynamic bits of an otherwise-static page.
(function(){
  var nav=document.querySelector('.nav');
  if(nav){
    var onScroll=function(){nav.setAttribute('data-scrolled', window.scrollY>24);};
    onScroll(); addEventListener('scroll',onScroll,{passive:true});
    var burger=nav.querySelector('.nav-burger');
    if(burger) burger.addEventListener('click',function(){
      var open=nav.getAttribute('data-menu')==='true';
      nav.setAttribute('data-menu',String(!open));
      burger.setAttribute('aria-expanded',String(!open));
    });
    nav.querySelectorAll('a[href^="#"]').forEach(function(a){
      a.addEventListener('click',function(){nav.setAttribute('data-menu','false');});
    });
  }
  // FAQ accordion (one open at a time, click to toggle).
  document.querySelectorAll('.faq-item').forEach(function(item){
    var q=item.querySelector('.faq-q');
    if(!q) return;
    q.addEventListener('click',function(){
      var isOpen=item.getAttribute('data-open')==='true';
      document.querySelectorAll('.faq-item').forEach(function(i){
        i.setAttribute('data-open','false');
        var b=i.querySelector('.faq-q'); if(b) b.setAttribute('aria-expanded','false');
      });
      item.setAttribute('data-open',String(!isOpen));
      q.setAttribute('aria-expanded',String(!isOpen));
    });
  });
  // Case-study "Read the case study" deep-dive expanders.
  document.querySelectorAll('.deepdive-toggle').forEach(function(btn){
    btn.addEventListener('click',function(){
      var dd=btn.closest('.deepdive');
      if(!dd) return;
      var open=dd.classList.toggle('open');
      btn.setAttribute('aria-expanded',String(open));
    });
  });
  // Scroll-reveal: animate in on view; show immediately if IO is unavailable.
  var reveals=document.querySelectorAll('.reveal');
  if('IntersectionObserver' in window){
    var io=new IntersectionObserver(function(es){es.forEach(function(e){
      if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target);}
    });},{threshold:0.12,rootMargin:'0px 0px -60px 0px'});
    reveals.forEach(function(el){io.observe(el);});
  } else { reveals.forEach(function(el){el.classList.add('in');}); }
  // Language menu: the export's script builds it with home-page targets
  // ("/" and "/<code>/"). On /services, point each language at its own
  // /services/ so switching language never drops the visitor on home.
  // The menu is built a few frames after load, so watch for it.
  var PAGE_SUFFIX=${JSON.stringify(pageSuffix)};
  if(PAGE_SUFFIX){
    var fixLangLinks=function(){
      document.querySelectorAll('a.locale-item[hreflang],a.dl-lang[hreflang],.lang-switch a[hreflang]').forEach(function(a){
        var c=a.getAttribute('hreflang');
        if(/^[a-z]{2}$/.test(c)){var h=(c==='en'?'/':'/'+c+'/')+PAGE_SUFFIX;if(a.getAttribute('href')!==h)a.setAttribute('href',h);}
      });
      return document.querySelector('a.locale-item[hreflang]')!==null;
    };
    // No time limit: in a background tab the export's rAF loop is paused, so
    // the menu can appear long after load. The observer stops once it has.
    if(!fixLangLinks()&&'MutationObserver' in window){
      var mo=new MutationObserver(function(){if(fixLangLinks())mo.disconnect();});
      mo.observe(document.body,{childList:true,subtree:true});
    }
    // Backstop at click time, whatever the timing was.
    document.addEventListener('click',function(e){
      var a=e.target&&e.target.closest&&e.target.closest('a.locale-item[hreflang],a.dl-lang[hreflang],.lang-switch a[hreflang]');
      if(a)fixLangLinks();
    },true);
  }
  // Printing (or saving as PDF) shows every case study in full, then puts
  // the folds back the way the reader left them.
  addEventListener('beforeprint',function(){
    document.querySelectorAll('details.case-more:not([open])').forEach(function(d){d.open=true;d.setAttribute('data-print-opened','');});
  });
  addEventListener('afterprint',function(){
    document.querySelectorAll('details.case-more[data-print-opened]').forEach(function(d){d.open=false;d.removeAttribute('data-print-opened');});
  });
  // Calendly popup for any calendly link. The widget (a third-party stylesheet
  // and script) used to load on every page; it now loads when someone heads
  // for a booking link (hover, focus, touch), so the popup is usually ready
  // by the click. A click before it is ready is left alone: the link opens
  // calendly.com in a new tab, inside the click itself, where no pop-up
  // blocker can stop it (a delayed window.open could be).
  var calendly=null;
  function loadCalendly(){
    if(calendly)return calendly;
    calendly=new Promise(function(res,rej){
      var css=document.createElement('link');css.rel='stylesheet';css.href='https://assets.calendly.com/assets/external/widget.css';document.head.appendChild(css);
      var js=document.createElement('script');js.src='https://assets.calendly.com/assets/external/widget.js';js.async=true;
      js.onload=function(){window.Calendly?res():rej();};js.onerror=rej;document.head.appendChild(js);
    });
    calendly.catch(function(){});
    return calendly;
  }
  document.querySelectorAll('a[href*="calendly.com"]').forEach(function(a){
    ['pointerenter','focus','touchstart'].forEach(function(ev){a.addEventListener(ev,loadCalendly,{once:true,passive:true});});
    a.addEventListener('click',function(e){
      if(!window.Calendly)return;
      e.preventDefault();
      window.Calendly.initPopupWidget({url:a.getAttribute('href')});
    });
  });
})();`.trim();

  // Forward old deep links to a section this page does not carry (see
  // redirectsFor). The map is a build constant and is looked up with
  // hasOwnProperty, so a hash such as "#__proto__" or "#constructor" cannot
  // reach anything.
  const forwards = redirectsFor(spec);
  const redirectScript = Object.keys(forwards).length
    ? `<script>(function(){var m=${JSON.stringify(forwards)},h=location.hash.slice(1);` +
      `if(h&&Object.prototype.hasOwnProperty.call(m,h))location.replace(${JSON.stringify(urlPath)}+m[h]+'#'+h)})()</script>`
    : '';

  const html = `<!doctype html>
<html ${htmlAttrs}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${redirectScript}
${PINTEREST_VERIFY_TAG}
${adPixel(lang)}
${analyticsTag}
${attributionTag}
<title>${esc(seo.title)}</title>
${headMeta}
${ICON_LINKS}
<noscript><style>.reveal,.cell-pre{opacity:1!important;transform:none!important}</style></noscript>
${jsonLd}
<style>${result.css}</style>
<style>
/* Two minifier (clean-css) traps that silently drop every rule after them:
   a custom property with no trailing semicolon followed by a comment, so
   end each one with a semicolon; and an unmatched straight quote in a
   comment, so comments here use ’ (U+2019) instead. */
/* Build fix: the Personalize widget’s closed popup keeps its layout space
   (opacity:0, not display:none), so the container’s box was intercepting
   clicks/hover over the bottom-left — buttons there only worked after
   scrolling them out of that zone. Make the container click-through except
   its toggle and the open panel. */
/* Build fix: .why-grid is two columns, so an odd number of principle cards
   leaves the last one half-width beside an empty cell. Span it instead.
   Written for any odd count, not hard-coded to five. */
.why-grid > :last-child:nth-child(odd){grid-column:1 / -1}
.palette{pointer-events:none}
.palette-toggle,.palette.open .palette-pop{pointer-events:auto}
/* RTL polish: the contact "handle" lines (URL / e-mail / phone) keep
   direction:ltr so the value reads left-to-right, but with text-align:start
   that pins them to the LEFT — detaching them from the right-aligned name and
   description (and from the icon). Re-align them to the right in RTL so each
   card reads as one tidy block. Scoped to [dir=rtl], so LTR locales are
   untouched; applies to any future RTL locale automatically. */
[dir="rtl"] .connect-handle,
[dir="rtl"] .price-amount,
[dir="rtl"] .addon-price{text-align:right}
/* Small screens: grid items default to min-width:auto, so one long
   unbreakable line (a repo name, a German footer heading, the email
   address) widened the GitHub card and the footer grid past a 320px
   column. Let the tracks shrink and wrap long tokens instead. */
.gh>*{min-width:0}
@media (max-width:760px){.foot-grid>*{min-width:0}.foot-col{overflow-wrap:break-word}}
/* The GitHub stats row (three uppercase labels, 16px cell padding) needed
   289–304px inside a 254px card at 360px. Tighten it on phones only. */
@media (max-width:420px){.gh-card{padding:24px 20px}.gh-stat{padding:0 10px}.gh-stat .l{letter-spacing:.06em}
  .gh-heat-foot{gap:10px}.gh-heat-foot>:nth-child(2){text-align:center}}
/* Italic gradient text (background-clip:text) is painted only inside the
   element’s box, so the last letter’s italic overhang was cut off. Widen
   the box without moving the text; clone repeats that on every line the
   phrase wraps onto. */
.cta h2 em,.hero-h1 .it{padding-inline-end:.12em;margin-inline-end:-.12em;
  -webkit-box-decoration-break:clone;box-decoration-break:clone}
/* .cta-inner’s own padding shorthand zeroed the .wrap gutter, so the closing
   copy touched the screen edge on phones. On phones the gutter now lives
   here and the contact rows drop the inline padding that compensated for
   it; wider layouts are unchanged. */
@media (max-width:760px){.cta-inner{padding-left:var(--gutter);padding-right:var(--gutter)}
  .cta-inner .contact-paths{padding-left:0!important;padding-right:0!important}}
/* Case studies outside the flagship five fold Problem + Approach into a
   native <details>; Impact and the tech notes stay visible. */
.case-more-summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between;gap:16px;
  padding:14px 18px;border:1px solid var(--line-strong);border-radius:12px;font-family:var(--mono);
  font-size:12.5px;letter-spacing:.02em;color:var(--ink-mute);transition:border-color .2s,color .2s}
.case-more-summary::-webkit-details-marker{display:none}
.case-more-summary:hover{border-color:var(--accent);color:var(--accent)}
.case-more-chev{transition:transform .2s}
.case-more[open] .case-more-chev{transform:rotate(180deg)}
.case-more-inner{display:grid;gap:32px;padding-top:24px}
:root[data-corners=sharp] .case-more-summary{border-radius:2px}
@media print{.case-more-summary{display:none}}
/* Project pages: breadcrumb trail, the "all work" link under a card grid, the
   flagship cards above /work/’s folded cases, and the case write-up shown open.
   Its toggle stays and works: the panel starts open (max-height lifted, as the
   write-up can outgrow the export’s 2400px cap) and collapses to the export’s
   own closed state when it is clicked. Logical properties throughout, so
   Arabic mirrors without a second rule. */
.crumbs ol{display:flex;flex-wrap:wrap;gap:8px;list-style:none;margin:0 0 28px;padding:0;font-family:var(--mono);font-size:12px;color:var(--ink-dim)}
.crumbs a{color:var(--ink-mute)}
.crumbs li+li::before{content:"/";margin-inline-end:8px}
.work-more{margin-top:32px}
.work-flagships{margin-bottom:56px}
#case .deepdive.open .deepdive-panel{max-height:none}
/* The page the visitor is on, in the four-link navigation. Same mark the
   export’s scroll-spy uses for the section in view. */
.nav-links a[aria-current="page"]{color:var(--ink)}
.nav-links a[aria-current="page"] span.idx{color:var(--accent)}
.nav-links a[aria-current="page"]::after{content:"";position:absolute;left:0;right:0;bottom:-2px;height:1px;background:var(--accent);box-shadow:0 0 8px var(--accent-glow)}
/* Hero: keep the accented last phrase on one line so its final word never
   ends up alone. Not in Arabic: its two-word phrase is wider than a 320px
   phone and has no one-word widow to prevent. */
html:not([lang="ar"]) .hero-h1 .it{white-space:nowrap}
/* Product strip: the letter placeholders read as stand-in client logos. */
.trust .trust-mark{display:none}
/* Project cards: screenshot on top, one highlight under the description. */
.writing-card .wc-shot{aspect-ratio:16/9;border-radius:10px;overflow:hidden;margin:0 0 16px;border:1px solid var(--line);background:var(--bg-elev)}
.writing-card .wc-shot img{display:block;width:100%;height:100%;object-fit:cover;object-position:50% 0}
.writing-card .wc-impact{margin:2px 0 12px;font-size:13px;color:var(--ink-mute)}
/* The practice name beside the person’s: quieter than the name itself. */
.brand-studio{color:var(--ink-mute);font-weight:400;}
.foot-studio{font-family:var(--mono);font-style:normal;font-size:.36em;letter-spacing:.16em;text-transform:uppercase;color:var(--ink-mute);vertical-align:middle;}
.foot-bottom{flex-wrap:wrap;gap:6px 24px;}
.foot-privacy{color:inherit;text-decoration:underline;text-underline-offset:3px;padding:12px 0;}
.foot-privacy:hover{color:var(--ink);}
@media (max-width:359px){.brand-studio{display:none;}}
/* Who a case was built for: a client, or a role held there. Client work in
   the accent, a role in the quieter ink. */
.case-prov,.writing-card-prov,.test-prov{font-family:var(--mono);font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;padding:3px 10px;border-radius:999px;border:1px solid var(--line-strong);color:var(--ink-mute);align-self:flex-start;}
.case-prov[data-prov="client"],.writing-card-prov[data-prov="client"],.test-prov[data-prov="client"]{color:var(--accent);border-color:var(--accent);}
.writing-card-head{flex-wrap:wrap;justify-content:flex-start;}
[lang="ar"] .case-prov,[lang="ar"] .writing-card-prov,[lang="ar"] .test-prov{letter-spacing:0;}
.test-prov{display:inline-block;width:max-content;max-width:100%;margin-bottom:14px;}
.writing-card .wc-impact strong{color:var(--accent);font-weight:600}
/* Closing block: who you will talk to, and a step for visitors not ready to call. */
.cta-person{display:flex;align-items:center;justify-content:center;gap:12px;margin:22px auto 6px;color:var(--ink-mute);font-size:14px;max-width:560px}
.cta-person img{width:44px;height:44px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid var(--line-strong)}
.contact-alt{margin:22px 0 0;text-align:center;font-size:14px;color:var(--ink-dim)}
.contact-alt a{color:var(--accent);text-decoration:underline;text-underline-offset:3px}
.svc-demo{display:flex;align-items:center;flex-wrap:wrap;gap:10px 14px;margin:20px 0 0;font-size:15px;line-height:1.5;}
.svc-demo-tag{font-family:var(--mono);font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;padding:3px 10px;border-radius:999px;border:1px solid var(--accent);color:var(--accent);background:var(--accent-soft);}
.svc-demo a{color:var(--ink);text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:4px;}
.svc-demo a:hover{color:var(--accent);}
[lang="ar"] .svc-demo-tag{letter-spacing:0;}
/* Home shows three service cards in what the export draws as a 2-up grid,
   which would leave an empty fourth cell; three across on desktop instead. */
@media (min-width:761px){#services .services-grid:has(> .service-card:nth-child(3):last-child){grid-template-columns:repeat(3,1fr)}}
/* Working terms under the project contact path. */
.contact-terms{display:flex;flex-wrap:wrap;justify-content:center;gap:8px 20px;list-style:none;margin:-10px auto 0;padding:0;max-width:720px;font-size:13px;color:var(--ink-mute)}
.contact-terms li::before{content:"✓";color:var(--accent);margin-inline-end:6px}
/* The floating Personalize (theme) button is the design tool, not the
   site: on phones it landed on the second hero button, and on desktop it
   was the clearest sign the page came out of a template. Hidden everywhere. */
.palette{display:none!important}
/* One gold accent per page, the hero. Headings, the position statement,
   the hero stats and the impact numbers render their <em> as plain text
   (#root outranks the export [data-headline] variants). */
#root .section-title em,#root .cta h2 em,#root .position-statement em,#root .hero-stat .num em,#root .case-impact-cell .v em{font-style:normal;color:inherit;background:none;-webkit-text-fill-color:currentColor;animation:none}
/* Small mono labels: the export --ink-dim measured 4.4:1 on the page
   background, under the 4.5:1 WCAG AA floor for text this small. */
:root:not([data-theme=light]){--ink-dim:#908C82;}
:root[data-theme=light]{--ink-dim:#6E6A61;}
/* /work/: the seven further case studies as compact cards, two across. The
   write-up (and the RevealSite fleet list) stays behind "Problem · Approach";
   the impact strip and the code panel are flagship-page detail, not a card. */
@media (min-width:901px){#work .cases{grid-template-columns:repeat(2,minmax(0,1fr));column-gap:20px}}
#work .cases>article.case{grid-template-columns:1fr;gap:18px;margin-bottom:20px;padding:28px;border:1px solid var(--line);border-radius:var(--radius);background:var(--bg-elev)}
#work .cases>article.case .case-name{font-size:28px}
#work .cases>article.case .case-mock,#work .cases>article.case .case-block:has(.case-impact){display:none}
#work .cases>article.case .case-meta{gap:10px}
#work .cases>article.case .case-shot>div:last-child{height:170px!important}
@media (max-width:900px){#work .cases>article.case .case-shot>div:last-child{height:150px!important}}
/* /work/: products shipped, as plain linked names. */
.brand-list{display:flex;flex-wrap:wrap;gap:10px}
.brand-list .chip{padding:7px 14px;border:1px solid var(--line);border-radius:99px;font-size:14px;text-decoration:none;color:var(--ink-mute)}
.brand-list .chip:hover{color:var(--ink);border-color:var(--line-strong)}
/* /about/ "Why clients work with me directly": what you get, as a list —
   not a struck-through "most engineers" column beside it. */
#why .why-cell{grid-template-columns:1fr;min-height:0}
#why .why-cell>div:first-child,#why .why-cell .l.me{display:none}
#why .why-cell .v{margin-top:0!important}
#why .why-cell .v::before{content:"✓";color:var(--accent);margin-inline-end:10px}
/* Home hero: a face and a first name before the buttons. */
.hero-person{display:flex;align-items:center;gap:12px;margin-top:22px;max-width:560px;color:var(--ink-mute);font-size:15px;line-height:1.45}
.hero-person img{width:40px;height:40px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid var(--line-strong)}
.hero-proof{display:block;margin-top:16px;max-width:560px;font-size:13.5px;line-height:1.5;color:var(--ink-mute);text-decoration:none;border-bottom:0;}
.hero-proof:hover{color:var(--accent);}
.hero-demo-note{margin:14px 0 0;max-width:560px;font-size:14px;line-height:1.5;color:var(--ink-dim);}
@media (max-width:600px){#root .hero-inner{display:flex;flex-direction:column}#root .hero-cta-block{order:2}#root .hero-sub-block{order:3;margin-top:32px}#root .hero-inner>.reveal:has(.hero-stats){order:4}#root .hero-cta-block .hero-meta{margin-top:28px}#root .hero-sub-block .hero-sub{margin-top:0}}
/* Hero label: the long form (role · focus · city) wraps on any phone; phones
   get the short form, not only screens under 380px. */
@media (max-width:480px){.hero-tag .tag-full{display:none;}.hero-tag .tag-short{display:inline;}}
/* Project pages: the call button in the side column, which stays in view
   while the write-up scrolls on desktop. */
.case-cta{display:flex;flex-direction:column;align-items:flex-start;gap:12px;margin-top:6px;padding-top:20px;border-top:1px solid var(--line)}
.case-cta p{margin:0;color:var(--ink);font-size:16px}
.case-service{color:var(--accent);font-size:14px;line-height:1.45;text-decoration:none}
.case-service:hover{text-decoration:underline}
@media (min-width:901px){#case .case-meta{position:sticky;top:96px}}
/* Drawn AF badge: the SVG fills the 26px badge; its letters already carry
   their own inset, so the badge’s text padding goes. */
.brand-mark--drawn{padding:0}
.brand-mark--drawn svg{width:100%;height:100%;display:block}
/* Service-card tags: the export styles .chip only inside project and build
   cards, so these rendered as plain run-together text. */
.service-tags .chip{font-family:var(--mono);font-size:10.5px;padding:4px 9px;border:1px solid var(--line-strong);border-radius:99px;color:var(--ink-mute)}
/* "What I do" lost its /01–/04 column: the text takes the full row. */
.position-list li{grid-template-columns:1fr}
/* Home: each way to work names its package and starting price. */
.service-pkg{margin:-4px 0 12px;font-family:var(--mono);font-size:12px;color:var(--accent)}
/* Home hero: the headline names what is built and for whom, so it is longer
   than a slogan; a smaller size keeps the buttons on a phone’s first screen.
   The gold words may wrap (two words, in every locale). */
#root .hero-h1.buyer-hero{font-size:min(clamp(38px,6.2vw,92px),9.5vh);line-height:1.02;}
#root .buyer-hero .it{white-space:normal;overflow-wrap:break-word;}
/* /services/: who each plan suits, and where its scope ends. */
.price-fit{margin:14px 0 0;font-size:14px;line-height:1.5;color:var(--ink);}
.price-fit-l{display:block;margin-bottom:4px;font-family:var(--mono);font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--accent);}
.price-limit{margin:0 0 14px;color:var(--ink-mute);}
/* /services/: the delivery terms a buyer checks before committing. */
.assure{margin-top:56px;padding-top:32px;border-top:1px solid var(--line);}
.assure-title{margin:0;font-size:clamp(24px,3vw,32px);font-weight:500;letter-spacing:-.02em;color:var(--ink);}
.assure-sub{margin:10px 0 0;color:var(--ink-mute);}
.assure-list{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;margin:24px 0 0;}
@media (min-width:640px){.assure-list{grid-template-columns:repeat(2,minmax(0,1fr));}}
@media (min-width:900px){.assure-list{grid-template-columns:repeat(3,minmax(0,1fr));}}
@media (min-width:1200px){.assure-list{grid-template-columns:repeat(5,minmax(0,1fr));}}
.assure-list > div{padding:20px;border:1px solid var(--line-strong);border-radius:14px;background:var(--bg-elev);}
.assure-list dt{margin:0 0 8px;font-weight:500;color:var(--ink);}
.assure-list dd{margin:0;font-size:15px;line-height:1.55;color:var(--ink-mute);}
/* Case studies: the problem and the people it is for lead the page; the
   next step closes it. */
.case-next{display:flex;flex-direction:column;align-items:flex-start;gap:14px;padding:24px;border:1px solid var(--line-strong);border-radius:14px;background:var(--bg-elev);}
.case-next p{margin:0;color:var(--ink);font-size:16.5px;line-height:1.55;}
/* Closing call-to-action on a phone: the trust list is width:max-content,
   and in an auto grid track its longest line ("Larger scopes: …") set the
   whole block’s width, pushing the buttons and lines past the screen edge. */
@media (max-width:760px){#root .contact-paths{grid-template-columns:minmax(0,1fr);}}
/* /contact/ on a phone: the email address did not wrap, so its card grew
   past the clipped channel grid and cut off the line under it. */
@media (max-width:760px){#root .connect-grid{grid-template-columns:minmax(0,1fr);}#root .connect-handle{white-space:normal;overflow-wrap:anywhere;}}
/* Case studies: a long single word in a capability tile (German
   “Sammelantworten” at 1024px) widened its column and cut off the third
   tile; columns now share the width and the word breaks with a hyphen. */
#root .case-impact{grid-template-columns:repeat(3,minmax(0,1fr));}
#root .case-impact-cell .v{hyphens:auto;overflow-wrap:break-word;}
@media (max-width:560px){#root #case .case-impact{grid-template-columns:1fr;}}
/* /contact/: what happens after sending the form. */
.pf-next{grid-column:1 / -1;padding-top:18px;border-top:1px solid var(--line);}
.pf-next-t{margin:0 0 10px;font-family:var(--mono);font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--ink-dim);}
.pf-next ol{margin:0;padding-inline-start:20px;display:grid;gap:6px;color:var(--ink-mute);font-size:14px;line-height:1.5;}
/* Arabic letters join; letter-spacing pulls them apart. */
[lang=ar] .price-fit-l,[lang=ar] .pf-next-t{letter-spacing:0;}
/* Testimonials: six cards read better three across on a wide screen. */
@media (min-width:1101px){.tests.tests-many{grid-template-columns:repeat(3,1fr)}}
/* /services/: the price in dirhams, under the dollar price. */
.price-aed{margin-top:4px;font-family:var(--mono);font-size:12px;color:var(--ink-mute)}
/* Services, laid out for a client: the plan chooser, each plan’s small label over its plain name, four key bullets with the full list behind a toggle, the smaller builds as one line, the free demo below the plans, and three steps in the footer. */
.plan-guide{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:0 0 28px}
.plan-guide-title{grid-column:1/-1;margin:0 0 4px;font-family:var(--mono);font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--ink-dim)}
.plan-pick{display:flex;flex-direction:column;justify-content:space-between;gap:12px;padding:18px 20px;border:1px solid var(--line-strong);border-radius:14px;background:var(--bg-elev);color:var(--ink);text-decoration:none;transition:border-color .2s ease}
.plan-pick:hover,.plan-pick:focus-visible{border-color:var(--accent)}
.plan-pick-q{font-size:16px;line-height:1.4}
.plan-pick-a{font-family:var(--mono);font-size:12.5px;color:var(--accent)}
@media (max-width:820px){.plan-guide{grid-template-columns:1fr}}
.price-brand{display:block;margin:0 0 6px;font-family:var(--mono);font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--ink-dim)}
#root .price-more{margin-top:18px;padding-top:14px;border-top:1px solid var(--line)}
#root .price-more>summary{cursor:pointer;list-style:none;font-family:var(--mono);font-size:12px;letter-spacing:.06em;color:var(--ink-mute)}
#root .price-more>summary::-webkit-details-marker{display:none}
#root .price-more>summary::after{content:" +"}
#root .price-more[open]>summary::after{content:" −"}
#root .price-more>summary:hover{color:var(--ink)}
#root .price-more>.price-feats-head,#root .price-more>.price-feats{margin-top:14px}
.price-smaller{margin:18px 0 0;font-size:14px;line-height:1.6;color:var(--ink-mute)}
#root .price-demo{margin-top:34px;margin-bottom:0}
@media (max-width:560px){#root #pricing .price-ico{display:none}#root #pricing .price-tag{min-height:0}#root .price-demo .price-feats{display:none}}
.price-steps{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:10px 28px;counter-reset:step}
.price-steps li{counter-increment:step;display:flex;align-items:center;gap:10px;font-size:15px;color:var(--ink)}
.price-steps li::before{content:counter(step);display:grid;place-items:center;flex:0 0 24px;height:24px;border-radius:99px;border:1px solid var(--line-strong);font-family:var(--mono);font-size:12px;color:var(--accent)}
.price-terms{margin-top:14px;font-size:13px;line-height:1.55;color:var(--ink-mute);text-align:start}
/* Case page highlights: three columns are too narrow for a long word (ERP-synced) on a phone, so they stack. */
@media (max-width:560px){#case .case-impact{grid-template-columns:1fr}}
/* Home hero on short laptop screens (1280×720, 1366×768, 1536×864): the headline was sized by width alone and pushed the main button below the first screen. */
@media (min-width:821px) and (max-height:960px){#root .hero{padding-top:112px}#root .hero-h1{font-size:min(clamp(56px,9vw,132px),11.5vh);margin-top:20px}[data-headline=mono] #root .hero-h1{font-size:min(clamp(44px,6vw,88px),9vh)}#root .hero-sub{margin-top:24px}#root .hero-meta{margin-top:28px}}
/* Section heads: the label sat at the foot of the left column and was read after the heading; it now lines up with the heading’s first line. */
@media (min-width:821px){#root .section-head{align-items:start}#root .section-head>:first-child{padding-top:18px}}
/* Closing block on phones: the three contact buttons, stacked and centred at different widths, read as ragged; they share one width. */
@media (max-width:560px){#root .contact-path>.btn{flex:1 1 100%;justify-content:center}}
/* Footer: the location line had no size of its own and rendered larger than the links above it. */
#root .foot-col li{font-size:14px}
/* Back to top: smaller and quieter than the main button, which it outshone and, on phones, covered content with. */
body .to-top{width:40px;height:40px;color:var(--ink-mute);background:var(--bg-elev);border:1px solid var(--line-strong);box-shadow:0 6px 18px rgba(0,0,0,.35)}
body .to-top:hover{color:var(--accent);border-color:var(--accent);box-shadow:0 8px 22px rgba(0,0,0,.45)}
/* /about/: the GitHub card on its own, full width, with the link to the live profile. */
#github .gh.gh-solo{grid-template-columns:minmax(0,1fr)}
#github .gh-profile-link{display:inline-block;margin-top:18px}
/* Arabic (RTL): these components were written with left-side spacing, so
   in Arabic the text ran flush to the right edge and the accent line sat on
   the wrong side. Mirrored here. */
[dir=rtl] .dd-arch li{padding-left:0;border-left:0;padding-right:16px;border-right:2px solid var(--line-strong)}
[dir=rtl] .dd-outcome{padding-left:0;padding-right:20px}
[dir=rtl] .exp-row{transition:background .2s ease,padding-right .3s cubic-bezier(.2,.7,.2,1)}
[dir=rtl] .exp-row:hover{padding-left:0;padding-right:18px}
[dir=rtl] .exp-row::before{left:auto;right:0}
[dir=rtl] .exp-row .loc{text-align:left}
@media (max-width:900px){[dir=rtl] .exp-row .loc{text-align:right}}
[dir=rtl] .test-link{margin-left:0;margin-right:auto}
/* Serif italic left in Experience (company names and their initial
   badges), the region counts and the logo marks: the site’s sans. */
.co-name,.co-logo-mono,.trust-mark-mono,.region-n,.disc-name,.logo-mono{font-family:var(--sans);font-style:normal}
.co-name{font-weight:500;letter-spacing:-.015em}
/* Nav: the underline marks the page you are on (aria-current) and nothing
   else. The export’s scroll-spy also lit Contact once the form scrolled into
   view, so home looked like Contact was selected and inner pages showed two
   selected items at once. */
.nav-links a.active:not([aria-current=page]){color:var(--ink-mute)}
.nav-links a.active:not([aria-current=page]):hover{color:var(--ink)}
.nav-links a.active:not([aria-current=page])::after{content:none}
/* The product strip under the hero: the site’s sans, like every other name. */
.trust-name{font-family:var(--sans);font-style:normal;font-weight:500;font-size:18px;letter-spacing:-.02em}
/* Home on a phone: flagship cards keep the screenshot, name and outcome; the
   tagline and stack chips stay on /work/ and the case study. */
@media (max-width:760px){#main > #work:not(:first-child) .writing-card .writing-card-desc,#main > #work:not(:first-child) .writing-card .case-stack{display:none}}
/* /services/, /work/ and /contact/ open on a section head, with no eyebrow or crumbs
   above it, so the fixed nav sat almost on the headline. */
#main > #pricing:first-child,#main > #work:first-child,#main > #connect:first-child{padding-top:150px}
@media (max-width:760px){#main > #pricing:first-child,#main > #work:first-child,#main > #connect:first-child{padding-top:128px}}
/* /about/: one GitHub stat (public repos) once pinned and achievements are gone. */
#github .gh-stats{grid-template-columns:1fr}
/* /about/ toolbelt: core stack shown, the rest behind a native toggle. */
.tb-more-cb{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
.tb-more-cb:not(:checked) ~ .toolbelt-grid .tb-extra{display:none}
.tb-more-cb:not(:checked) ~ .toolbelt-grid{grid-template-columns:1fr}
.tb-more{display:inline-flex;margin-top:20px;cursor:pointer}
.tb-more-hide{display:none}
.tb-more-cb:checked ~ .tb-more .tb-more-show{display:none}
.tb-more-cb:checked ~ .tb-more .tb-more-hide{display:inline}
.tb-more-cb:focus-visible ~ .tb-more{outline:2px solid var(--accent);outline-offset:3px}
/* Home on a phone: three recommendations; the label shows the rest. The
   checkbox stays focusable (visually hidden, not display:none). */
.tests-more-cb{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
.tests-more,.tests-more-hide{display:none}
@media (min-width:761px){.tests-more-cb{display:none}}
@media (max-width:760px){
  .tests-more{display:inline-flex;margin-top:20px;cursor:pointer}
  .tests-more-cb:not(:checked) ~ .tests .test-extra{display:none}
  .tests-more-cb:checked ~ .tests-more .tests-more-show{display:none}
  .tests-more-cb:checked ~ .tests-more .tests-more-hide{display:inline}
  .tests-more-cb:focus-visible ~ .tests-more{outline:2px solid var(--accent);outline-offset:3px}
}
/* Project pages: the outcome, under the tagline. */
.case-outcome{margin:10px 0 0;color:var(--ink);font-size:17px;line-height:1.5}
/* Flagship cards: the outcome is the line that sells, so it reads brighter
   than the description above it. */
.writing-card .wc-outcome{color:var(--ink);font-size:14.5px;line-height:1.5;font-weight:500}
/* Grids never end on an empty cell. Five flagships (home, /work/): three,
   then two centred under them; a lone last card is centred at the width of
   its neighbours; a grid of two or four cards runs two across. */
@media (min-width:901px){
  .flagship-grid{grid-template-columns:repeat(6,minmax(0,1fr))}
  .flagship-grid>*{grid-column:span 2}
  .flagship-grid>:nth-child(4):nth-last-child(2){grid-column:2 / span 2}
  #work .cases>article.case:last-of-type:nth-of-type(odd){grid-column:1 / -1;justify-self:center;width:calc(50% - 10px)}
  .writing-grid:not(.flagship-grid):has(> :nth-child(4):last-child){grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (min-width:561px) and (max-width:900px){
  .flagship-grid>:last-child:nth-child(odd){grid-column:1 / -1;justify-self:center;width:calc(50% - 9px)}
}
@media (min-width:561px){
  .writing-grid:not(.flagship-grid):has(> :nth-child(2):last-child){grid-template-columns:repeat(2,minmax(0,1fr))}
}
/* About on a phone: the portrait shares the first screen with the headline. */
@media (max-width:760px){
  .about-portrait{aspect-ratio:auto;min-height:0;height:min(46svh,400px);max-width:none}
  .about-portrait img{object-position:50% 18%!important}
}
/* Experience: the freelance clients as one quiet line of names, not a wall
   of pills; every company gets the same letter tile. */
.exp-row .co-multi{display:block;font-size:13.5px;line-height:1.7;color:var(--ink-mute)}
.exp-row .co-multi .co-chip{display:inline;padding:0;border:0;border-radius:0;background:none;font-family:var(--sans);font-style:normal;font-size:inherit;color:inherit}
.exp-row .co-multi .co-chip:hover{background:none;color:var(--accent)}
.exp-row .co-multi .co-chip .ext{display:none}
.exp-row .co-multi .co-chip:not(:last-child)::after{content:"\\00a0· ";color:var(--ink-mute)}
/* GitHub: one line on a wide screen: who, how many public repos, the link. */
@media (min-width:761px){
  #github .gh-solo .gh-card{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:20px 40px}
  #github .gh-solo .gh-stats{margin:0;padding:0;border:0}
  #github .gh-solo .gh-profile-link{margin-top:0!important}
}
/* Services: the three focused builds under the price cards get a name, and a
   price that reads as one. */
.addons-title{margin:44px 0 0;text-align:center;font-family:var(--mono);font-size:12px;font-weight:500;letter-spacing:.14em;text-transform:uppercase;color:var(--ink-mute)}
.addon-price{font-family:var(--sans);font-size:17px;font-weight:600;color:var(--accent)}
/* Closing block: the six promises as a 3 × 2 grid on a wide screen, two
   across on a tablet (the German and Spanish lines are long), one column on
   a phone. Columns may shrink and wrap rather than spill past the block. */
@media (min-width:761px){.contact-terms{display:grid;grid-template-columns:repeat(2,minmax(0,max-content));justify-content:center;gap:8px 28px;max-width:none}}
@media (min-width:1100px){.contact-terms{grid-template-columns:repeat(3,minmax(0,max-content))}}
/* Testimonials: the export’s .test>* rule (position:relative) beat the quote
   mark’s own position:absolute, so the 150px glyph took up a block of empty
   space above every quote. It floats behind the text again, at the card’s end
   corner (mirrored in Arabic). */
.test>.test-mark{position:absolute;z-index:0}
[dir=rtl] .test>.test-mark{right:auto;left:18px}
/* Case-study pages on a phone: the breadcrumb sat under the fixed nav. */
@media (max-width:760px){#main > #case:first-child{padding-top:100px}}
/* Home hero on a phone: the four numbers take a third of a screen, not a
   whole one, so the first project shows sooner. */
@media (max-width:760px){
  .hero-stats{margin-top:48px}
  .hero-stat{padding:18px 16px}
  .hero-stat .num{font-size:32px}
  .hero-stat .lbl{margin-top:8px;font-size:10px;letter-spacing:.08em}
}
/* /contact/: the short project form under the channels. */
.pf{margin-top:64px;max-width:760px}
.pf h2{margin:0;font-size:30px;font-weight:500;letter-spacing:-.02em;color:var(--ink)}
.pf-sub{margin:10px 0 0;color:var(--ink-mute)}
.pf form{margin-top:26px;display:grid;grid-template-columns:1fr 1fr;gap:18px}
.pf .full{grid-column:1 / -1}
.pf label{display:block;margin-bottom:8px;font-size:13px;color:var(--ink-mute)}
.pf label .opt{color:var(--ink-dim)}
.pf input,.pf textarea,.pf select{width:100%;padding:13px 14px;border:1px solid var(--line-strong);border-radius:10px;background:var(--bg-elev);color:var(--ink);font:inherit;font-size:15px}
.pf select{min-height:48px}
.pf textarea{min-height:140px;resize:vertical;line-height:1.5}
.pf input:focus,.pf textarea:focus,.pf select:focus{outline:2px solid var(--accent);outline-offset:1px}
.pf form .btn{justify-self:start;grid-column:1 / -1}
.pf-note{grid-column:1 / -1;margin:0;font-size:13px;color:var(--ink-dim)}
.pf .hp{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0,0,0,0);clip-path:inset(50%);opacity:0}
.pf-sent{display:none;margin-top:26px;padding:26px;border:1px solid var(--line-strong);border-radius:var(--radius);background:var(--bg-elev)}
.pf-sent h3{margin:0 0 8px;font-size:22px;font-weight:500;color:var(--ink)}
.pf-sent p{margin:0;color:var(--ink-mute)}
.pf.is-sent form{display:none}
.pf.is-sent .pf-sent{display:block}
@media (max-width:640px){.pf form{grid-template-columns:1fr}}
/* Case study: the link to its engineering write-up. */
.case-writeup{margin:36px 0 0;padding-top:20px;border-top:1px solid var(--line);font-size:15px;color:var(--ink-mute)}
.case-writeup a{color:var(--accent)}
/* Testimonials: the link from a quote to its case study. */
.test-case{align-self:flex-start;font-family:var(--mono);font-size:12px;color:var(--accent);text-decoration:none}
.test-case:hover{text-decoration:underline;text-underline-offset:3px}
/* Home hero: the scroll cue sat on the stats row’s bottom rule. */
@media (min-width:761px){#top{padding-bottom:110px}}
@media (max-width:760px){.contact-terms{display:grid;grid-template-columns:1fr;justify-items:start;width:max-content;max-width:100%}}
/* Arabic is a joined script: letter-spacing pulls its letters apart (the
   export tracks labels at 1–2px and the hero at −6px). None in Arabic. */
[dir=rtl] body,[dir=rtl] body *{letter-spacing:0!important}
/* Arrow icons point the way the text reads. */
[dir=rtl] .arr{transform:scaleX(-1)}
[dir=rtl] .btn:hover .arr{transform:scaleX(-1) translateX(3px)}
${A11Y_CSS}
${switcherCss}
</style>
</head>
<body class="${result.bodyClass}"${bodyDataAttrs ? ' ' + bodyDataAttrs : ''}>
${skipLink(lang)}
${switcher}
<div id="root">${tagClicks(drawBrandMark(result.body, lang, spec.key))}</div>
${enhanceJS ? `<script>${enhanceForVariant(enhanceJS, spec, lang)}</script>` : ''}
<script>${interactivity}</script>
</body>
</html>`;

  // ── Externalize large data: URLs (fonts + images) into cacheable files ────
  // Assets live in the SHARED dist/assets/ folder and are referenced
  // ROOT-ABSOLUTE as /assets/<hash>.<ext> so sub-locale pages (served from
  // /<code>/) resolve them too. The assetSeen map is shared across locales so
  // identical (content-hashed) assets are written once and deduped.
  const { createHash } = await import('node:crypto');
  const EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'font/woff2': 'woff2', 'font/woff': 'woff', 'application/font-woff2': 'woff2' };
  const INLINE_LIMIT = 2048; // bytes of decoded data — below this, leave inline
  await mkdir(path.join(DIST, 'assets'), { recursive: true });
  let assetCount = 0, assetBytes = 0;
  let externalized = html;
  const dataUrlRe = /data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/gi;
  const matches = [...new Set(externalized.match(dataUrlRe) || [])];
  for (const full of matches) {
    const m = /^data:([^;]+);base64,(.*)$/s.exec(full);
    if (!m) continue;
    const mime = m[1].toLowerCase();
    const ext = EXT[mime];
    if (!ext) continue;
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length < INLINE_LIMIT) continue;
    let file = assetSeen.get(full);
    if (!file) {
      let data = buf, outExt = ext;
      if (ext === 'jpg') {
        const webp = await toWebp(browser, buf);
        if (webp && webp.length < buf.length) { data = webp; outExt = 'webp'; }
      }
      const hash = createHash('sha1').update(data).digest('hex').slice(0, 12);
      file = `/assets/${hash}.${outExt}`; // root-absolute
      if (!existsSync(path.join(DIST, file.slice(1)))) {
        await writeFile(path.join(DIST, file.slice(1)), data);
        assetCount++; assetBytes += data.length;
      }
      assetSeen.set(full, file);
    }
    externalized = externalized.split(full).join(file);
  }
  // The owner-supplied case screenshots (CASE_SHOTS) are files at the repo
  // root, not data URLs; they get the same WebP pass, keeping whichever is
  // smaller.
  for (const src of Object.values(CASE_SHOTS)) {
    if (!externalized.includes(`"${src}"`)) continue;
    let file = assetSeen.get(src);
    if (!file) {
      file = src;
      const buf = await readFile(path.join(ROOT, src.slice(1)));
      const webp = /\.jpe?g$/i.test(src) ? await toWebp(browser, buf) : null;
      if (webp && webp.length < buf.length) {
        file = `/assets/${createHash('sha1').update(webp).digest('hex').slice(0, 12)}.webp`;
        if (!existsSync(path.join(DIST, file.slice(1)))) {
          await writeFile(path.join(DIST, file.slice(1)), webp);
          assetCount++; assetBytes += webp.length;
        }
      }
      assetSeen.set(src, file);
    }
    externalized = externalized.split(`"${src}"`).join(`"${file}"`);
  }
  console.log(`  [${lang}] externalized ${assetCount} new asset(s) (${(assetBytes / 1e6).toFixed(2)} MB) to dist/assets/`);

  // ── Rewrite root-relative resource links that would break under /<code>/ ──
  // The CV PDF is referenced relatively (href="Ahmed-Farid-CV.pdf"); under a
  // sub-locale path that resolves to /<code>/Ahmed-Farid-CV.pdf which 404s.
  // Make it root-absolute. Resolves identically for the root English page, so
  // English stays functionally identical. In-page anchors (#work), data: and
  // absolute (http/https//, /...) URLs are left untouched.
  externalized = externalized.replace(
    /(href|src)=("|')(?!https?:|\/\/|\/|#|data:|mailto:|tel:)(Ahmed-Farid-CV\.pdf)\2/gi,
    (_, attr, q, file) => `${attr}=${q}/${file}${q}`
  );

  // ── Minify (best-effort; skip if minifier unavailable) ────────────────────
  let out = externalized;
  try {
    const { minify } = await import('html-minifier-terser');
    out = await minify(externalized, {
      collapseWhitespace: true,
      removeComments: true,
      minifyCSS: true,
      minifyJS: true,
      keepClosingSlash: true,
    });
  } catch {
    console.log('  (html-minifier-terser not present — writing unminified)');
  }

  out = await externalizeCss(out);
  if (lang === 'ar') {
    const arFonts = await arabicWebFontHead();
    out = out.replace('</head>', () => `${arFonts}</head>`);
  }
  await writeFile(path.join(outDir, 'index.html'), out, 'utf8');

  const before = (await import('node:fs')).statSync(loc.src).size;
  const after = Buffer.byteLength(out);
  console.log(`✓ [${lang}] Built ${path.relative(ROOT, path.join(outDir, 'index.html'))}`);
  console.log(`  source export: ${(before / 1e6).toFixed(2)} MB  →  static HTML: ${(after / 1e6).toFixed(3)} MB (+ shared assets, lazy/cacheable)`);

  return { lang, urlPath, htmlPath: path.join(outDir, 'index.html') };
}

async function build() {
  const puppeteer = (await import('puppeteer')).default;

  const locales = await discoverLocales();
  console.log(`→ Locales discovered: ${locales.map((l) => `${l.lang}${l.dir === 'rtl' ? '(rtl)' : ''} → ${l.urlPath}`).join(', ')}`);
  assertPageSpecs(locales);

  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-certificate-errors'],
  });

  // ── One-time shared work (run once, not per locale) ───────────────────────
  console.log('→ Fetching real GitHub data…');
  const ghData = await fetchGitHub();
  console.log(`  publicRepos=${ghData.publicRepos ?? 'n/a'}  followers=${ghData.followers ?? 'n/a'}  calendarDays=${ghData.calendar ? ghData.calendar.length : 'n/a'}  pinned=${ghData.pinned ? ghData.pinned.map((p) => p.name).join(', ') : 'n/a (keeping export cards)'}`);

  console.log('→ Extracting original UI/UX enhancement layer…');
  let enhanceJS = await extractEnhancementLayer();
  console.log(enhanceJS ? `  found (${(enhanceJS.length / 1024).toFixed(1)} KB) — effects preserved` : '  not found — using fallback interactivity only');
  // Default theme = dark for everyone on first visit (export follows OS
  // prefers-color-scheme). Returning visitors' saved choice still wins.
  if (enhanceJS) {
    enhanceJS = enhanceJS.replace(
      /window\.matchMedia\(\s*(["'])\(prefers-color-scheme:\s*light\)\1\s*\)\.matches\s*\?\s*(["'])light\2\s*:\s*(["'])dark\3/g,
      '"dark"'
    );
  }

  // Numbers (home stats, case highlights, about facts) used to count up from
  // zero, so a visitor or a screenshot caught "1+ yrs" or "2+ apps" on the
  // way to the real figure. They now render as written; the selector is
  // pointed at an attribute nothing carries.
  if (enhanceJS) {
    const COUNT_UP = /document\.querySelectorAll\((["'])\.hero-stat \.num,[^"']*\1\)/;
    if (COUNT_UP.test(enhanceJS)) enhanceJS = enhanceJS.replace(COUNT_UP, 'document.querySelectorAll("[data-count-up]")');
    else console.warn('  ⚠ enhancement layer changed shape; numbers may still count up');
  }

  // Same reasoning as the share cards (generated after the pages, below):
  // every page links to the icons, so a missing one is a broken page set.
  try { await generateIcons(browser); } catch (e) { e.fatal = true; e.message = `site icons could not be generated: ${e.message}`; throw e; }

  // ── Per-locale pages (shared assets folder, deduped via assetSeen) ────────
  // One render per locale; every page in PAGE_SPECS is a cut of it.
  const assetSeen = new Map();
  const coverage = [];   // per locale: what the render held, and what each cut kept
  const projects = {};   // slug → { name, tagline, chips } from the English render
  let prices = null;     // the English /services/ price cards, for llms.txt
  for (const loc of locales) {
    const { page, shared } = await renderLocale({ browser, loc, ghData, enhanceJS, locales });
    const snaps = [];
    coverage.push({ lang: loc.lang, shared, snaps });
    try {
      for (const spec of PAGE_SPECS) {
        const snap = await snapshotVariant({ page, spec, lang: loc.lang, locales });
        if (loc.lang === 'en' && snap.project) projects[snap.project.slug] = snap.project;
        if (loc.lang === 'en' && snap.priceCards) prices = snap.priceCards;
        snaps.push({ spec, keptKeys: snap.keptKeys, caseNames: snap.caseNames, faq: snap.faq });
        await writeVariantPage({ loc, spec, shared, snap, locales, enhanceJS, assetSeen, browser });
      }
    } finally {
      await page.close().catch(() => {});
    }
  }

  // HUMAN_COPY entries no page used: the export reworded them. Not fatal (the
  // export's own wording ships), but worth knowing.
  for (const [lang, c] of Object.entries(HUMAN_COPY)) {
    const hits = HUMAN_HITS.get(lang) || new Set();
    const unused = [...Object.keys(c.headings).map((k) => `h:${k}`), ...c.text.map(([f]) => `t:${f}`),
      ...['recs', 'hireAsk', 'rateQ', 'existingQ', 'dataQ'].filter((k) => c[k]).map((k) => `k:${k}`)].filter((k) => !hits.has(k));
    for (const k of unused) console.warn(`  [${lang}] ⚠ human copy not applied (export reworded?): ${k.slice(2)}`);
  }
  for (const [lang, rows] of Object.entries(STUDIO_VOICE)) {
    const hits = HUMAN_HITS.get(lang) || new Set();
    for (const [from] of rows) if (!hits.has(`v:${from}`)) console.warn(`  [${lang}] ⚠ studio voice not applied (text changed?): ${from.slice(0, 70)}`);
  }

  // METRICS.caseStudies must still be what /work/ carries (the flagship
  // pages plus the further case studies).
  for (const { lang, snaps } of coverage) {
    const work = snaps.find((x) => x.spec.key === 'work');
    const more = work ? work.caseNames.length : 0;
    if (String(FLAGSHIP.length + more) !== METRICS.caseStudies.display) {
      throw Object.assign(new Error(`[build] METRICS.caseStudies says ${METRICS.caseStudies.display}, but [${lang}] /work/ carries ${FLAGSHIP.length + more} (${FLAGSHIP.length} flagship + ${more}) — update METRICS.caseStudies in site-facts.mjs`), { fatal: true });
    }
  }

  // ── One-time SEO + static assets ──────────────────────────────────────────
  await copyStaticAssets();

  // Share cards, now that the fonts and screenshots are in dist/. Every page's
  // og:image points at one of them, so a missing card is a broken page set:
  // refuse rather than ship without it.
  console.log('→ Generating share cards…');
  try {
    const fontCss = await ogFontCss();
    const arFontCss = await ogArabicFontCss();
    await generateOgImage(browser, fontCss, arFontCss);
    await generateCaseOgImages(browser, fontCss, projects, arFontCss);
  } catch (e) { e.fatal = true; e.message = `share cards could not be generated: ${e.message}`; throw e; }
  await browser.close();

  await writeInsights();
  await writePrivacy();
  await writeSeoFiles(locales, PAGE_SPECS, projects, prices);

  // ── Verify each built page actually renders ───────────────────────────────
  console.log('→ Verifying built output…');
  const vb = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-certificate-errors'] });
  for (const { loc, spec } of localePages(locales)) {
    const label = spec.suffix ? `${loc.lang} /${spec.suffix}` : loc.lang;
    const vp = await vb.newPage();
    const vErrors = [];
    vp.on('pageerror', (e) => vErrors.push(String(e)));
    // Loaded from file://, so root-absolute /assets/ links (the shared
    // stylesheet, fonts, images) do not resolve here: this checks content,
    // not styling. The internal-links gate proves every /assets/ target exists.
    await vp.goto(pathToFileURL(path.join(loc.outDir, spec.suffix, 'index.html')).href, { waitUntil: 'load', timeout: 60000 });
    const check = await vp.evaluate(() => ({
      text: (document.body.innerText || '').length,
      sections: document.querySelectorAll('section[id]').length,
      imgs: document.querySelectorAll('img').length,
      hasReact: typeof window.React !== 'undefined',
      faq: document.querySelectorAll('.faq-item').length,
    }));
    await vp.close();
    if (check.text < spec.verify.minText || check.sections < spec.verify.minSections) {
      await vb.close();
      throw Object.assign(new Error(`[${label}] Verification failed: text=${check.text} (min ${spec.verify.minText}) sections=${check.sections} (min ${spec.verify.minSections})`), { fatal: true });
    }
    console.log(`  ✓ [${label}] renders: ${check.text} chars, ${check.sections} sections, ${check.imgs} images, ${check.faq} FAQ items, React shipped=${check.hasReact}`);
    if (vErrors.length) console.log(`    ([${label}] ${vErrors.length} non-fatal errors — expected for blocked external assets in CI)`);
  }
  await vb.close();

  // Last gate before the artifact is considered good. Runs against what was
  // actually written to disk, so it catches a correction that was dropped
  // anywhere upstream — a copy edit that stopped matching, a transform that
  // matched nothing, or a stale string that came back with a re-export.
  await applyShellToStandalonePages();
  const pages = await emittedPages();
  // Gates, in order (the two transforms in between are not gates). The PDF
  // check stays last: it is the slowest and the one that needs the checklist
  // source.
  await assertPageInventory(locales, coverage);
  await vendorExternalImages(pages);
  await fixHeadingOutlines(pages);
  await assertA11yBaseline(pages);
  await assertNoForbiddenStrings();
  await assertNoDeadAnchors();
  await assertInternalLinks(pages, locales);
  await assertHeadMeta(locales);
  await assertPageRoles(locales);
  await assertLocaleRouting(locales);
  await assertPublicPdfs();

  console.log(`\n✓ Built ${locales.length} locale page(s); removed React/ReactDOM/Babel-standalone/editor scaffolding.`);
}

try {
  if (!existsSync(SRC)) throw new Error('index.html not found at repo root');
  await build();
} catch (err) {
  refuseBuild(err);
}
