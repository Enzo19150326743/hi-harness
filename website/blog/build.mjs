import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { marked } from 'marked';
import { controls } from '../controls/render.mjs';
import { escape, fill } from '../template.mjs';

const posts = JSON.parse(await readFile(new URL('posts.json', import.meta.url), 'utf8'));
const renderer = new marked.Renderer();
renderer.image = ({ href, text }) => {
  const src = escape(href);
  return `<a href="${src}"><img src="${src}" alt="${escape(text)}" loading="lazy" decoding="async" /></a>`;
};

export async function buildBlog({ dir, locale, template, values }) {
  const zh = locale === 'zh';
  const base = values.blogUrl;
  async function writePage(slug, title, summary, content) {
    const english = '/blog/' + slug;
    const chinese = '/zh' + english;
    const pageDir = new URL('blog/' + slug, dir);
    await mkdir(pageDir, { recursive: true });
    await writeFile(
      new URL('index.html', pageDir),
      fill(template, {
        ...values,
        title: escape(title),
        summary: escape(summary),
        english,
        chinese,
        content,
        pageClass: slug ? 'blog-article' : 'blog-index',
        blogCurrent: slug ? 'aria-current="location"' : 'aria-current="page"',
        controls: controls({ english, chinese, zh }),
      }),
    );
  }

  const entries = [];
  for (const {
    slug,
    [locale]: { title, summary, cover = `/assets/blog/${slug}/cover.webp` },
  } of posts) {
    const markdown = await readFile(new URL(`${slug}/${locale}.md`, import.meta.url), 'utf8');
    const article = `<a class="blog-back" href="${base}">← ${values.blog}</a>
      <article><h1>${escape(title)}</h1><div class="blog-prose">${marked.parse(markdown, { renderer })}</div></article>`;
    await writePage(slug + '/', title, summary, article);

    entries.push(`<li><a href="${base}${slug}/">
      <div><h2>${escape(title)}</h2><p>${escape(summary)}</p></div>
      <img src="${escape(cover)}" alt="" />
    </a></li>`);
  }
  await writePage(
    '',
    values.blog,
    posts.map((post) => post[locale].title).join(' / '),
    `<h1>${values.blog}</h1><ul class="blog-posts">${entries.join('')}</ul>`,
  );
}
