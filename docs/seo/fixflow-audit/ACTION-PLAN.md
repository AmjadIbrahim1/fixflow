# FixFlow — SEO Action Plan

Budget: one engineer, evenings. Ordered by what unblocks the next thing, not by category.

## Status (2026-12-06)

**Closed:** items 1, 3, 4, 5, 6, 8, 9 and 7 (bundle split) — see [BEFORE-AFTER.md](BEFORE-AFTER.md).
**Still open, with the reason:** item 2 needs a host that serves the two files as
static assets (proved on `vite preview`; no deployment available), and item 10
(audience sections) plus hreflang are content/product decisions, not code — hreflang
would need per-language URLs that do not exist.

## Quick wins (Days 1–7)

| #    | Action                                                                                                                                      | Priority | Surface      | Effort | Unblocks / depends on                         | Verify or falsify                                                                                   | Leading indicator                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------ | ------ | --------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 1 ✅ | **Done**: generated at build by `apps/web/seo/plugin.ts` — real files, correct content types, `Sitemap:` line only when the origin is known | Critical | Codebase/CMS | Low    | Nothing                                       | `curl -sI /robots.txt` → `text/plain`; body starts with `User-agent:`; `/sitemap.xml` parses as XML | A crawler receives a rule set instead of a page |
| 2    | Return 404 — not the shell — for a missing static file (`/robots.txt`, `/manifest.webmanifest`) on the host                                 | High     | Hosting/DNS  | Low    | Depends on 1 for the two files that now exist | Request a path with an unknown extension and check the status                                       | No HTML 200 for non-page paths                  |
| 3 ✅ | **Done**: injected at build from `SEO_SITE_URL`; absolute when known, omitted with a warning when not                                       | High     | Codebase/CMS | Low    | Needs the final public URL                    | View source: exactly one canonical, absolute                                                        | Shared links render a card                      |
| 4 ✅ | **Done**: `Organization` + `WebSite` + `SoftwareApplication`, no price or rating                                                            | High     | Codebase/CMS | Low    | Needs the final URL and logo                  | Rich Results test: two entities, no errors                                                          | The entity is machine-readable                  |
| 5    | Publish `fixes/llms.txt` at `/llms.txt`                                                                                                     | Medium   | Codebase/CMS | Low    | Nothing                                       | `GET /llms.txt` → `text/plain`                                                                      | Assistants have a quotable summary              |

## Strategic investments (Weeks 2–8)

| #   | Action                                                                                                                                                                        | Priority | Surface      | Effort | Unblocks / depends on                 | Verify or falsify                                                   | Leading indicator                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------ | ------ | ------------------------------------- | ------------------------------------------------------------------- | -------------------------------- |
| 6   | Prerender the `/` route at build time so the hero copy and `h1` exist without JavaScript (e.g. `vite-plugin-prerender`, or a hand-written `index.html` for the landing route) | High     | Codebase/CMS | Medium | Makes 3–5 count for non-JS clients    | `curl /` contains `كل طلب صيانة` and one `<h1>`                     | Bing and unfurlers see content   |
| 7   | Split the landing bundle out of the app entry (separate vendor chunk for the dashboard, charts and i18n)                                                                      | High     | Codebase/CMS | Medium | —                                     | Landing loads no dashboard chunk; entry < 200 KiB gzipped           | LCP below 2.5 s at p75           |
| 8   | `X-Robots-Tag: noindex` on `/app/*`                                                                                                                                           | Medium   | Hosting/DNS  | Low    | Prevents an empty shell being indexed | `curl -sI` an `/app` route                                          | Index holds only public pages    |
| 9   | Point the landing call to action at `/login` instead of `/app/dashboard`                                                                                                      | Low      | Codebase/CMS | Low    | —                                     | No public anchor resolves into a guard                              | No redirect chains for crawlers  |
| 10  | One section and one FAQ block per audience (property manager, compound, facilities), in both languages                                                                        | Medium   | Codebase/CMS | High   | Needs 6                               | Rendered word count above 400; FAQ questions match the keyword list | Query coverage in Search Console |

## Phase 3–4 (Month 2+, blocked on decisions)

- **hreflang and per-language URLs.** Both languages are complete; nothing tells a search engine they
  are the same page in two languages. This needs a URL decision (`/en/…` or a subdomain) before it can
  be implemented, so it is listed rather than scheduled.
- **Search Console.** Nothing can be measured until a domain exists. Add it the day the demo is
  deployed and track impressions before clicks.

## 30-day recheck protocol (2027-01-06)

1. `curl -sI /robots.txt` → `text/plain`; body starts with `User-agent:`.
2. `/sitemap.xml` parses as XML and lists only public routes.
3. `curl /` returns the hero copy and one `h1` with JavaScript disabled.
4. One canonical, one `og:title`, one `og:image` in the response.
5. The JSON-LD graph validates with no errors.
6. Lighthouse on the deployed host: performance ≥ 90, LCP < 2.5 s.
7. Re-run `validate_audit_data.py` on a refreshed `audit-data.json` and diff the score.
