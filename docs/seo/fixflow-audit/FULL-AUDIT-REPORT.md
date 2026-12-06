# FixFlow — Full SEO Audit Report

**Audited:** `http://127.0.0.1:5173/` (the only public surface: the landing page) · **Date:** 2026-12-06
**Health score: 45 / 100** — the product has a clean technical foundation and almost no search surface.

## Remediation status (2026-12-06)

The findings in this report were **implemented**, not re-described. Every number
below was measured on the production build; the full before/after table, including
the Lighthouse runs and the raw HTTP responses, is in
[BEFORE-AFTER.md](BEFORE-AFTER.md).

| Finding                                                 | State now                                                                                                                    | Where                        |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `/robots.txt` and `/sitemap.xml` returned the SPA shell | **fixed** — real files emitted at build, correct content types, `Sitemap:` line only when the origin is known                | `apps/web/seo/plugin.ts`     |
| No sitemap                                              | **fixed** — one public URL, no auth screens, no localhost, generated from `SEO_SITE_URL`                                     | `apps/web/seo/plugin.ts`     |
| No canonical                                            | **fixed** — absolute canonical when the origin is set, omitted with a warning when it is not                                 | `apps/web/seo/plugin.ts`     |
| No Open Graph / Twitter card                            | **fixed** — both, per page, with a relative image only when there is no origin                                               | `apps/web/seo/plugin.ts`     |
| No structured data                                      | **fixed** — `Organization`, `WebSite`, `SoftwareApplication`; no price, rating or review                                     | `apps/web/seo/plugin.ts`     |
| Raw HTML had no h1, copy or links                       | **fixed** — the landing route is prerendered into `dist/index.html` at build                                                 | `apps/web/seo/prerender.mjs` |
| A public call to action pointed into a guarded route    | **fixed** — anonymous visitor goes to `/login`                                                                               | `landing-page.tsx`           |
| LCP 5.4 s / 870 KiB                                     | **improved** — 1.1 s on the same server, 0.6 s on a compressing one; entry chunk 736 → 514 KiB                               | `vite.config.ts`, `main.tsx` |
| hreflang                                                | **not added, deliberately** — the two languages share one URL, so a hreflang pair would point at addresses that do not exist | —                            |
| Duplicate code, project conventions                     | unchanged by this task (tracked in `project.md` §54)                                                                         | —                            |

## Executive verdict

FixFlow's public page is well-built and almost invisible. The markup that ships today is correct as
markup — one title, one `h1`, a real description, `lang`/`dir` set before first paint — but a crawler
that does not run JavaScript receives 2,691 bytes of empty shell, `robots.txt` answers with that same
shell instead of a rule set, and there is no canonical, no Open Graph, no structured data and no
sitemap. Performance is the second problem: the production build scores **68** with **LCP 5.4 s**
against a 2.5 s target, because one landing page downloads the whole application bundle.

Three findings are worth acting on this week; none of them is a rewrite. **The blocking issue is that
nothing about this site is discoverable**: a search engine, a social unfurler and an AI assistant all
have to guess what FixFlow is from JavaScript they may never execute.

## Coverage and data limitations

| Data                                            | Status                                                                                                                                                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crawl                                           | **Not possible.** Claude SEO's `crawl_site.py` and `render_page.py` refuse a loopback host (SSRF guard) and no public deployment exists. Two captures — raw HTTP response and Chromium-rendered DOM — stand in for a crawl. |
| On-page facts                                   | **Measured** with the plugin's `page_checks.py`, on both captures.                                                                                                                                                          |
| Performance                                     | **Measured** with Lighthouse 12 against `apps/web/dist` on a local static server (and, separately, against the Vite dev server). Local server: no compression, no HTTP/2 — treat the score as a floor.                      |
| robots.txt / sitemap / manifest                 | **Probed** over HTTP. All three answer 200 with the SPA shell.                                                                                                                                                              |
| Google Search Console, CrUX, GA4, PageSpeed API | **Not measured** — no credentials.                                                                                                                                                                                          |
| Backlinks, keyword volumes, competitors         | **Not measured** — no data source. The audit therefore contains no keyword or authority numbers, and none were invented.                                                                                                    |

## Weighted score breakdown

| Category                 | Weight   | Score  | One line                                                                                                |
| ------------------------ | -------- | ------ | ------------------------------------------------------------------------------------------------------- |
| Technical SEO            | 22%      | **35** | No robots, no sitemap, no canonical; the server answers a rule-set request with HTML.                   |
| Content Quality          | 23%      | **45** | 100 visible words; the title's own terms never appear in the body.                                      |
| On-Page SEO              | 20%      | **70** | Title, description and heading are correct — for a renderer that runs JavaScript.                       |
| Schema / Structured Data | 10%      | **0**  | Nothing at all.                                                                                         |
| AI Search Readiness      | 10%      | **25** | No `llms.txt`, no entity data, no crawler policy.                                                       |
| Images                   | 5%       | **70** | One image, empty `alt`, served as WebP.                                                                 |
| Performance (CWV)        | 10%      | **68** | LCP 5.4 s, 870 KiB for one page.                                                                        |
| **Weighted total**       | **100%** | **45** | Validated envelope: `audit-data.json` passes `validate_audit_data.py` (7 checks, 0 errors, 0 warnings). |

## Top findings, in the order to fix them

1. **`robots.txt` and `sitemap.xml` are the application HTML.** Every path returns
   `index.html` with 200 (`/robots.txt`, `/sitemap.xml`, `/manifest.webmanifest` — all 2,691 bytes,
   identical). A crawler asking for the rules is told "here is a page"; there is no rule set, no
   sitemap reference, and no policy for AI crawlers. _Technical, Critical, effort Low._
2. **The page has no body for a non-JS crawler.** The raw response contains `<div id="root"></div>`
   and a module script: no `h1`, no paragraph, no internal link. Google's renderer will eventually
   see the copy; Bing's first pass, every social unfurler and most AI crawlers will not.
   _On-page, High, effort Medium._
3. **No canonical, no Open Graph, no Twitter card.** A shared link shows a bare URL; `page_checks.py`
   reports `canonical_status: missing` and `open_graph: {}`. _Technical/On-page, Medium, effort Low._
4. **No structured data.** `jsonld_blocks: 0`. The name, the category and the Egyptian market are
   undeclared. _Schema, High, effort Low._
5. **LCP 5.4 s / 870 KiB.** Route splitting exists (`lazy()` per feature) but the vendor chunk carries
   the whole app. _Performance, High, effort Medium._
6. **Arabic and English are both complete, and neither can rank separately.** There is one URL and no
   `hreflang`; the language is a client-side preference, not an address. _Technical, Medium, effort
   Medium — this one is a product decision, not a meta tag._

## What already works (do not break it)

- `lang`, `dir`, `charset` and `viewport` are correct, and `lang`/`dir` are applied by an inline script
  **before first paint**, so the page never flips direction after load.
- One `h1`, zero skipped heading levels, no generic anchor text, no mixed content, CLS measured 0.
- The copy is specific to the product's domain (requests, work orders, SLA, invoices) rather than
  generic SaaS filler, in both languages.
- The UI is authenticated behind one origin with a first-party `/api` proxy, which keeps the session
  cookie first-party and gives the public page a clean, cookie-free HTML response.

## Fix kit (ready to apply, not applied)

`fixes/` contains the artifacts this audit would ship: `robots.txt`, `sitemap.xml`, the meta block for
`apps/web/index.html`, the JSON-LD graph, and `llms.txt`. They are written to be copied into
`apps/web/public/` and `apps/web/index.html`; nothing in the application was changed by this audit.

## Limitations, stated

Category scores are judgements from the evidence listed above, not the output of a scoring model.
The dev-server performance run (score 52, FCP 17.3 s) is a development artefact and is recorded in
`raw/` only so it is not mistaken for the deployed number. A real audit needs a public URL: until
there is one, this is an audit of an application that happens to render a page.
