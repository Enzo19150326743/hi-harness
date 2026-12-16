import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { escape, fill } from '../../website/template.mjs';
import { controls } from '../../website/controls/render.mjs';

const docs = fileURLToPath(new URL('../', import.meta.url));
const out = join(docs, '../dist/docs');
const read = (file) => readFile(join(docs, file), 'utf8');
const groups = JSON.parse(await read('site/navigation.json'));
const translations = JSON.parse(await read('site/strings.json'));
const applyOrigin = process.env.HH_HUB_APPLY_ORIGIN ?? 'https://apply.hi-harness.com';
const applyUrl = new URL(applyOrigin);
if (
  applyOrigin !== applyUrl.origin ||
  !(
    applyUrl.protocol === 'https:' ||
    (applyUrl.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(applyUrl.hostname))
  )
)
  throw Error('HH_HUB_APPLY_ORIGIN must be an HTTPS or loopback HTTP origin without a path');
const chineseGroups = {
  'Get started': '入门',
  'User guides': '使用指南',
  Developers: '开发者指南',
  Reference: '参考资料',
  Troubleshooting: '故障排查',
};
const layout = await read('site/layout.html');
const home = await read('site/overview.html');
const englishSections = new Map();
const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

async function buildLanguage(locale) {
  const zh = locale === 'zh';
  const base = zh ? '../' : '';
  const dir = zh ? 'zh' : '';
  const output = join(out, dir);
  await mkdir(output, { recursive: true });
  const t = Object.fromEntries(
    Object.entries(translations).map(([key, labels]) => [key, escape(labels[locale])]),
  );
  const pages = new Map();
  const destinations = new Set(['index.html']);
  for (const [group, files] of Object.entries(groups)) {
    for (const file of files) {
      const source = posix.join(dir, file);
      const tokens = marked.lexer(await read(source));
      const heading = tokens.shift();
      if (heading?.type !== 'heading' || heading.depth !== 1)
        throw Error('Missing page title: ' + source);
      const url = basename(file, '.md') + '.html';
      if (destinations.has(url)) throw Error('Duplicate public URL: ' + url);
      destinations.add(url);
      pages.set(file, { source, file, url, title: heading.text, group, tokens });
    }
  }
  const overview = { title: t.overview, url: 'index.html' };
  const ordered = [overview, ...pages.values()];
  const groupLabel = (group) => (zh ? chineseGroups[group] : group);
  function navLink(page, current) {
    return `<a href="${page.url}"${page === current ? ' aria-current="page"' : ''}>${escape(page.title)}</a>`;
  }
  function navigation(current) {
    const sections = Object.entries(groups).map(([group, files]) => {
      const open =
        group === current.group || ['Get started', 'User guides', 'Developers'].includes(group);
      return `<details${open ? ' open' : ''}><summary>${escape(groupLabel(group))}</summary>${files.map((f) => navLink(pages.get(f), current)).join('')}</details>`;
    });
    return `<nav class="sidebar" id="navigation" aria-label="${t.documentation}"><div class="side-inner">${navLink(overview, current)}${sections.join('')}</div></nav>`;
  }
  function article(page, idx) {
    marked.walkTokens(page.tokens, (token) => {
      if (token.type !== 'link' && token.type !== 'image') return;
      if (token.href.startsWith('https://apply.hi-harness.com/'))
        token.href = applyOrigin + new URL(token.href).pathname;
      if (/^(?:https?:|mailto:|#)/.test(token.href)) return;
      const [file, fragment] = token.href.split('#');
      const path = posix.join(dirname(page.file), file);
      const asset = posix.join(dirname(page.source), file);
      if (token.type === 'image' && asset.startsWith('assets/')) token.href = base + asset;
      else if (pages.has(path)) token.href = pages.get(path).url + (fragment ? '#' + fragment : '');
      else throw Error(`Unknown reference in ${page.source}: ${token.href}`);
    });
    const contents = [];
    const renderer = new marked.Renderer();
    const original = englishSections.get(page.file);
    renderer.heading = function (token) {
      const id = zh ? original[contents.length]?.id : slug(token.text);
      if (
        !id ||
        contents.some((h) => h.id === id) ||
        (zh && original[contents.length].depth !== token.depth)
      )
        throw Error('Inconsistent sections: ' + page.source);
      contents.push({ id, title: token.text, depth: token.depth });
      return `<h${token.depth} id="${id}">${this.parser.parseInline(token.tokens)}</h${token.depth}>\n`;
    };
    const body = marked.parser(page.tokens, { renderer });
    if (zh && contents.length !== original.length)
      throw Error('Missing translated section: ' + page.source);
    if (!zh) englishSections.set(page.file, contents);
    const toc = contents.map((h) => `<a href="#${h.id}">${escape(h.title)}</a>`).join('');
    const neighbor = (item, label) =>
      item ? `<a href="${item.url}"><small>${label}</small>${escape(item.title)}</a>` : '';
    return `<main id="content" class="article-wrap"><article><p class="crumb">${escape(groupLabel(page.group))}</p><h1>${escape(page.title)}</h1><div class="prose">${body}</div><nav class="pager" aria-label="${t.adjacent}">${neighbor(ordered[idx - 1], t.previous)}${neighbor(ordered[idx + 1], t.next)}</nav></article><aside class="toc"><nav class="toc-in" aria-label="${t.toc}"><b>${t.toc}</b>${toc}</nav></aside></main>`;
  }
  for (const [idx, page] of ordered.entries()) {
    const english = base + page.url,
      chinese = base + 'zh/' + page.url;
    const values = {
      ...t,
      lang: zh ? 'zh-CN' : 'en',
      base,
      homeUrl: zh ? '/zh/' : '/',
      english,
      chinese,
      title: escape(page.title),
      navigation: navigation(page),
      main: idx === 0 ? fill(home, t) : article(page, idx),
      controls: controls({ english, chinese, zh }),
    };
    await writeFile(join(output, page.url), fill(layout, values));
  }
  console.log(`Built ${ordered.length} ${locale} documentation pages.`);
}
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const name of ['docs.css', 'docs.js']) await cp(join(docs, 'site', name), join(out, name));
for (const name of ['brand.png', 'favicon.png'])
  await cp(join(docs, '../website/assets', name), join(out, name));
for (const name of ['controls.js', 'controls.css'])
  await cp(join(docs, '../website/controls', name), join(out, name));
await cp(join(docs, 'assets'), join(out, 'assets'), { recursive: true });
await buildLanguage('en');
await buildLanguage('zh');
