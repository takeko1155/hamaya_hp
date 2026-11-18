// Builds dist/ from src/ + data/*.json. No dependencies.
// Fails (exit 1) on invalid data so a broken update never replaces the live site.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const NEWS_VISIBLE = 3;
const NEWS_MAX = 10; // newest 3 shown + up to 7 under 過去のお知らせ
const NEWS_MAX_AGE_DAYS = 365; // older notices drop off at the next save/build

const errors = [];
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Plain text only (the admin screen rejects URLs). Phone numbers become tap-to-call links.
const linkify = (text) =>
  esc(text)
    .replace(/(?<![\d\/-])(0\d{1,4}-\d{1,4}-\d{3,4})(?![\d-])/g, (tel) => `<a href="tel:${tel}">${tel}</a>`)
    .replace(/\n/g, '<br>');

const fmtDate = (iso) => iso.replaceAll('-', '.');

const todayJst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const daysAgo = (iso) => (Date.parse(todayJst) - Date.parse(iso)) / 86400e3;

// ---------- news ----------
const news = readJson('data/news.json');
if (!Array.isArray(news)) errors.push('news.json: 配列ではありません');
const newsItems = (Array.isArray(news) ? news : [])
  .filter((n, i) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(n.date ?? '')) errors.push(`news[${i}]: 日付が不正です (${n.date})`);
    if (!n.title?.trim()) errors.push(`news[${i}]: タイトルが空です`);
    if (!Array.isArray(n.body)) errors.push(`news[${i}]: body は配列にしてください`);
    // same limits as the admin screen (admin/), checked again here as a safety net
    if ((n.title ?? '').length > 30) errors.push(`news[${i}]: タイトルが30文字を超えています`);
    if ((n.body ?? []).join('').length > 300) errors.push(`news[${i}]: 本文が300文字を超えています`);
    if (/https?:|www\./i.test(`${n.title} ${(n.body ?? []).join(' ')}`)) errors.push(`news[${i}]: URLは入れられません`);
    return true;
  })
  .sort((a, b) => (a.date < b.date ? 1 : -1))
  .filter((n) => !(daysAgo(n.date) > NEWS_MAX_AGE_DAYS))
  .slice(0, NEWS_MAX);

// One line per notice (date + title); the body opens inline. No per-notice pages.
const renderNewsItem = (n) => {
  const paras = (n.body ?? []).filter((p) => p.trim());
  const head = `<time class="news-date" datetime="${esc(n.date)}">${fmtDate(esc(n.date))}</time><span class="news-title">${esc(n.title)}</span>`;
  if (!paras.length) return `\n          <li class="news-item"><div class="news-head">${head}</div></li>`;
  return `
          <li class="news-item">
            <details>
              <summary class="news-head">${head}</summary>
              <div class="news-text">${paras.map((p) => `<p>${linkify(p.trim())}</p>`).join('')}</div>
            </details>
          </li>`;
};

const visible = newsItems.slice(0, NEWS_VISIBLE);
const past = newsItems.slice(NEWS_VISIBLE);
let newsHtml = visible.length
  ? `        <ul class="news-list">${visible.map(renderNewsItem).join('')}\n        </ul>`
  : `        <p class="news-empty">現在お知らせはありません。</p>`;
if (past.length) {
  newsHtml += `
        <details class="news-past">
          <summary>過去のお知らせ（${past.length}件）</summary>
          <ul class="news-list">${past.map(renderNewsItem).join('')}
          </ul>
        </details>`;
}

// ---------- menu ----------
const menu = readJson('data/menu.json');
const groups = Object.entries(menu);
if (!groups.length) errors.push('menu.json: メニューがありません');
for (const [key, g] of groups) {
  if (!g.pages?.length) errors.push(`menu.${key}: ページが0件です`);
  for (const p of g.pages ?? []) {
    if (!fs.existsSync(path.join(SRC, p.src))) errors.push(`menu.${key}: 画像がありません (${p.src})`);
  }
}
const thumbOf = (src) => {
  const t = path.posix.join(path.posix.dirname(src), 'thumb', path.posix.basename(src));
  return fs.existsSync(path.join(SRC, t)) ? t : src;
};

// prefix: path from the page to the site root ("" for /, "../" for /en/)
const renderPages = (g, prefix = '') =>
  (g.pages ?? [])
    .map(
      (p) =>
        `          <li><button type="button" data-full="${prefix}${esc(p.src)}"><img src="${prefix}${esc(thumbOf(p.src))}" alt="${esc(p.alt ?? g.label)}" width="520" height="736" loading="lazy" decoding="async"><span class="cap">${esc(p.alt ?? '')}</span></button></li>`
    )
    .join('\n');

// With a single menu group there is nothing to switch, so render it without tabs.
const singleMenu = groups.length === 1;
const renderMenu = (prefix = '') => singleMenu ? renderSingleMenu(groups[0], prefix) : `      <div class="menu-tabs" role="tablist" aria-label="お品書きの種類">
${groups
  .map(
    ([key, g], i) =>
      `        <button class="menu-tab" type="button" role="tab" id="tab-${key}" aria-controls="panel-${key}" aria-selected="${i === 0}"${i ? ' tabindex="-1"' : ''}>${esc(g.label)}</button>`
  )
  .join('\n')}
      </div>
${groups
  .map(
    ([key, g], i) => `      <div class="menu-panel" id="panel-${key}" role="tabpanel" aria-labelledby="tab-${key}"${i ? ' hidden' : ''}>
${g.note ? `        <p class="menu-panel-note">${esc(g.note)}</p>
` : ''}        <ul class="menu-grid">
${renderPages(g, prefix)}
        </ul>
      </div>`
  )
  .join('\n')}`;

function renderSingleMenu([key, g], prefix) {
  return `      <div class="menu-panel" id="panel-${key}">
${g.note ? `        <p class="menu-panel-note">${esc(g.note)}</p>
` : ''}        <ul class="menu-grid">
${renderPages(g, prefix)}
        </ul>
      </div>`;
}

// ---------- hours (data/hours.json → both pages + structured data) ----------
// The one place to change opening hours and closing days.
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DAY_JA = { Monday: '月', Tuesday: '火', Wednesday: '水', Thursday: '木', Friday: '金', Saturday: '土', Sunday: '日' };
const hours = readJson('data/hours.json');
for (const meal of ['lunch', 'dinner']) {
  const h = hours[meal];
  if (!h) { errors.push(`hours.json: ${meal} がありません`); continue; }
  for (const k of ['open', 'close', 'lastOrder']) {
    if (!/^\d{1,2}:\d{2}$/.test(h[k] ?? '')) errors.push(`hours.json: ${meal}.${k} の時刻が不正です (${h[k]})`);
  }
  if (!Array.isArray(h.closed) || h.closed.some((d) => !DAYS.includes(d))) {
    errors.push(`hours.json: ${meal}.closed は ${DAYS.join(', ')} の配列にしてください`);
    h.closed = [];
  }
  h.closed = DAYS.filter((d) => h.closed.includes(d)); // week order
}
const lunch = hours.lunch ?? { closed: [] };
const dinner = hours.dinner ?? { closed: [] };
// ["Tuesday","Wednesday"] → 火曜日・水曜日 / Tuesdays and Wednesdays
const daysJa = (ds) => ds.map((d) => `${DAY_JA[d]}曜日`).join('・');
const daysEn = (ds) => {
  const p = ds.map((d) => `${d}s`);
  return p.length < 2 ? p.join('') : `${p.slice(0, -1).join(', ')} and ${p.at(-1)}`;
};
const sameClosed = lunch.closed.join() === dinner.closed.join();
const closedJa = (ds) => (ds.length ? `定休日　${daysJa(ds)}` : '定休日なし');
const closedEn = (ds) => (ds.length ? `Closed on ${daysEn(ds)}` : 'Open every day');
const summaryJa = sameClosed
  ? daysJa(lunch.closed) || 'なし'
  : `昼 ${daysJa(lunch.closed) || 'なし'}／夜 ${daysJa(dinner.closed) || 'なし'}`;
const summaryEn = sameClosed
  ? daysEn(lunch.closed) || 'None'
  : `lunch ${daysEn(lunch.closed) || 'none'}, dinner ${daysEn(dinner.closed) || 'none'}`;
const hoursText = {
  '{{LUNCH}}': `${lunch.open} – ${lunch.close}`,
  '{{LUNCH_LO}}': lunch.lastOrder,
  '{{DINNER}}': `${dinner.open} – ${dinner.close}`,
  '{{DINNER_LO}}': dinner.lastOrder,
  '{{CLOSED_JA}}': summaryJa,
  '{{CLOSED_LUNCH_JA}}': closedJa(lunch.closed),
  '{{CLOSED_DINNER_JA}}': closedJa(dinner.closed),
  '{{CLOSED_EN}}': summaryEn,
  '{{CLOSED_NOTE_EN}}': sameClosed ? closedEn(lunch.closed) : `Closed: ${summaryEn}`,
  '{{CLOSED_LUNCH_EN}}': closedEn(lunch.closed),
  '{{CLOSED_DINNER_EN}}': closedEn(dinner.closed),
};
const openDays = (h) => DAYS.filter((d) => !h.closed.includes(d));

// ---------- structured data ----------
const jsonld = {
  '@context': 'https://schema.org',
  '@type': 'Restaurant',
  name: '浜屋',
  alternateName: '活魚料理・うに釜めし 浜屋',
  url: 'https://hamaya-senzaki.com/',
  image: 'https://hamaya-senzaki.com/assets/img/uni-kamameshi.webp',
  telephone: '+81-837-26-1436',
  servesCuisine: ['和食', '海鮮料理', '釜めし'],
  acceptsReservations: true,
  address: {
    '@type': 'PostalAddress',
    postalCode: '759-4106',
    addressRegion: '山口県',
    addressLocality: '長門市',
    streetAddress: '仙崎4137-5',
    addressCountry: 'JP',
  },
  geo: { '@type': 'GeoCoordinates', latitude: 34.38858, longitude: 131.20038 },
  sameAs: ['https://www.instagram.com/hamaya_senzaki/'],
  openingHoursSpecification: [
    { '@type': 'OpeningHoursSpecification', dayOfWeek: openDays(lunch), opens: lunch.open, closes: lunch.close },
    { '@type': 'OpeningHoursSpecification', dayOfWeek: openDays(dinner), opens: dinner.open, closes: dinner.close },
  ],
};

// ---------- output ----------
if (errors.length) {
  console.error('ビルドを中止しました:\n- ' + errors.join('\n- '));
  process.exit(1);
}

const version = Date.now().toString(36);
const SITE = 'https://hamaya-senzaki.com/';
// The English page (/en/) has no news: notices are written in Japanese only.
// Its menu uses the same images, so it follows the shop's updates automatically.
const hreflang = [
  `<link rel="alternate" hreflang="ja" href="${SITE}">`,
  `<link rel="alternate" hreflang="en" href="${SITE}en/">`,
  `<link rel="alternate" hreflang="x-default" href="${SITE}">`,
].join('\n');
const renderPage = (file, prefix, extra = {}) => {
  let out = fs
    .readFileSync(path.join(SRC, file), 'utf8')
    .replace('<!--HREFLANG-->', hreflang)
    .replace('<!--MENU-->', renderMenu(prefix))
    // NOINDEX=1 while the site is a preview, so search engines don't index the draft
    .replace('<!--ROBOTS-->', process.env.NOINDEX ? '<meta name="robots" content="noindex, nofollow">' : '')
    .replaceAll('{{VERSION}}', version);
  for (const [marker, value] of Object.entries(hoursText)) out = out.replaceAll(marker, value);
  for (const [marker, value] of Object.entries(extra)) out = out.replace(marker, value);
  const left = out.match(/\{\{[A-Z_]+\}\}/g);
  if (left) {
    console.error(`ビルドを中止しました: ${file} に置き換えられていない ${[...new Set(left)].join(' ')} があります`);
    process.exit(1);
  }
  return out;
};
const html = renderPage('index.html', '', {
  '<!--NEWS-->': newsHtml,
  '<!--JSONLD-->': `<script type="application/ld+json">${JSON.stringify(jsonld)}</script>`,
});
const htmlEn = renderPage('en/index.html', '../');

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });
fs.cpSync(path.join(SRC, 'assets'), path.join(DIST, 'assets'), { recursive: true });
// favicon.ico etc. must sit at the site root (Google's search-result icon looks for /favicon.ico)
fs.cpSync(path.join(SRC, 'static'), DIST, { recursive: true });
fs.writeFileSync(path.join(DIST, 'index.html'), html);
fs.mkdirSync(path.join(DIST, 'en'), { recursive: true });
fs.writeFileSync(path.join(DIST, 'en', 'index.html'), htmlEn);
fs.writeFileSync(path.join(DIST, '.nojekyll'), '');

// Old WordPress URLs (/?p=…, /wp-content/…) land here after the move.
// BASE_PATH is the site's root path: "/" on hamaya-senzaki.com, "/hamaya_hp/" on the github.io preview.
const base = process.env.BASE_PATH || '/';
fs.writeFileSync(
  path.join(DIST, '404.html'),
  `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>ページが見つかりません｜浜屋</title>
<style>
  body { margin: 0; min-height: 100svh; display: grid; place-items: center; background: #0e0e0e; color: #fff;
    font-family: "Yu Mincho", "Hiragino Mincho ProN", serif; letter-spacing: .1em; text-align: center; }
  h1 { font-size: 20px; font-weight: 500; margin: 0 0 12px; }
  p { font-size: 14px; color: #bbb; margin: 0 0 32px; line-height: 2; }
  a { color: #fff; text-underline-offset: 6px; }
</style>
</head>
<body>
<main>
  <h1>ページが見つかりません</h1>
  <p>ホームページを新しくしたため、<br>お探しのページは移動または削除されました。</p>
  <a href="${base}">浜屋 トップページへ</a>
</main>
</body>
</html>
`
);

// While NOINDEX is set (preview) keep crawlers out entirely; otherwise point them at the sitemap.
fs.writeFileSync(
  path.join(DIST, 'robots.txt'),
  process.env.NOINDEX
    ? 'User-agent: *\nDisallow: /\n'
    : 'User-agent: *\nAllow: /\n\nSitemap: https://hamaya-senzaki.com/sitemap.xml\n'
);
fs.writeFileSync(
  path.join(DIST, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://hamaya-senzaki.com/</loc><lastmod>${todayJst}</lastmod></url>
  <url><loc>https://hamaya-senzaki.com/en/</loc><lastmod>${todayJst}</lastmod></url>
</urlset>
`
);
console.log(`built dist/ — news ${newsItems.length}, menu ${groups.map(([k, g]) => `${k}:${g.pages.length}`).join(' ')}`);
