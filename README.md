# 浜屋 ホームページ

活魚料理・うに釜めし 浜屋（山口県長門市仙崎）の静的サイト。Cloudflare Workers（静的アセット、Worker 名 `hamaya-hp`）で公開。

- `src/` … ページのテンプレート・CSS・JS・画像
- `src/en/index.html` … 英語ページ（`/en/`）。お知らせは載せず、お品書きは日本語ページと同じ画像。
  住所・電話・紹介文を変えたときは、こちらも手で直す
- `data/hours.json` … 営業時間・ラストオーダー・定休日（朝・昼・夜ごと。営業しない時間帯とラストオーダーは省略可）。
  管理画面の「営業時間」からも変えられる。ここだけ直せば
  日本語ページ・英語ページ・Google 向けの店舗情報（JSON-LD）に反映される。
  定休日は `"Tuesday"` のように英語の曜日名で書く
- `data/news.json` … お知らせ（写真は任意で1枚、`src/assets/news/`）。サイトではタップでポップアップ表示
- `data/menu.json` … お品書き（画像）。区分 `main`（お食事）・`morning`（朝）・`night`（夜）を
  この順に見出しで区切って表示し、ページが0枚の区分は出さない
- `scripts/build.mjs` … `data/` を差し込んで `dist/` を生成（依存なし）

```bash
node scripts/build.mjs
```

`main` への push で、Cloudflare の Workers Builds（GitHub 連携）が
`node scripts/build.mjs` → `npx wrangler deploy` を実行して自動公開する（設定は `wrangler.jsonc`）。
DNS は Cloudflare（ネームサーバーは Xserver Domain で Cloudflare に向けている）。
`http://` と `www` は Cloudflare 側の設定で `https://hamaya-senzaki.com/` へ 301 転送。
