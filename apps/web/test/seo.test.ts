import { describe, expect, it } from 'vitest';

import {
  headTags,
  isPublicSiteUrl,
  normalizeSiteUrl,
  robotsTxt,
  sitemapXml,
  structuredData,
} from '../seo/plugin';

/**
 * The SEO artifacts (2026-12-06).
 *
 * These are generated at build time from one setting, so a wrong branch ships a
 * broken canonical to every page rather than failing a request. The assertions
 * are about the two states that matter: a deployment with a public origin, and
 * one without — where the honest answer is "no absolute URL, no sitemap", never a
 * guessed domain.
 */
describe('isPublicSiteUrl', () => {
  it('accepts an https origin', () => {
    expect(isPublicSiteUrl('https://app.fixflow.example')).toBe(true);
    expect(normalizeSiteUrl('https://app.fixflow.example/')).toBe('https://app.fixflow.example');
  });

  it('rejects loopback, private and insecure origins', () => {
    for (const value of [
      undefined,
      '',
      'http://app.fixflow.example',
      'https://localhost',
      'https://127.0.0.1',
      'https://192.168.1.20',
      'https://10.0.0.5',
      'https://172.20.0.1',
      'not a url',
    ]) {
      expect(isPublicSiteUrl(value)).toBe(false);
      expect(normalizeSiteUrl(value)).toBeUndefined();
    }
  });
});

describe('robotsTxt', () => {
  it('keeps the app and the auth screens out, and the public page in', () => {
    const text = robotsTxt(undefined);
    expect(text).toContain('User-agent: *');
    expect(text).toContain('Allow: /$');
    expect(text).toContain('Disallow: /app/');
    expect(text).toContain('Disallow: /login');
    expect(text).toContain('Disallow: /api/');
  });

  it('adds the Sitemap line only when the origin is known', () => {
    expect(robotsTxt('https://app.fixflow.example')).toContain(
      'Sitemap: https://app.fixflow.example/sitemap.xml',
    );
    const without = robotsTxt(undefined);
    expect(without).not.toContain('Sitemap:');
    expect(without).toContain('SEO_SITE_URL');
  });
});

describe('sitemapXml', () => {
  it('lists the public page and nothing else', () => {
    const xml = sitemapXml('https://app.fixflow.example');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<loc>https://app.fixflow.example/</loc>');
    // No auth screens, no app routes, no localhost.
    for (const forbidden of ['/login', '/app/', 'localhost', '127.0.0.1']) {
      expect(xml).not.toContain(forbidden);
    }
  });
});

describe('structuredData', () => {
  it('declares the three entities and invents no commerce', () => {
    const json = structuredData('https://app.fixflow.example');
    const data = JSON.parse(json) as { '@graph': Record<string, unknown>[] };
    expect(data['@graph'].map((node) => node['@type'])).toEqual([
      'Organization',
      'WebSite',
      'SoftwareApplication',
    ]);
    expect(json).not.toMatch(/price|ratingValue|aggregateRating|review/i);
    expect(json).toContain('https://app.fixflow.example/#organization');
  });

  it('works without an origin, using local identifiers', () => {
    const data = JSON.parse(structuredData(undefined)) as { '@graph': Record<string, unknown>[] };
    expect(data['@graph'][0]?.['@id']).toBe('#organization');
    // The only absolute URL left is the schema.org context; nothing invents a host.
    expect(structuredData(undefined).match(/https?:\/\/[^"]+/g)).toEqual(['https://schema.org']);
  });
});

describe('headTags', () => {
  it('emits an absolute canonical and Open Graph tags when the origin is known', () => {
    const tags = headTags('https://app.fixflow.example');
    expect(tags).toContain('<link rel="canonical" href="https://app.fixflow.example/" />');
    expect(tags).toContain('property="og:url" content="https://app.fixflow.example/"');
    expect(tags).toContain(
      'property="og:image" content="https://app.fixflow.example/media/showcase.webp"',
    );
    expect(tags).toContain('name="twitter:card"');
    expect(tags).toContain('name="robots" content="index,follow');
  });

  it('omits the absolute URLs — and says why — when there is no origin', () => {
    const tags = headTags(undefined);
    expect(tags).not.toContain('rel="canonical"');
    expect(tags).not.toContain('og:url');
    expect(tags).toContain('SEO_SITE_URL');
    // A relative og:image is better than an invented host.
    expect(tags).toContain('property="og:image" content="/media/showcase.webp"');
  });

  it('declares no hreflang, because both languages share one URL', () => {
    expect(headTags('https://app.fixflow.example')).not.toContain('hreflang');
  });
});
