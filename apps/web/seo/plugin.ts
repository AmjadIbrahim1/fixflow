import type { Plugin } from 'vite';

/**
 * SEO assets for the public, indexable part of the site (2026-12-06).
 *
 * The audit found three things a crawler could not get: `/robots.txt` and
 * `/sitemap.xml` answered with the SPA shell (Vite's fallback), and the served
 * HTML had no canonical, no Open Graph and no structured data. All three are
 * produced here, at **build** time, from one setting — because a canonical URL
 * baked with a guess is worse than no canonical at all.
 *
 * `SEO_SITE_URL` is that setting and it has **no default**. When it is missing,
 * or names a loopback/private host, this plugin still emits `robots.txt` with the
 * crawl rules but no `Sitemap:` line, skips `sitemap.xml` entirely, and leaves
 * canonical/`og:url` out — with a build-time warning saying why. That is the
 * honest state of a project that has not been given a public origin yet: the
 * crawler rules are correct, and nothing points at an invented domain.
 */

export interface SeoOptions {
  /** Absolute public origin, e.g. `https://app.fixflow.example`. No default. */
  siteUrl?: string | undefined;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

/**
 * True only for an `https` origin a search engine could actually reach.
 *
 * A private address is treated as absent, not as an error: a laptop build must
 * not produce a sitemap full of `192.168.*` URLs, and the person running it
 * should not have to read a stack trace to learn that.
 */
export function isPublicSiteUrl(value: string | undefined): value is string {
  if (value === undefined || value.trim() === '') return false;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (LOOPBACK.has(host)) return false;
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
  return true;
}

/** The origin without a trailing slash, or `undefined` when it is not public. */
export function normalizeSiteUrl(value: string | undefined): string | undefined {
  return isPublicSiteUrl(value) ? value.trim().replace(/\/+$/, '') : undefined;
}

/**
 * The crawl rules.
 *
 * The app is a single-page bundle at one URL: every route is served the same HTML,
 * so a per-route rule is a promise the server cannot keep. What it can promise is
 * that the signed-in half and the credential-bearing screens are not crawled — they
 * render an empty shell to a crawler anyway, and indexing them would put a login
 * form in a search result.
 */
export function robotsTxt(siteUrl: string | undefined): string {
  const lines = [
    '# FixFlow. The public page is one URL; the app behind a session is not indexed.',
    'User-agent: *',
    'Allow: /$',
    '',
    '# Signed-in application: every route requires a session.',
    'Disallow: /app/',
    '',
    '# Authentication and account screens: rendered for a person, not for a crawler.',
    'Disallow: /login',
    'Disallow: /register',
    'Disallow: /verify-email',
    'Disallow: /forgot-password',
    'Disallow: /reset-password',
    'Disallow: /pending',
    'Disallow: /join',
    'Disallow: /accept-invitation',
    '',
    '# The API is not content.',
    'Disallow: /api/',
  ];
  if (siteUrl !== undefined) {
    lines.push('', `Sitemap: ${siteUrl}/sitemap.xml`);
  } else {
    lines.push('', '# No Sitemap line: this build was not given a public origin (SEO_SITE_URL).');
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The sitemap.
 *
 * Only `/` — it is the only page this deployment has that is both public and
 * meaningful to a crawler. Deliberately absent: the auth screens (they are
 * `Disallow`ed and have nothing to rank), the app (session only), and a `lastmod`
 * this build cannot know truthfully.
 */
export function sitemapXml(siteUrl: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${siteUrl}/</loc>
    <changefreq>monthly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`;
}

/**
 * The structured data.
 *
 * Three nodes and one `@graph`, built only from facts this repository can prove:
 * the product's name, what it is, the languages it ships in, and where its public
 * page is (when that is known). No price, no rating, no review — the audit's
 * reminder that invented commerce is a rich-result penalty waiting to happen.
 */
export function structuredData(siteUrl: string | undefined): string {
  const graph: Record<string, unknown>[] = [
    {
      '@type': 'Organization',
      '@id': siteUrl ? `${siteUrl}/#organization` : '#organization',
      name: 'FixFlow',
      ...(siteUrl ? { url: `${siteUrl}/`, logo: `${siteUrl}/brand/fixflow-logo.png` } : {}),
      description: 'منصة إدارة الصيانة والتشغيل للعقارات والمجمعات والمباني الإدارية.',
    },
    {
      '@type': 'WebSite',
      '@id': siteUrl ? `${siteUrl}/#website` : '#website',
      name: 'FixFlow',
      inLanguage: ['ar', 'en'],
      publisher: { '@id': siteUrl ? `${siteUrl}/#organization` : '#organization' },
      ...(siteUrl ? { url: `${siteUrl}/` } : {}),
    },
    {
      '@type': 'SoftwareApplication',
      '@id': siteUrl ? `${siteUrl}/#app` : '#app',
      name: 'FixFlow',
      applicationCategory: 'BusinessApplication',
      applicationSubCategory: 'Maintenance management',
      operatingSystem: 'Web',
      inLanguage: ['ar', 'en'],
      publisher: { '@id': siteUrl ? `${siteUrl}/#organization` : '#organization' },
    },
  ];
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 0);
}

/** Escapes an attribute value for the injected tags. */
function attr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

/**
 * The `<head>` additions.
 *
 * `index,follow` is stated rather than implied so a later route cannot inherit
 * silence and drift into the index. The image is absolute only when the origin is
 * known — a relative `og:image` is ignored by every unfurler.
 */
export function headTags(siteUrl: string | undefined): string {
  const image = siteUrl ? `${siteUrl}/media/showcase.webp` : '/media/showcase.webp';
  const tags = [
    '<meta name="robots" content="index,follow,max-image-preview:large" />',
    ...(siteUrl === undefined
      ? ['<!-- No canonical: this build was not given a public origin (SEO_SITE_URL). -->']
      : [`<link rel="canonical" href="${attr(`${siteUrl}/`)}" />`]),
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="FixFlow" />',
    '<meta property="og:title" content="FixFlow — إدارة عمليات الصيانة" />',
    '<meta property="og:description" content="منصة متكاملة لإدارة الصيانة والتشغيل: بلاغات، أوامر عمل، اتفاقيات مستوى خدمة، وتقارير." />',
    `<meta property="og:image" content="${attr(image)}" />`,
    ...(siteUrl === undefined
      ? []
      : [`<meta property="og:url" content="${attr(`${siteUrl}/`)}" />`]),
    '<meta property="og:locale" content="ar_EG" />',
    '<meta property="og:locale:alternate" content="en_US" />',
    '<meta name="twitter:card" content="summary_large_image" />',
    '<meta name="twitter:title" content="FixFlow — إدارة عمليات الصيانة" />',
    '<meta name="twitter:description" content="بلاغات وأوامر عمل واتفاقيات خدمة وتقارير في مسار واحد." />',
    `<meta name="twitter:image" content="${attr(image)}" />`,
    // One URL serves both languages, so there is no hreflang pair to declare: a
    // hreflang pointing at a translation that has no address is a crawl error.
    `<script type="application/ld+json">${structuredData(siteUrl)}</script>`,
  ];
  return tags.join('\n    ');
}

/**
 * The plugin.
 *
 * Build: rewrites `index.html` with the tags above and emits the two static files.
 * Dev: answers `/robots.txt` and `/sitemap.xml` itself, so the paths stop falling
 * through to the SPA shell — which is exactly the defect the audit recorded.
 */
export function seoPlugin(options: SeoOptions = {}): Plugin {
  const siteUrl = normalizeSiteUrl(options.siteUrl);
  let isBuild = false;

  return {
    name: 'fixflow:seo',

    configResolved(config) {
      isBuild = config.command === 'build';
      if (isBuild) {
        if (siteUrl === undefined) {
          config.logger.warn(
            '[seo] SEO_SITE_URL is not set to a public https origin: robots.txt has no Sitemap line and sitemap.xml is not emitted. That is deliberate — no domain is invented here.',
          );
        } else {
          config.logger.info(`[seo] canonical origin: ${siteUrl}`);
        }
      }
    },

    transformIndexHtml: {
      order: 'post',
      handler(html) {
        if (!isBuild) return html;
        return html.replace('</head>', `  ${headTags(siteUrl)}\n  </head>`);
      },
    },

    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(siteUrl) });
      if (siteUrl !== undefined) {
        this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(siteUrl) });
      }
    },

    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        if (url === '/robots.txt') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(robotsTxt(siteUrl));
          return;
        }
        if (url === '/sitemap.xml') {
          if (siteUrl === undefined) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end(
              'No sitemap in development: set SEO_SITE_URL to a public https origin and run a production build.\n',
            );
            return;
          }
          res.setHeader('Content-Type', 'application/xml; charset=utf-8');
          res.end(sitemapXml(siteUrl));
          return;
        }
        next();
      });
    },
  };
}
