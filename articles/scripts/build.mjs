import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------
const SITE_URL = (process.env.SITE_URL || 'https://smc-club.pages.dev').replace(/\/+$/, '');
const CDN = 'https://cdn.jsdelivr.net/gh/FireflyBush/MeteoClubOnlineWebsite@2026.1115a';   // 仅用于导航图标
const PICTURES = `${CDN}/data/pictures/`;   // 文章配图：md 里写 images/x.webp → 构建后指向 CDN

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url)); // /articles/scripts
const ARTICLES = path.resolve(SCRIPTS, '..');                 // /articles
const SITE = path.resolve(ARTICLES, '..');                    // 站点根目录

// 站点固定页面（与原 sitemap.xml 一致）：新增页面时在这里加一行即可
const STATIC_PAGES = [
  { file: 'index.html',  url: '/',        priority: '1.0', changefreq: 'daily'   },
  { file: 'models.html', url: '/models',  priority: '0.6', changefreq: 'monthly' },
  { file: 'models_brief.html', url: '/models_brief',  priority: '0.8', changefreq: 'monthly' },
  { file: 'history_weather.html', url: '/history_weather',  priority: '0.8', changefreq: 'monthly' },
  { file: 'links.html',  url: '/links',   priority: '0.6', changefreq: 'monthly' },
  { file: 'club.html',   url: '/club',    priority: '0.6', changefreq: 'monthly' },
  { file: '10d.html',    url: '/10d',     priority: '0.6', changefreq: 'monthly' },
];
const ARTICLES_INDEX = { url: '/articles/', priority: '0.8', changefreq: 'monthly' };

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtDate = iso => { const [y, m, d] = iso.split('-'); return `${y}年${Number(m)}月${Number(d)}日`; };

const today = () => new Date().toISOString().slice(0, 10);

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

// 优先用 git 记录的提交日期；没有 git 时退回文件修改时间
function lastMod(file) {
  try {
    return execSync(`git log -1 --format=%cs -- "${file}"`, { cwd: SITE, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return statSync(path.join(SITE, file)).mtime.toISOString().slice(0, 10);
  }
}

// ---------------------------------------------------------------------------
// 模板
// ---------------------------------------------------------------------------
const NAV = `
<nav class="top-nav">
  <div class="nav-left">
    <img src="${CDN}/data/icons/logo.png" alt="气象深高 Logo" class="nav-logo">
    <span class="nav-title">气象深高</span>
  </div>
  <div class="nav-right">
    <a href="/" class="nav-link" title="返回主页"><img src="${CDN}/data/icons/home.svg" alt="主页" class="nav-icon"></a>
  </div>
</nav>`;

function page({ title, description, canonical, ogType = 'website', bodyHtml, jsonLd }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="${ogType}">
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
${bodyHtml}
</main>
</body>
</html>`;
}

const authorLd = { "@type": "Organization", "name": "深圳市高级中学气象社", "url": `${SITE_URL}/` };

// ---------------------------------------------------------------------------
// 构建
// ---------------------------------------------------------------------------
async function build() {
  const files = (await readdir(ARTICLES)).filter(f => f.endsWith('.md')).sort().reverse();
  const posts = [];

  // 1. 逐篇生成文章页
  for (const file of files) {
    const { meta, body } = parseFront(await readFile(path.join(ARTICLES, file), 'utf8'));
    const slug = file.replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
    const url = `${SITE_URL}/articles/${slug}/`;

    let html = marked.parse(body);
    html = html
      .replaceAll('src="images/', `src="${PICTURES}`)   // 自托管图 → CDN
      .replaceAll('src="http://', 'src="https://')      // 外链图强制 https
      .replaceAll('<img ', '<img loading="lazy" referrerpolicy="no-referrer" ');

    posts.push({ meta, slug, url });

    await mkdir(path.join(ARTICLES, slug), { recursive: true });
    await writeFile(path.join(ARTICLES, slug, 'index.html'), page({
      title: meta.title, description: meta.description, canonical: url, ogType: 'article',
      bodyHtml: `<article class="main-card article-card">
  <header class="article-header">
    <h1 class="article-title">${esc(meta.title)}</h1>
    <p class="article-meta"><time datetime="${meta.date}">${fmtDate(meta.date)}</time> · ${esc(meta.author)}</p>
  </header>
  <div class="article-body">${html}</div>
  <footer class="article-footer">
    <p>本文为社团分析，不构成正式天气预报；涉及预警和出行安排，请以深圳市气象局官方发布为准。</p>
    <p><a href="/models">打开模式预报查询</a> · <a href="/articles/">返回文章列表</a></p>
  </footer>
</article>`,
      jsonLd: {
        "@context": "https://schema.org", "@type": "Article",
        headline: meta.title, description: meta.description, datePublished: meta.date,
        dateModified: meta.updated || meta.date,
        author: authorLd, publisher: authorLd, mainEntityOfPage: url, inLanguage: "zh-CN",
      },
    }));
    console.log(`  ✓ /articles/${slug}/  ← ${file}`);
  }

  // 2. 列表页
  const list = posts.map(p => `
    <li class="article-list-item">
      <a class="article-list-title" href="/articles/${p.slug}/">${esc(p.meta.title)}</a>
      <span class="article-list-date"><time datetime="${p.meta.date}">${fmtDate(p.meta.date)}</time></span>
      <p class="article-list-desc">${esc(p.meta.description)}</p>
    </li>`).join('');
  await writeFile(path.join(ARTICLES, 'index.html'), page({
    title: '气象科普文章 - 气象深高',
    description: '深圳市高级中学气象社撰写的气象科普与分析文章：天气过程复盘、数值模式预报、降雨量测量、校园气象站观测等。',
    canonical: `${SITE_URL}/articles/`,
    bodyHtml: `<section class="main-card article-card">
  <header class="article-header">
    <h1 class="article-title">气象推文</h1>
    <p class="article-meta">共 ${posts.length} 篇（按发布日期倒序排列）</p>
  </header>
  <ul class="article-list">${list}
  </ul>
</section>`,
  }));
  console.log(`  ✓ /articles/  （列表页，${posts.length} 篇）`);

  // 3. 重新生成 sitemap.xml（整文件覆盖，不手工维护）
  const entries = [
    ...STATIC_PAGES.map(p => ({ ...p, lastmod: lastMod(p.file) })),
    { ...ARTICLES_INDEX, lastmod: posts[0]?.meta.date || today() },
    ...posts.map(p => ({ url: `/articles/${p.slug}/`, priority: '0.7', changefreq: 'monthly', lastmod: p.meta.updated || p.meta.date })),
  ];
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(e => `  <url><loc>${SITE_URL}${e.url}</loc><lastmod>${e.lastmod}</lastmod><changefreq>${e.changefreq}</changefreq><priority>${e.priority}</priority></url>`).join('\n')}
</urlset>
`;
  await writeFile(path.join(SITE, 'sitemap.xml'), sitemap);
  console.log(`  ✓ sitemap.xml  （${entries.length} 条）`);

  console.log(`\n完成：${posts.length} 篇文章`);
}

  // 5. 生成 robots.txt，站点地图地址与当前域名一致
  await writeFile(path.join(SITE, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  console.log('  ✓ robots.txt');


build().catch(err => { console.error('构建失败：', err.message); process.exit(1); });
