/**
 * 浜屋 ホームページ管理（お知らせ・お品書き）
 *
 * Google Apps Script の Web アプリ。開いた人の Google アカウントを確認し、
 * 許可された人だけが data/news.json・data/menu.json・メニュー画像・お知らせの写真を
 * GitHub に直接コミットできる（営業時間 data/hours.json も）。push で Cloudflare（Workers Builds）が動いてサイトに反映される。
 *
 * スクリプト プロパティ:
 *   GITHUB_TOKEN  … takeko1155/hamaya_hp の Contents を読み書きできる fine-grained トークン
 */

const REPO = 'takeko1155/hamaya_hp';
const BRANCH = 'main';
const SITE_URL = 'https://hamaya-senzaki.com/';
// Who may edit. The repository is public, so addresses are stored only as SHA-256 hashes
// (of the lower-case address) with a label; neither the code nor commits reveal them.
// To add someone: node -e "console.log(require('crypto').createHash('sha256').update('x@gmail.com').digest('hex'))"
const EDITORS = {
  '1dec0b6f42c5aa1831654ad6f1faa17d6c8c3b0d225e9b2c4ea18c6c5127c0a0': '管理者',
  'a4f8dcbfd980af636dbbfdb5fcc0d3f734799b349983468099f209050790eeb0': 'お店',
};
// author/committer of every save: GitHub's no-reply address, never a real one
const COMMIT_IDENTITY = { name: 'hamaya-admin', email: 'takeko1155@users.noreply.github.com' };

const NEWS_PATH = 'data/news.json';
const MENU_PATH = 'data/menu.json';
const HOURS_PATH = 'data/hours.json';
const MENU_DIR = 'src/assets/menu'; // full images; thumbnails live in MENU_DIR/thumb
const NEWS_DIR = 'src/assets/news'; // one optional photo per notice
// Menu sections, in the order the site shows them. An empty section is hidden on the site.
const MENU_GROUPS = [
  { key: 'main', label: 'お食事' },
  { key: 'morning', label: '朝' },
  { key: 'night', label: '夜' },
];

// Opening-hours slots, in display order. A slot that is switched off is left out of hours.json.
const MEALS = [
  { key: 'morning', label: '朝' },
  { key: 'lunch', label: '昼' },
  { key: 'dinner', label: '夜' },
];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const LIMITS = { newsMax: 30, title: 30, body: 300, pages: 30, alt: 30, imageBytes: 1.5 * 1024 * 1024 };

// ---------- web app ----------

function doGet() {
  const email = currentEmail_();
  const allowed = Boolean(editorLabel_(email));
  const t = HtmlService.createTemplateFromFile('index');
  t.allowed = allowed;
  t.email = email;
  t.limits = LIMITS;
  t.siteUrl = SITE_URL;
  t.groups = MENU_GROUPS;
  t.meals = MEALS;
  return t
    .evaluate()
    .setTitle('浜屋 ホームページ管理')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Everything the screen needs: current news, menu pages (with image URLs) and the commit they came from. */
function loadData() {
  assertAllowed_();
  const head = headCommit_();
  const news = JSON.parse(readFile_(NEWS_PATH, head.sha));
  const menu = JSON.parse(readFile_(MENU_PATH, head.sha));
  const hours = JSON.parse(readFile_(HOURS_PATH, head.sha));
  const raw = `https://raw.githubusercontent.com/${REPO}/${head.sha}/src/`;
  const pages = [];
  for (const g of MENU_GROUPS) {
    for (const p of (menu[g.key] && menu[g.key].pages) || []) {
      pages.push({
        group: g.key,
        src: p.src,
        alt: p.alt || '',
        thumb: raw + p.src.replace(/([^/]+)$/, 'thumb/$1'),
        full: raw + p.src,
      });
    }
  }
  return {
    baseSha: head.sha,
    news: news.map((n) => ({
      date: n.date,
      title: n.title,
      body: (n.body || []).join('\n\n'),
      image: n.image || '',
      imageUrl: n.image ? raw + n.image : '',
    })),
    pages,
    hours,
  };
}

/**
 * Replace the whole news list.
 * Each item's image is '' (none), the path of a photo it already has, or {data} (a new base64 JPEG
 * already resized in the browser).
 * @param {{date:string,title:string,body:string,image:(string|{data:string})}[]} items
 * @param {string} baseSha commit the screen was loaded from (detects edits made elsewhere)
 */
function saveNews(items, baseSha) {
  const editor = assertAllowed_();
  if (!Array.isArray(items) || items.length > LIMITS.newsMax) throw new Error(`お知らせは${LIMITS.newsMax}件までです。`);
  const current = JSON.parse(readFile_(NEWS_PATH, baseSha));
  const existing = new Set(current.map((n) => n.image).filter(Boolean));
  const kept = new Set();
  const changes = [];
  const stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd-HHmmss');
  const clean = items.map((it, i) => {
    const no = `${i + 1}件目`;
    const date = String(it.date || '');
    if (!isValidDate_(date)) throw new Error(`${no}：日付を選んでください。`);
    const title = plain_(it.title).replace(/\n/g, ' ').trim();
    if (!title) throw new Error(`${no}：タイトルを入力してください。`);
    if (title.length > LIMITS.title) throw new Error(`${no}：タイトルは${LIMITS.title}文字までです。`);
    const body = plain_(it.body).trim();
    if (body.length > LIMITS.body) throw new Error(`${no}：本文は${LIMITS.body}文字までです。`);
    if (hasUrl_(title + body)) throw new Error(`${no}：リンク（URL）は入れられません。`);
    const item = { date, title, body: body ? body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean) : [] };
    const img = it.image;
    if (img && typeof img === 'object') {
      const name = `news-${stamp}-${i + 1}.jpg`;
      changes.push({ path: `${NEWS_DIR}/${name}`, bytes: jpegBytes_(img.data, no) });
      item.image = `assets/news/${name}`;
    } else if (img) {
      if (!existing.has(img)) throw new Error(`${no}：写真が見つかりません。画面を読み込み直してください。`);
      kept.add(img);
      item.image = img;
    }
    return item;
  });
  clean.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  // photos no longer used are removed (GitHub history keeps them as a backup)
  for (const src of existing) {
    if (!kept.has(src)) changes.push({ path: `src/${src}`, remove: true });
  }
  changes.push({ path: NEWS_PATH, text: JSON.stringify(clean, null, 2) + '\n' });
  const sha = commit_(baseSha, `お知らせを更新（${editor}）`, changes);
  return { ok: true, sha };
}

/**
 * Replace the menu page list.
 * Each page is either an existing one ({src, alt, group}) or a new upload ({image:{full,thumb}, alt, group}),
 * where full/thumb are base64 JPEGs already resized in the browser and group is a MENU_GROUPS key.
 */
function saveMenu(pages, baseSha) {
  const editor = assertAllowed_();
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('お品書きは1ページ以上必要です。');
  if (pages.length > LIMITS.pages) throw new Error(`お品書きは${LIMITS.pages}ページまでです。`);

  const current = JSON.parse(readFile_(MENU_PATH, baseSha));
  const existing = new Set();
  for (const g of MENU_GROUPS) ((current[g.key] && current[g.key].pages) || []).forEach((p) => existing.add(p.src));
  const groupKeys = MENU_GROUPS.map((g) => g.key);
  const changes = [];
  const kept = new Set();
  const stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd-HHmmss');

  const next = pages.map((p, i) => {
    const no = `${i + 1}ページ目`;
    const alt = plain_(p.alt).replace(/\n/g, ' ').trim();
    if (alt.length > LIMITS.alt) throw new Error(`${no}：ページ名は${LIMITS.alt}文字までです。`);
    if (hasUrl_(alt)) throw new Error(`${no}：リンク（URL）は入れられません。`);
    if (!groupKeys.includes(p.group)) throw new Error(`${no}：区分を選んでください。`);
    const group = p.group;

    if (p.image) {
      const full = jpegBytes_(p.image.full, no);
      const thumb = jpegBytes_(p.image.thumb, no);
      const name = `menu-${stamp}-${i + 1}.jpg`;
      changes.push({ path: `${MENU_DIR}/${name}`, bytes: full });
      changes.push({ path: `${MENU_DIR}/thumb/${name}`, bytes: thumb });
      return { group, src: `assets/menu/${name}`, alt };
    }
    if (!existing.has(p.src)) throw new Error(`${no}：画像が見つかりません。画面を読み込み直してください。`);
    kept.add(p.src);
    return { group, src: p.src, alt };
  });

  // images no longer used are removed (GitHub history keeps them as a backup)
  for (const src of existing) {
    if (kept.has(src)) continue;
    changes.push({ path: `src/${src}`, remove: true });
    changes.push({ path: `src/${src.replace(/([^/]+)$/, 'thumb/$1')}`, remove: true });
  }

  const menu = {};
  for (const g of MENU_GROUPS) {
    menu[g.key] = { label: g.label, pages: next.filter((p) => p.group === g.key).map((p) => ({ src: p.src, alt: p.alt })) };
  }
  changes.push({ path: MENU_PATH, text: JSON.stringify(menu, null, 2) + '\n' });
  const sha = commit_(baseSha, `お品書きを更新（${editor}）`, changes);
  return { ok: true, sha };
}

/**
 * Replace the opening hours.
 * @param {Object<string, {open:string, close:string, lastOrder?:string, closed:string[]}|null>} hours
 *   keyed by MEALS key; null (or missing) = not open in that slot. Times are "HH:MM".
 */
function saveHours(hours, baseSha) {
  const editor = assertAllowed_();
  const out = {};
  for (const m of MEALS) {
    const h = hours && hours[m.key];
    if (!h) continue;
    const open = time_(h.open, `${m.label}の開店`);
    const close = time_(h.close, `${m.label}の閉店`);
    if (minutes_(open) >= minutes_(close)) throw new Error(`${m.label}：閉店の時刻は開店より後にしてください。`);
    const slot = { open, close };
    if (h.lastOrder) {
      const lo = time_(h.lastOrder, `${m.label}のラストオーダー`);
      if (!(minutes_(open) < minutes_(lo) && minutes_(lo) <= minutes_(close))) {
        throw new Error(`${m.label}：ラストオーダーは営業時間の中にしてください。`);
      }
      slot.lastOrder = lo;
    }
    if (!Array.isArray(h.closed) || h.closed.some((d) => DAYS.indexOf(d) < 0)) throw new Error(`${m.label}：定休日が正しくありません。`);
    if (h.closed.length === DAYS.length) throw new Error(`${m.label}：毎日休みになっています。営業しない時間帯は「営業する」を外してください。`);
    slot.closed = DAYS.filter((d) => h.closed.indexOf(d) >= 0);
    out[m.key] = slot;
  }
  if (!Object.keys(out).length) throw new Error('営業する時間帯を1つ以上選んでください。');
  const text = JSON.stringify(out, null, 2) + '\n';
  const sha = commit_(baseSha, `営業時間を更新（${editor}）`, [{ path: HOURS_PATH, text }]);
  return { ok: true, sha };
}

/** "07:30" / "7:30" → "7:30" (hours without a leading zero, as shown on the site). */
function time_(v, what) {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(String(v || ''));
  if (!m || +m[1] > 24) throw new Error(`${what}の時刻を入れてください。`);
  return `${+m[1]}:${m[2]}`;
}
function minutes_(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

// ---------- validation helpers ----------

function currentEmail_() {
  return (Session.getActiveUser().getEmail() || '').toLowerCase();
}

function editorLabel_(email) {
  if (!email) return '';
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email, Utilities.Charset.UTF_8);
  const hex = digest.map((b) => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
  return EDITORS[hex] || '';
}

/** Throws unless the current user is an editor; returns their label (管理者 / お店). */
function assertAllowed_() {
  const label = editorLabel_(currentEmail_());
  if (!label) throw new Error('このアカウントには編集の権限がありません。');
  return label;
}

function isValidDate_(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

// control / zero-width / bidi characters (built from a string: Apps Script's parser
// rejects U+2028 inside a regex literal)
const INVISIBLE_ = new RegExp('[\\u0000-\\u0009\\u000B-\\u001F\\u007F\\u200B-\\u200F\\u2028-\\u202E]', 'g');

/** Text only: normalise newlines, drop control characters, collapse long blank runs. */
function plain_(v) {
  return String(v == null ? '' : v)
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE_, '')
    .replace(/\n{3,}/g, '\n\n');
}

function hasUrl_(s) {
  return /https?:|www\.|[a-z0-9-]+\.(com|jp|net|org|io|me|co)\b/i.test(s);
}

function jpegBytes_(b64, no) {
  let bytes;
  try {
    bytes = Utilities.base64Decode(String(b64 || ''));
  } catch (e) {
    throw new Error(`${no}：画像を読み込めませんでした。`);
  }
  const isJpeg = bytes.length > 3 && (bytes[0] & 0xff) === 0xff && (bytes[1] & 0xff) === 0xd8;
  if (!isJpeg) throw new Error(`${no}：画像の形式が正しくありません。`);
  if (bytes.length > LIMITS.imageBytes) throw new Error(`${no}：画像が大きすぎます。`);
  return bytes;
}

// ---------- GitHub (Git Data API) ----------

function gh_(method, path, body) {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('GitHub の設定がまだです（管理者に連絡してください）。');
  const res = UrlFetchApp.fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method,
    contentType: 'application/json',
    payload: body ? JSON.stringify(body) : undefined,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code >= 300) {
    const err = new Error(`GitHub ${method} ${path} → ${code}: ${text.slice(0, 200)}`);
    err.status = code;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

function headCommit_() {
  const ref = gh_('get', `/git/ref/heads/${BRANCH}`);
  const commit = gh_('get', `/git/commits/${ref.object.sha}`);
  return { sha: commit.sha, tree: commit.tree.sha };
}

function readFile_(path, sha) {
  const f = gh_('get', `/contents/${encodeURI(path)}?ref=${sha}`);
  return Utilities.newBlob(Utilities.base64Decode(f.content.replace(/\n/g, ''))).getDataAsString('UTF-8');
}

/**
 * One commit with all changes. Refuses if main moved since the screen loaded,
 * so two people editing at once never silently overwrite each other.
 */
function commit_(baseSha, message, changes) {
  const head = headCommit_();
  if (head.sha !== baseSha) {
    throw new Error('ほかの場所で更新されています。画面を読み込み直してから、もう一度保存してください。');
  }
  const tree = changes.map((c) => {
    if (c.remove) return { path: c.path, mode: '100644', type: 'blob', sha: null };
    const blob = c.bytes
      ? gh_('post', '/git/blobs', { content: Utilities.base64Encode(c.bytes), encoding: 'base64' })
      : gh_('post', '/git/blobs', { content: c.text, encoding: 'utf-8' });
    return { path: c.path, mode: '100644', type: 'blob', sha: blob.sha };
  });
  const newTree = gh_('post', '/git/trees', { base_tree: head.tree, tree });
  const commit = gh_('post', '/git/commits', {
    message,
    tree: newTree.sha,
    parents: [head.sha],
    author: COMMIT_IDENTITY,
    committer: COMMIT_IDENTITY,
  });
  gh_('patch', `/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: false });
  return commit.sha;
}
