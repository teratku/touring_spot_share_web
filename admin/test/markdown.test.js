"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { render, inline, slug } = require("../lib/markdown");

const html = (text, options) => render(text, options).html;

test("文書の中の HTML は文字のまま出す（コード・表・見出しの中も）", () => {
  const out = html("# <b>題</b>\n\n<script>alert(1)</script> と `<uid>`\n\n| <i>a</i> |\n|---|\n| <img src=x onerror=1> |\n\n```\n</code><script>\n```");
  assert.equal(/<script|<i>|<b>|<img/.test(out), false, out);
  assert.match(out, /<code>&lt;uid&gt;<\/code>/);
});

test("使えないリンク先は文字だけにする", () => {
  assert.equal(inline("[押す](javascript:alert(1))", {}).includes("href"), false);
  assert.equal(inline('![絵](data:text/html,x)', {}), "絵");
  assert.match(inline('[a](https://example.com/"onmouseover=1)', {}), /href="https:\/\/example.com\/&quot;onmouseover=1"/);
  assert.match(inline("[外](https://example.com)", {}), /target="_blank" rel="noopener noreferrer"/);
});

test("ほかの文書へのリンクと、コードで書いた文書の名前は、場所が分かるときだけリンクになる", () => {
  const options = { link: (href) => (href === "b.md" ? "/docs?d=b" : null), codeLink: (t) => (t === "docs/b.md" ? "/docs?d=b" : null) };
  assert.equal(inline("[次](b.md)", options), '<a href="/docs?d=b">次</a>');
  assert.equal(inline("[無い](c.md)", options), "無い");
  assert.equal(inline("`docs/b.md` と `docs/c.md`", options), '<a href="/docs?d=b"><code>docs/b.md</code></a> と <code>docs/c.md</code>');
});

test("太字は行をまたいでもよく、日本語の行の境目に空白を入れない", () => {
  assert.equal(html("前の**行と\n次の行**です"), "<p>前の<strong>行と次の行</strong>です</p>");
  assert.equal(html("use the\nmap"), "<p>use the\nmap</p>");
  assert.equal(html("1行目  \n2行目"), "<p>1行目<br>2行目</p>");
});

test("表（縦棒の入ったコード・寄せ・列が足りない行）", () => {
  const out = html("| 名前 | 数 |\n|---|---:|\n| `a|b` | 3 |\n| c |\n\n次");
  assert.match(out, /<td><code>a\|b<\/code><\/td><td style="text-align:right">3<\/td>/);
  assert.match(out, /<td>c<\/td><td style="text-align:right"><\/td>/);
  assert.match(out, /<p>次<\/p>/);
});

test("箇条書き（入れ子・チェック・番号の始まり・中の段落とコード）", () => {
  assert.equal(html("- a\n  - b\n- c"), "<ul><li>a\n<ul><li>b</li></ul></li><li>c</li></ul>");
  assert.match(html("- [x] 済み\n- [ ] まだ"), /checked> 済み<\/li><li class="task"><input type="checkbox" disabled> まだ/);
  assert.match(html("3. 三\n4. 四"), /^<ol start="3"><li>三<\/li><li>四<\/li><\/ol>$/);
  assert.match(html("1. 手順\n\n   ```bash\n   ls\n   ```\n2. 次"), /<ol><li>手順\n<pre data-lang="bash"><code>ls<\/code><\/pre><\/li><li>次<\/li><\/ol>/);
});

test("見出しの目印は重ならず、ページの中のリンクと同じ決まりで作る", () => {
  const { toc, html: out } = render("## 4.5 札の`決まり`\n\n## 同じ\n\n## 同じ\n\n[上へ](#45-札の決まり)");
  assert.deepEqual(toc.map((t) => t.id), ["45-札の決まり", "同じ", "同じ-1"]);
  assert.match(out, /href="#45-札の決まり"/);
  assert.equal(slug("A b/C（日）"), "a-bc日");
});

test("引用・線・コードの中の記号はそのまま", () => {
  assert.equal(html("> 引用の\n> 続き"), "<blockquote><p>引用の続き</p></blockquote>");
  assert.equal(html("---"), "<hr>");
  assert.match(html("```\n# 見出しではない\n**太字ではない**\n```"), /<pre><code># 見出しではない\n\*\*太字ではない\*\*<\/code><\/pre>/);
});
