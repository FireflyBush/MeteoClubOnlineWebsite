import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

const SITE_URL = 'https://smc-club.pages.dev';
const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');   // 站点根目录
const ARTICLES = path.join(SITE, 'articles');
const CDN = 'https://cdn.jsdelivr.net/gh/FireflyBush/MeteoClubOnlineWebsite@2026.1115a';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function parseFront(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) throw new Error('缺少 front matter');
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  for (const k of ['title', 'description', 'date', 'author']) if (!meta[k]) throw new Error(`front matter 缺少 ${k}`);
  return { meta, body: m[2] };
}

// 与主站一致的页头
const NAV = `
<nav class="top-nav">
  <div class="nav-left">
    <img src="${CDN}/data/icons/logo.png" alt="气象深高 Logo" class="nav-logo">
    <span class="nav-title">气象深高</span>
  </div>
  <div class="nav-right">
    <a href="/index.html" class="nav-link" title="返回主页"><img src="${CDN}/data/icons/home.svg" alt="主页" class="nav-icon"></a>
    <a href="/articles/" class="nav-link" title="气象科普文章">文章</a>
    <a href="/models.html" class="nav-link" title="模式预报查询">模式预报</a>
  </div>
</nav>`;

function page({ title, description, canonical, bodyHtml, jsonLd }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="气象深高">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<link rel="stylesheet" href="/style.css">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
</head>
<body>
${NAV}

<main class="main-container">
  <article class="main-card article-card">
    <header class="article-header">
      <h1 class="article-title">实况篇：细雨飘落……</h1>
      <p class="article-meta"><time datetime="2026-12-13">2026年12月13日</time> · 深高天气栈</p>
    </header>
    <div class="article-body">
      <!-- marked 生成的正文 -->
    </div>
    <footer class="article-footer">
      <p>本文为社团分析，请以深圳市气象局官方发布为准。</p>
      <p><a href="/models.html">模式预报查询</a> · <a href="/articles/">返回文章列表</a></p>
    </footer>
  </article>
</main>

</body>
</html>`;
}

const fmtDate = iso => { const [y, m, d] = iso.split('-'); return `${y}年${Number(m)}月${Number(d)}日`; };
const authorLd = { "@type": "Organization", "name": "深圳市高级中学气象社", "url": `${SITE_URL}/` };

async function build() {
  const files = (await readdir(ARTICLES)).filter(f => f.endsWith('.md')).sort().reverse();
  const posts = [];
  for (const file of files) {
    const { meta, body } = parseFront(await readFile(path.join(ARTICLES, file), 'utf8'));
    const slug = file.replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
    let html = marked.parse(body);
const PICTURES = `${CDN}/data/pictures/`;   // 文章配图统一放 CDN 的 /data/pictures/
html = html.replaceAll('src="images/', `src="${PICTURES}`).replaceAll('<img ', '<img loading="lazy" ');
    const url = `${SITE_URL}/articles/${slug}/`;
    posts.push({ meta, slug, url });
    await mkdir(path.join(ARTICLES, slug), { recursive: true });
    await writeFile(path.join(ARTICLES, slug, 'index.html'), page({
      title: meta.title, description: meta.description, canonical: url,
      bodyHtml: `<article class="article">
  <header><h1>${esc(meta.title)}</h1>
    <p><time datetime="${meta.date}">${fmtDate(meta.date)}</time> · ${esc(meta.author)}</p></header>
  <div class="article-body">${html}</div>
  <footer><p>数据与预报具有不确定性，请以深圳市气象局官方发布为准。<a href="/models.html">→ 打开模式预报查询</a> · <a href="/articles/">← 返回文章列表</a></p></footer>
</article>`,
      jsonLd: { "@context": "https://schema.org", "@type": "Article", headline: meta.title, description: meta.description,
        datePublished: meta.date, author: authorLd, publisher: authorLd, mainEntityOfPage: url, inLanguage: "zh-CN" },
    }));
  }

  // 文章列表页
  const list = posts.map(p => `<li><a href="${p.url}">${esc(p.meta.title)}</a> <small><time datetime="${p.meta.date}">${fmtDate(p.meta.date)}</time></small><p>${esc(p.meta.description)}</p></li>`).join('\n');
  await writeFile(path.join(ARTICLES, 'index.html'), page({
    title: '气象科普文章 - 气象深高', description: '深圳市高级中学气象社撰写的气象科普与分析文章：数值模式预报、降雨量测量、校园气象站观测等。',
    canonical: `${SITE_URL}/articles/`,
    bodyHtml: `<section class="article"><h1>气象科普文章</h1><ul>${list}</ul></section>`,
  }));

  // 追加进 sitemap（只改标记之间的区域）
  const smPath = path.join(SITE, 'sitemap.xml');
  if (existsSync(smPath)) {
    let sm = await readFile(smPath, 'utf8');
    const block = posts.map(p => `  <url><loc>${p.url}</loc><lastmod>${p.meta.date}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority></url>`).join('\n');
    sm = sm.replace(/<!-- articles:start -->[\s\S]*?<!-- articles:end -->/, `<!-- articles:start -->\n${block}\n  <!-- articles:end -->`);
    await writeFile(smPath, sm);
  }
  console.log(`已生成 ${posts.length} 篇文章页 + 列表页`);
}
build();
