# PySlides

[English](README.md) | [한국어](README.ko.md) | [日本語](README.ja.md)

PySlides は、Beamer の Singapore テーマと seagull カラーテーマに倣ったスタイルのインタラクティブなスライドエンジンです。スライドは Python で書き、ブラウザで発表します。

- スライドは Python のオブジェクトとして書きます。数式は LaTeX で、同梱の KaTeX が組版します。
- インタラクティブなコンポーネントを使えます。スライダー、ボタン、グラフ、Three.js の 3D を入れられます。
- クリックステップ(steps)を設定できます。発表者のクリックで、コントロールが決めた値まで滑らかに動きます。
- PDF に書き出すと、すべてのスライドとすべてのステップが 1 ページずつ入ります。文字を選択できるベクター PDF も作れます。
- `check` コマンドは、すべての状態のスクリーンショットを撮り、はみ出し、LaTeX エラー、JavaScript エラーを検査します。

## スクリーンショット

| タイトルスライド | インタラクティブなコントロール |
|---|---|
| ![デモ発表のタイトルスライド](docs/images/demo-title.png) | ![デモ発表のスライダーとライブチャート](docs/images/demo-interactive.png) |

| Three.js の 3D | KaTeX の数式 |
|---|---|
| ![デモ発表の 3D シーン](docs/images/demo-3d.png) | ![デモ発表の数式](docs/images/demo-math.png) |

## クイックスタート

```bash
git clone https://github.com/BongHwi/pyslides-public.git
cd pyslides-public
python3 -m pyslides serve demo           # http://127.0.0.1:8765/
python3 -m pyslides new my-talk --title "My talk"
python3 -m pyslides serve my-talk
```

執筆ガイド: [AUTHORING.md](AUTHORING.md)(英語)、[AUTHORING.ko.md](AUTHORING.ko.md)(韓国語)。

## 必要な環境

- ビルドと発表には Python 3.11 以上が必要です(3.11 と 3.12 で確認しました)。
- `check`、`pdf`、テストには Node.js 18 以上が必要です。依存パッケージと Playwright 用の Chromium もインストールします。

```bash
npm ci
npx playwright install chromium
```

- `npm test` と `pdf --vector` のフォント検査には poppler-utils(`pdffonts`、`pdftotext`)が必要です。Debian や Ubuntu では `sudo apt install poppler-utils` で入ります。

発表だけなら Python だけで足ります。Playwright がブラウザを見つけられないときは、`PYSLIDES_BROWSER_EXECUTABLE` に chromium の実行ファイルのパスを指定します。

## コマンド

```bash
python3 -m pyslides new my-talk --title "My talk"        # create decks/my-talk from the template
python3 -m pyslides list                                  # list the decks
python3 -m pyslides serve my-talk                         # build and present at http://127.0.0.1:8765/
python3 -m pyslides build my-talk                         # build only (reloads the browser if a server is running)
python3 -m pyslides check my-talk                         # screenshot every slide and step -> decks/my-talk/export/check/index.html
python3 -m pyslides pdf my-talk                           # decks/my-talk/export/my-talk.pdf
python3 -m pyslides pdf my-talk --vector                  # selectable text, vector figures, PDF links (canvas/WebGL stays an image)
```

すべてのサブコマンドに `--help` があります。`serve` は `--port`、`--host`、`--no-browser`、`--no-pdf`、`--no-watch`、`check` と `pdf` は `-o`、`pdf` は `--scale`、`build`、`serve`、`check`、`pdf` は `--profile` を受け付けます。オプションの詳細は執筆ガイドにあります。

## デモ発表

`decks/demo` は PySlides を紹介する発表で、すべての機能を 1 回以上使っています。Three.js のタイトルグラフィックがあるタイトルスライド、インライン数式とディスプレイ数式、図と表、ステップカードと比較カード、スライダー・ボタン・クリックステップ、worker によるライブ計算、OrbitControls の 3D、ダイヤルのスライド、韓国語と日本語の文章、独自レイアウト、発表者ノートが入っています。

```bash
python3 -m pyslides serve demo
```

## 機能一覧

発表用に独自のコードを書く前に、エンジンがすでに備えている機能か確かめてください。各行から執筆ガイド(英語)の該当節に移れます。

| 機能 | 使い方 | ガイド |
|---|---|---|
| クリックステップ | `steps=(step(move(...)), step(choose(...)), step(press(...)), step(click(...)))`。← で一つずつ戻る | [Click steps](AUTHORING.md#click-steps-steps) |
| レーザーキュー | `Slide(..., laser=(LaserCue(step, selector, x, y, rx, ry),))`。そのステップで赤い点が対象を回る。ツールバーのチェックボックスで切れる | [Laser cues](AUTHORING.md#laser-cues-and-related-slides) |
| 関連スライド | `Slide(..., related=(("backup-id", "名前"),))`。バックアップへのリンクと、元のステップに戻る **Return** | [Laser cues](AUTHORING.md#laser-cues-and-related-slides) |
| つながる遷移 | プラグインの `onLeave(slide, {to, direction})` / `onShow(slide, {from, direction})` と `/controls.js` の `rectIn(el)`、`flyFrom(el, rect)`。物体が次のスライドへ続く | [Interactive components](AUTHORING.md#interactive-components) |
| 図中心のレイアウト | `layout="figure-wide"`。図の列がコントロール列の 1.85 倍 | [Layouts](AUTHORING.md#layouts) |
| 大きな文字 | `Deck.theme={"text_size": "large"}`。会議室のプロジェクターやスマートフォン向け | [Deck](AUTHORING.md#deck) |
| キャプション・eyebrow なし | 図のタイトルと説明が空なら `Figure:` 行は出ず、eyebrow が空なら隙間も残らない | [Slide](AUTHORING.md#slide) |
| スクロールする表 | `table(..., height=400)` | [Blocks](AUTHORING.md#blocks) |
| レーザーポインター | L を押している間はマウス位置に赤い点。L を短く押すか **レーザー** ボタンで出したままにできる。その間ドラッグで赤い線を描け、L をもう一度押すか Escape で線ごと消える | [Keys during the talk](AUTHORING.md#keys-during-the-talk) |
| タッチ | スワイプか画面の外側 1/4 のタップで移動。ボタンが指の大きさに近づく | [Keys during the talk](AUTHORING.md#keys-during-the-talk) |
| クリッカーとダイヤル | PageDown/PageUp でステップを進める。`Slide(..., dial="id")` で range input を回したり動画を前後に送る | [Dial](AUTHORING.md#dial-grab-and-turn) |
| 3D | `/vendor/three/` の Three.js、`OrbitControls`、`GLTFLoader`(量子化メッシュ)、`BufferGeometryUtils`、`SkeletonUtils` | [Interactive components](AUTHORING.md#interactive-components) |
| 共有 | 同じネットワークのスマートフォンには `serve --host 0.0.0.0`、または既定の `127.0.0.1` に `tailscale serve`。`serve` は `Cache-Control: no-cache` と内容ベースの ETag を送り、ページはエンジンと発表のファイルを `?v=<ハッシュ>` で読み込むので、ブラウザに古いファイルが残らない。を送る | [Commands](AUTHORING.md#commands) |
| レイアウト検査 | `check` がはみ出し、箱の中で切れた内容、端で切れた図、LaTeX と JavaScript のエラー、見つからないファイルを報告する。意図したスクロールには `data-scroll` | [Layouts](AUTHORING.md#layouts) |
| プロファイル | `PYSLIDES_PROFILE` か `--profile` で著者、所属、ロゴ、フォント | [Profiles](AUTHORING.md#profiles) |
| PDF | `pdf`(ステップごとに 1 ページ)、`pdf --vector`(選択できる文字とリンク) | [PDF export](AUTHORING.md#pdf-export) |
| 自動反映 | 実行中の `serve` は発表、プロフィール、エンジンのファイルが変わると再ビルドし、開いているページは同じスライドで再読み込みされる。エンジンを更新すると(`git pull`、`git submodule update`)同じポートで自動的に再起動する。ビルドに失敗したときは最後に成功したビルドを出し続ける。`--no-watch` で無効 | [Commands](AUTHORING.md#commands) |
| ブラウザから PDF | `serve` で開いた発表では **PDF** ボタンか P キーで、全スライドと全ステップのベクター PDF をダウンロードできる。サーバーが作り、ビルドが変わるまで再利用する。`serve --no-pdf` で無効 | [PDF export](AUTHORING.md#pdf-export) |

`decks/demo` がほとんどを使い、`decks/presenter-demo` がレーザーキューと関連スライドを示します。

## プロファイル

プロファイルは、個人設定(作成者、所属、ロゴ、フォント)を発表とエンジンの外に置く仕組みです。`PYSLIDES_PROFILE` または `--profile` でプロファイルのフォルダを指定します。両方あるときはフラグが優先されます。フォルダには `profile.json` があり、`assets/` フォルダ(中に `profile.css`)は任意です。

```bash
export PYSLIDES_PROFILE=~/my-profile
python3 -m pyslides serve my-talk
python3 -m pyslides pdf my-talk --profile ~/my-profile
```

```json
{
  "author": "Your Name",
  "institute": ["Your Institute", "Your City"],
  "short_institute": "YI",
  "title_logos": ["logos/mark.svg"]
}
```

優先順位は、デフォルトテーマ、プロファイル、`Deck.theme` の順です。プロファイルがなければ、作成者、所属、ロゴは空です。規則とエラーは執筆ガイドのプロファイルの節にあります。

## クリッカーとダイヤル

- プレゼンテーション用クリッカーの PageDown と PageUp で、ステップを進めたり戻したりできます。スライダーやボタンにフォーカスがあっても動きます。
- `Slide(..., dial="id")` を使うと、F17(進む)と F16(戻る)を送るダイヤル装置で range input を回したり動画をスクラブしたりできます。デモ発表に動作するスライドがあります。
- `node tests/clicker-e2e.mjs --live` は、表示されるブラウザを開き、実際のクリッカーが送ったキーを `artifacts/clicker-live.json` に記録します。

## エージェントスキル

`skill/SKILL.md` は、PySlides の発表を作成、検査、書き出しするエージェントスキルです。クローンからインストールします。

```bash
bash skill/install.sh                    # default: ~/.claude/skills/pyslides/SKILL.md
SKILLS_DIR=/path/to/skills bash skill/install.sh   # another agent's skills folder
```

インストーラーは、クローンのパスと `origin` リモートの URL を埋め込みます。すでにインストール済みの `SKILL.md` があり内容が異なるときは、先に `SKILL.md.bak-<時刻>` にコピーして残します。

## 既知の制限

- ビルド結果は `/` で始まる絶対パスを使います。そのためドメインのルートでのみ動作し、`/repo/` のようなサブパスでは壊れます。
- 既定の PDF は画面キャプチャなので、文字を検索できません。`pdf --vector` は文字を選択できますが、`<canvas>` と WebGL は画像のままで、`src: local(...)` で宣言したフォントはホストフォント検査で確認できません。
- エンジンが出す画面上の文言は `Deck.lang`(`ko`、`en`、`ja`)に従います。それ以外の値では英語になります。

## テスト

```bash
npm test                  # engine end-to-end tests; results in artifacts/*.json
npm run test:demo         # end-to-end tests of the demo deck; starts its own server
```

`npm test` は scaffold、robustness、clicker、vector-pdf、profile、presenter、transitions、touch、pdf-download、watch、cache の各スイートを実行します。どのスイートも、シェルに設定された `PYSLIDES_PROFILE` を無視します。Playwright がブラウザを見つけられないときは、`npx playwright install chromium` を実行するか `PYSLIDES_BROWSER_EXECUTABLE` を設定します。`test:demo` は `PYSLIDES_URL` があればそのアドレスをサーバーとして使います。

## リポジトリの構成

| パス | 内容 |
|---|---|
| `pyslides/` | Python エンジン: モデルとレンダリング(`core.py`)、ビルド(`build.py`)、CLI(`__main__.py`)、デフォルトテーマ(`theme.py`) |
| `static/` | ブラウザランタイム: `slides.js`、`steps.js`、`controls.js`、`laser.js`、`theme.css`、フォント、KaTeX と Three.js |
| `tools/capture.mjs` | すべてのスライドとステップを順にキャプチャします。`pdf` と `check` が使います |
| `templates/new-deck/` | `new` コマンドがコピーするテンプレート |
| `decks/` | 発表の置き場所。`decks/demo` がデモ発表です |
| `skill/` | エージェントスキルとインストーラー |
| `docs/images/` | この README のスクリーンショット |
| [THEME_MAPPING.md](THEME_MAPPING.md) | Beamer の要素と HTML テーマの対応(英語) |

## ライセンスとサードパーティ

PySlides は MIT ライセンスで公開しています: [LICENSE](LICENSE)。リポジトリには KaTeX、three.js、Pretendard、LINE Seed JP、DejaVu フォントがそれぞれのライセンスで含まれており、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にまとめています。

## 作者

Lim Bong-Hwi (東京大学)
