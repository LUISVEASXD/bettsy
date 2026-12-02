import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HtmlTagDescriptor, Plugin, ResolvedConfig } from 'vite';

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));

interface PhotoMeta {
  slug: string;
  source: string;
  alt: string;
  caption: string;
}

interface EventData {
  name: string;
  edition: string;
  event: Record<string, string | number>;
  rsvp: {
    whatsapp: string;
    placeholder: boolean;
    messageTemplate: string;
  };
  article: {
    headline: string;
    dek: string;
    byline: string;
    readTime: string;
    paragraphs: string[];
    pullQuote: string;
  };
  photos: PhotoMeta[];
  [key: string]: unknown;
}

interface ImageEntry {
  width: number;
  height: number;
  color: string;
  widths: number[];
  fallbackExt: 'jpg' | 'png';
  alpha: boolean;
}

type ImageManifest = Record<string, ImageEntry>;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getByPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc === null || acc === undefined) return undefined;
    if (Array.isArray(acc)) {
      const idx = Number(key);
      return Number.isInteger(idx) ? acc[idx] : undefined;
    }
    if (typeof acc === 'object') {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

function parseAttributes(raw: string): Record<string, string | boolean> {
  const attrs: Record<string, string | boolean> = {};
  const regex = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const [, key, val] = match;
    attrs[key] = val === undefined ? true : val;
  }
  return attrs;
}

function normalizeBase(base: string): string {
  return base.endsWith('/') ? base : `${base}/`;
}

export function htmlContentPlugin(): Plugin {
  const rootDir = resolve(PLUGIN_DIR, '..');
  const eventPath = resolve(rootDir, '../content/event.json');
  const manifestPath = resolve(rootDir, 'src/generated/images.json');
  let resolvedBase = '/';

  const loadData = (): { event: EventData; manifest: ImageManifest } => {
    const event = JSON.parse(readFileSync(eventPath, 'utf-8')) as EventData;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as ImageManifest;
    return { event, manifest };
  };

  return {
    name: 'bettsy-html-content',

    configResolved(config: ResolvedConfig) {
      resolvedBase = normalizeBase(config.base || '/');
    },

    buildStart() {
      const { event } = loadData();
      if (event.rsvp.placeholder) {
        console.warn(
          '\n[bettsy] AVISO: content/event.json todavía usa el número de WhatsApp de prueba (rsvp.placeholder = true). Actualízalo antes de publicar.\n',
        );
      }
    },

    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const { event, manifest } = loadData();
        const photoMap = new Map(event.photos.map((p) => [p.slug, p]));
        const base = resolvedBase;

        // 1) Replace {{photo slug="..." sizes="..." class="..." eager}}
        let output = html.replace(/\{\{photo\s+([^}]+)\}\}/g, (_full, rawAttrs: string) => {
          const attrs = parseAttributes(rawAttrs.trim());
          const slug = String(attrs.slug ?? '');
          if (!slug) {
            throw new Error(`{{photo}} tag missing slug attribute: ${rawAttrs}`);
          }
          const entry = manifest[slug];
          if (!entry) {
            throw new Error(`Unknown photo slug in manifest: "${slug}"`);
          }
          const baseSlug = slug.endsWith('-cutout') ? slug.slice(0, -'-cutout'.length) : slug;
          const meta = photoMap.get(slug) ?? photoMap.get(baseSlug);
          const alt =
            typeof attrs.alt === 'string' ? attrs.alt : (meta?.alt ?? `${event.name} — foto`);
          const sizes = typeof attrs.sizes === 'string' ? attrs.sizes : '100vw';
          const cls = typeof attrs.class === 'string' ? attrs.class : '';
          const isEager = attrs.eager === true || attrs.loading === 'eager';
          const maxW = entry.widths[entry.widths.length - 1];

          const webpSrcset = entry.widths
            .map((w) => `${base}img/${slug}-${w}.webp ${w}w`)
            .join(', ');

          const fallbackSrc = `${base}img/${slug}-${maxW}.${entry.fallbackExt}`;
          const imgAttrs: string[] = [
            `src="${escapeHtml(fallbackSrc)}"`,
          ];

          if (!entry.alpha && entry.fallbackExt === 'jpg') {
            const jpgSrcset = entry.widths
              .map((w) => `${base}img/${slug}-${w}.jpg ${w}w`)
              .join(', ');
            imgAttrs.push(`srcset="${escapeHtml(jpgSrcset)}"`);
            imgAttrs.push(`sizes="${escapeHtml(sizes)}"`);
          }

          imgAttrs.push(`width="${entry.width}"`);
          imgAttrs.push(`height="${entry.height}"`);
          imgAttrs.push(`alt="${escapeHtml(alt)}"`);
          if (cls) {
            imgAttrs.push(`class="${escapeHtml(cls)}"`);
          }
          imgAttrs.push(`loading="${isEager ? 'eager' : 'lazy'}"`);
          imgAttrs.push('decoding="async"');
          if (isEager) {
            imgAttrs.push('fetchpriority="high"');
          }
          if (!entry.alpha && entry.color && entry.color !== 'transparent') {
            imgAttrs.push(`style="background-color:${escapeHtml(entry.color)}"`);
          }

          return `<picture><source type="image/webp" srcset="${escapeHtml(webpSrcset)}" sizes="${escapeHtml(sizes)}"><img ${imgAttrs.join(' ')}></picture>`;
        });

        // 2) Replace {{base}} and {{path.to.field}}
        output = output.replace(/\{\{([a-zA-Z0-9_.-]+)\}\}/g, (_full, key: string) => {
          if (key === 'base') {
            return base;
          }
          const value = getByPath(event, key);
          if (value === undefined || value === null || typeof value === 'object') {
            throw new Error(`Unresolved template token "{{${key}}}" in ${ctx.filename}`);
          }
          return escapeHtml(String(value));
        });

        if (output.includes('{{')) {
          throw new Error(`Unreplaced template token left in ${ctx.filename}`);
        }

        // 3) Inject Open Graph & Twitter tags for WhatsApp link preview
        const ogSlug = ctx.filename.includes('/v2/') ? 'sofa-noche' : 'silueta-sol';
        const ogEntry = manifest[ogSlug] ?? manifest['silueta-sol'];
        const ogMaxW = ogEntry.widths[ogEntry.widths.length - 1];
        const relativeOgPath = `${base}img/${ogSlug}-${ogMaxW}.${ogEntry.fallbackExt}`;
        const siteUrl = process.env.SITE_URL?.replace(/\/$/, '') ?? '';
        const ogImageUrl = siteUrl ? `${siteUrl}${relativeOgPath}` : relativeOgPath;

        const pageVariant = ctx.filename.includes('/v1/')
          ? 'Edición Noir'
          : ctx.filename.includes('/v2/')
            ? 'Edición Bordeaux'
            : ctx.filename.includes('/v3/')
              ? 'Edición Revista'
              : ctx.filename.includes('/review/')
                ? 'Estudio de Revisión'
                : 'Invitación de cumpleaños';
        const ogTitle = `${event.name} · ${pageVariant} — ${event.event.dateLabel} en ${event.event.venue}`;
        const ogDesc = `${event.article.dek} ${event.event.dateLabel}, ${event.event.timeLabel}, ${event.event.venue} (${event.event.city}).`;

        const tags: HtmlTagDescriptor[] = [
          { tag: 'meta', attrs: { property: 'og:type', content: 'website' }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:locale', content: 'es_EC' }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:title', content: ogTitle }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:description', content: ogDesc }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:image', content: ogImageUrl }, injectTo: 'head' },
          {
            tag: 'meta',
            attrs: { property: 'og:image:width', content: String(ogEntry.width) },
            injectTo: 'head',
          },
          {
            tag: 'meta',
            attrs: { property: 'og:image:height', content: String(ogEntry.height) },
            injectTo: 'head',
          },
          {
            tag: 'meta',
            attrs: { name: 'twitter:card', content: 'summary_large_image' },
            injectTo: 'head',
          },
          { tag: 'meta', attrs: { name: 'twitter:title', content: ogTitle }, injectTo: 'head' },
          {
            tag: 'meta',
            attrs: { name: 'twitter:description', content: ogDesc },
            injectTo: 'head',
          },
          {
            tag: 'meta',
            attrs: { name: 'twitter:image', content: ogImageUrl },
            injectTo: 'head',
          },
        ];

        return { html: output, tags };
      },
    },
  };
}
