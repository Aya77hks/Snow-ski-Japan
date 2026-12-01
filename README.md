# スキー積雪マップ / Japan Ski Snow Map

スキー・スノーボードに行く時期や場所に迷っている人が、「○月に雪が多いのはどの地域か」「この地点は年ごとにどれくらい変わるか」を地図で探せる静的サイトです。

- 日本地図上に気象庁の積雪観測点を表示し、月最深積雪を **円の大きさと色** で表します
- **月スライダー(12月〜4月)** と、**30シーズンの平均 / 特定のシーズン** の切り替え
- 観測点をクリックすると、**シーズンごとの推移の折れ線グラフ**(欠測は空白のまま)
- 「その月におすすめのスキー場」の一覧(近くの観測点の積雪が多い順)
- スキー場をクリックすると、営業期間・営業時間・ナイター・リフト1日券・コース数・難易度の割合・スノーボード可否・東京からのアクセスを表示(すべて公式サイトの出典URL付き)
- 日本語 / English 切り替え、スマホ対応、URL で表示状態を共有可能(例: `#m=2&r=naeba`)

## データの出典

| データ | 出典 | 取得日 |
|---|---|---|
| 月最深積雪(月別値)、観測点の位置・標高 | 気象庁「過去の気象データ・ダウンロード」 https://www.data.jma.go.jp/risk/obsdl/index.php | 2026-12-01 05:56(日本時間) |
| 観測点の英語名 | 気象庁 アメダス地点情報 (amedastable.json) | 同上 |
| スキー場の情報 | 各スキー場・運営会社の公式サイト(項目ごとの出典URLは `raw/resorts/*.json` とサイト上の各スキー場の「出典」) | 2026-11-30 |
| スキー場の位置 | 公式サイトの住所を国土地理院の住所検索で変換。住所では市町村までしか分からない場合のみ OpenStreetMap Nominatim(© OpenStreetMap contributors) | 2026-11-30 |
| 背景地図 | 地理院タイル(淡色地図) | — |

気象庁のデータは「気象庁ホームページについて」の利用規約に従い、出典を記載し、加工したことを明記しています。

## データの扱い(推測・補間はしない)

- 使う値: 気象庁の品質情報が **8(正常値)** と **5(準正常値)** のものだけ。4(資料不足値)・2(疑問値)・1(欠測)は空白にする
- 「現象なし」は 0 cm として扱う
- シーズン: 12月はその冬に含める(2025/26 = 2025年12月〜2026年4月)。対象は 1996/97〜2025/26 の30シーズン
- 平均: 値のあるシーズンが10以上ある観測点だけ表示
- 均質番号が変わった時期(観測場所の移転など)は、グラフに縦の点線で表示
- スキー場のおすすめ順は「最寄りの積雪観測点(30 km 以内)の値」。スキー場そのものの積雪ではないことを画面に明記
- リフト1日券は全スキー場で同じ基準の「最安〜最高」: 大人の通常1日券(窓口価格)の、期間・曜日による違い。Web割引・早割・会員価格・オープン記念などの特別料金は含めない。各スキー場の範囲と根拠は `raw/resorts_ticket_range.json`(元の収集データ `raw/resorts/*.json` はそのまま残している)
- 「平均オープンコース数」は公開データが見つからないため表示しない(代わりに「営業期間」)
- 「スキーヤーとスノーボーダーの割合」は、公式サイトで公表しているスキー場(白馬八方尾根)だけ表示し、それ以外は「スノーボード可否」を表示
- 公式サイトで名称が変わっていたスキー場は、現在の名称で表示し旧名称を併記(`raw/resorts_rename.json`)

## ファイル構成

```
index.html, css/style.css, js/app.js, js/i18n.js   サイト本体
data/snow.json, data/resorts.json                  サイトが読むデータ(scripts で生成)
raw/                                               取得した元データ(気象庁CSV、スキー場ごとのJSONなど)
raw/obsdl_request.json                             気象庁ツールの「検索条件を読み込む」で同じ条件を再現できるファイル
scripts/fetch_jma.ps1                              気象庁から元データを取得
scripts/build_data.ps1                             raw → data/snow.json
scripts/build_resorts.ps1                          raw/resorts → data/resorts.json(位置の変換を含む)
scripts/serve.ps1                                  手元で確認するための簡易サーバー
PROMPTS.md                                         AI への指示の記録(課題の AI statement 用)
how-claude-built-this.html                         AI statement(地図ページのフッターからリンク。印刷すると PDF と同じ2ページ)
AI_statement.pdf                                   上のページを PDF にしたもの(ページ内からダウンロードできる)
```

## 手元で動かす(Windows PowerShell 5.1)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\serve.ps1
```

ブラウザで http://localhost:8765/ を開きます。(`index.html` を直接開くと、ブラウザの制限でデータを読み込めません。)

データを作り直す場合:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fetch_jma.ps1
powershell -ExecutionPolicy Bypass -File scripts\build_data.ps1
powershell -ExecutionPolicy Bypass -File scripts\build_resorts.ps1
```

`fetch_jma.ps1` は気象庁のサーバーにリクエストを送ります(地点一覧で約60回、積雪CSVで1回)。気象庁は自動化ツールによる過度のアクセスを控えるよう求めているので、何度も実行しないでください。

## GitHub Pages で公開する

1. このフォルダの中身を GitHub のリポジトリに置く(`raw/` も含めると、データの出どころを確認できます)
2. リポジトリの Settings → Pages → Build and deployment で「Deploy from a branch」、ブランチ `main`、フォルダ `/ (root)` を選ぶ
3. 数分後に表示される URL で公開されます

## 使っているライブラリ

- [Leaflet](https://leafletjs.com/) 1.9.4(BSD-2-Clause)
- [Chart.js](https://www.chartjs.org/) 4.4.1(MIT)

## 注意

- 観測点の多くは町や谷にあり、スキー場の山の上の積雪とは違います
- 料金・営業時間・営業期間は 2026/27 シーズンの情報です(一部は前シーズンの情報で、画面に明記)。最新の情報は各スキー場の公式サイトで確認してください
- 地図の地名(地理院タイル)は英語表示でも日本語のままです
