"use strict";
/**
 * markdown.js — 手元の文書（.md）を HTML にする（/docs だけが使う）。
 *
 * ⚠️ 文書で使っている書き方だけ: 見出し・段落・箇条書き（入れ子・チェック）・表・引用・コード・太字・リンク・画像・線。
 * ⚠️ **先に全部エスケープしてから印だけを HTML に直す。** 文書の中の「<b>」や「<uid>」は文字のまま出す
 * ⚠️ `docs/….md` のようにコードの形で書いた文書の名前は、`codeLink` が場所を返せばリンクにする
 * ⚠️ リンクは http(s)・mailto・ページの中（#）と、`link` が返したものだけ（javascript: などは文字にする）
 */
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 見出しの目印（ページの中のリンク用）。GitHub と同じ決まり: 小文字・記号を捨てる・空白は「-」 */
function slug(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").trim().replace(/\s/g, "-");
}

/** 行の中の印 */
function inline(raw, options) {
  const kept = [];
  const keep = (html) => { kept.push(html); return `\u0000${kept.length - 1}\u0000`; };
  let s = String(raw).replace(/\u0000/g, "");
  s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_m, _t, code) => {
    const html = `<code>${esc(code.trim())}</code>`;
    const url = options && options.codeLink && options.codeLink(code.trim());
    return keep(url ? anchor(url, html) : html);
  });
  s = s.replace(/\\([\\`*_{}[\]()#+.!|~>-])/g, (_m, c) => keep(esc(c)));
  s = s.replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (_m, alt, href) => {
    const src = target(href, options, true);
    return src ? keep(`<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy">`) : esc(alt);
  });
  s = s.replace(/\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (_m, label, href) => {
    const url = target(href, options, false);
    return url ? keep(anchor(url, inline(label, options))) : label;
  });
  s = s.replace(/<?(https?:\/\/[^\s<>"'`）」』】、。]+)>?/g, (_m, url) => {
    const tail = /[).,;:]+$/.exec(url);
    const clean = tail ? url.slice(0, -tail[0].length) : url;
    return keep(anchor(clean, esc(clean))) + (tail ? tail[0] : "");
  });
  s = esc(s);
  s = s.replace(/\*\*([^*]+(?:\*(?!\*)[^*]+)*)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?![*\w])/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  // ⚠️ 入れ子（リンクの中のコードなど）があるので、残らなくなるまで戻す
  for (let i = 0; i < 5 && s.includes("\u0000"); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_m, n) => kept[Number(n)]);
  return s;
}

function anchor(url, html) {
  return /^https?:/i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${html}</a>`
                               : `<a href="${esc(url)}">${html}</a>`;
}

/** 使ってよいリンク先（だめなら null） */
function target(href, options, isImage) {
  if (/^https?:\/\//i.test(href)) return href;
  if (!isImage && /^mailto:/i.test(href)) return href;
  if (!isImage && href.startsWith("#")) return "#" + slug(decode(href.slice(1)));
  return (options && options.link && options.link(href, isImage)) || null;
}
function decode(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

const cells = (line) => {
  const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const out = [""];
  for (let i = 0, code = false; i < t.length; i++) {
    if (t[i] === "\\" && t[i + 1] === "|") { out[out.length - 1] += "|"; i++; continue; }
    if (t[i] === "`") code = !code;
    if (t[i] === "|" && !code) out.push(""); else out[out.length - 1] += t[i];
  }
  return out.map((c) => c.trim());
};
const isRule = (line) => /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(line) && line.includes("-");
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const indentOf = (line) => /^\s*/.exec(line)[0].replace(/\t/g, "    ").length;

/** 文書を HTML にする。@returns {{ html: string, toc: {level:number,text:string,id:string}[] }} */
function render(text, options = {}) {
  const toc = [];
  const used = new Map();
  const html = blocks(String(text).replace(/\r\n?/g, "\n").split("\n"), options, toc, used);
  return { html, toc };
}

function blocks(lines, options, toc, used) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.push(`<pre${fence[2] ? ` data-lang="${esc(fence[2])}"` : ""}><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const plain = heading[2].replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "");
      let id = slug(plain) || "s";
      const n = used.get(id) || 0;
      used.set(id, n + 1);
      if (n) id = `${id}-${n}`;
      toc.push({ level, text: plain, id });
      out.push(`<h${level} id="${esc(id)}">${inline(heading[2], options)}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && lines[i].trim() && (/^\s*>/.test(lines[i]) || body.length)) {
        body.push(lines[i++].replace(/^\s*>\s?/, ""));
      }
      out.push(`<blockquote>${blocks(body, options, toc, used)}</blockquote>`);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && isRule(lines[i + 1]) && lines[i + 1].includes("|")) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : ""));
      const at = (k) => (align[k] ? ` style="text-align:${align[k]}"` : "");
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(`<div class="table"><table><thead><tr>${head.map((c, k) => `<th${at(k)}>${inline(c, options)}</th>`).join("")}</tr></thead><tbody>`
        + rows.map((r) => `<tr>${head.map((_h, k) => `<td${at(k)}>${inline(r[k] || "", options)}</td>`).join("")}</tr>`).join("")
        + "</tbody></table></div>");
      continue;
    }
    if (LIST.test(line)) {
      const [html, next] = list(lines, i, options, toc, used);
      out.push(html);
      i = next;
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i, para.length > 0)) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(`<p>${inline(joinLines(para), options).replace(/\u0001/g, "<br>")}</p>`);
  }
  return out.join("\n");
}

const WIDE = /[\u2010-\u206f\u3000-\u9fff\uff00-\uffef]/;
/**
 * 段落の行をつなぐ。⚠️ 太字やコードが行をまたぐので、つないでから印を直す。
 * ⚠️ 日本語どうしの行の境目には空白を入れない（ブラウザは改行を空白にする）。行の終わりの空白2つ・「\」は改行
 */
function joinLines(lines) {
  let out = "";
  lines.forEach((line, k) => {
    const text = line.trim().replace(/\\$/, "").replace(/\u0001/g, "");
    if (k) {
      const before = out.replace(/[*`]+$/, "").slice(-1), after = text.replace(/^[*`]+/, "").slice(0, 1);
      if (!out.endsWith("\u0001") && !(WIDE.test(before) && WIDE.test(after))) out += "\n";
    }
    out += text;
    if (k < lines.length - 1 && /( {2,}|\\)$/.test(line)) out += "\u0001";
  });
  return out;
}

/** 段落の途中で別のかたまりが始まるか */
function startsBlock(lines, i, inPara) {
  const line = lines[i];
  if (/^\s*(```|~~~)/.test(line) || /^#{1,6}\s/.test(line) || /^\s*>/.test(line)) return true;
  if (LIST.test(line)) return true;
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return true;
  return inPara && line.includes("|") && i + 1 < lines.length && isRule(lines[i + 1]) && lines[i + 1].includes("|");
}

function list(lines, start, options, toc, used) {
  const first = LIST.exec(lines[start]);
  const base = indentOf(lines[start]);
  const ordered = /\d/.test(first[2]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const m = LIST.exec(lines[i]);
    if (!m || indentOf(lines[i]) !== base || /\d/.test(m[2]) !== ordered) break;
    const body = [m[3]];
    i++;
    while (i < lines.length) {
      if (!lines[i].trim()) {
        // 空行のあとは、字下げして続くときだけ同じ項目
        const next = lines.slice(i).find((l) => l.trim());
        if (next === undefined || indentOf(next) <= base) break;
        body.push("");
        i++;
        continue;
      }
      if (indentOf(lines[i]) <= base && (LIST.test(lines[i]) || startsBlock(lines, i, false))) break;
      body.push(lines[i].slice(Math.min(indentOf(lines[i]), base + m[2].length + 1)));
      i++;
    }
    items.push(body);
    // 項目の間の空行（次も同じ並びの項目なら続ける）
    let k = i;
    while (k < lines.length && !lines[k].trim()) k++;
    const after = k < lines.length ? LIST.exec(lines[k]) : null;
    if (after && indentOf(lines[k]) === base && /\d/.test(after[2]) === ordered) i = k;
  }
  const li = items.map((body) => {
    const task = /^\[([ xX])\]\s+/.exec(body[0]);
    if (task) body[0] = body[0].slice(task[0].length);
    let html = blocks(body, options, toc, used);
    html = html.replace(/^<p>([\s\S]*?)<\/p>/, "$1"); // 1つ目の段落は詰める
    const box = task ? `<input type="checkbox" disabled${task[1] === " " ? "" : " checked"}> ` : "";
    return `<li${task ? ' class="task"' : ""}>${box}${html}</li>`;
  });
  const from = ordered ? Number.parseInt(first[2], 10) : 1;
  return [`<${ordered ? "ol" : "ul"}${ordered && from !== 1 ? ` start="${from}"` : ""}>${li.join("")}</${ordered ? "ol" : "ul"}>`, i];
}

module.exports = { render, inline, slug, esc };
