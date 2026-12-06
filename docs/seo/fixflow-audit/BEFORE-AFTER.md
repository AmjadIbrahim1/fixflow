# FixFlow — SEO remediation: before and after

Every number here was produced in this session on the **production build**
(`pnpm -C apps/web build` → `apps/web/dist`), not on the dev server. The "before"
row is the measurement recorded by the original audit; the "after" row repeats the
same tool with the same preset.

## Lighthouse 12 — production build

| Run                           | Server                                              | Performance | SEO     | a11y    | Best practices | FCP       | LCP       | TBT   | CLS   | Transfer    |
| ----------------------------- | --------------------------------------------------- | ----------- | ------- | ------- | -------------- | --------- | --------- | ----- | ----- | ----------- |
| **Before** (audit)            | plain static server (no compression, no keep-alive) | **68**      | not run | not run | not run        | 4.9 s     | **5.4 s** | 40 ms | 0     | 870 KiB     |
| **After**, same server        | plain static server                                 | —           | —       | —       | —              | **0.9 s** | **1.1 s** | —     | —     | 857 KiB     |
| **After**, production preview | `vite preview` (compression, keep-alive)            | **100**     | **100** | 100     | 96             | **0.5 s** | **0.6 s** | 0 ms  | 0.022 | **330 KiB** |

The middle row is the fair comparison — same server as the "before" run. The LCP
improvement comes from the critical path, not from fewer bytes: the landing page
no longer parses the chart library (207 modules), the socket client, or the signed-in
app shell before its first paint. The last row is what a real host serves, and it is
where the SEO category finally has something to score.

## What the served bytes contain

| Check                       | Before                                   | After                                                                                                                             |
| --------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /robots.txt`           | `200 text/html`, 2,691 B — the SPA shell | `200 text/plain`, 526 B — real rules                                                                                              |
| `GET /sitemap.xml`          | `200 text/html`, 2,691 B — the SPA shell | `200 text/xml`, 233 B — one `<url>`                                                                                               |
| Raw `/` (no JavaScript)     | 2,691 B; **0** `h1`, 0 words, 0 anchors  | 37,429 B; **1** `h1`, 141 words, 4 anchors                                                                                        |
| `<title>`                   | present                                  | present, unchanged                                                                                                                |
| `<meta name="description">` | present                                  | present, unchanged                                                                                                                |
| `<link rel="canonical">`    | **absent**                               | absolute, from `SEO_SITE_URL`                                                                                                     |
| Open Graph                  | **none**                                 | `og:type`, `og:site_name`, `og:title`, `og:description`, `og:image`, `og:url`, `og:locale`, `og:locale:alternate`                 |
| Twitter card                | **none**                                 | `summary_large_image` + title/description/image                                                                                   |
| JSON-LD                     | **0 blocks**                             | `Organization` + `WebSite` + `SoftwareApplication`, 1 block                                                                       |
| `<meta name="robots">`      | absent                                   | `index,follow,max-image-preview:large`                                                                                            |
| hreflang                    | absent                                   | **still absent, deliberately** — one URL serves both languages; a hreflang pointing at a URL that does not exist is a crawl error |

## Proof of the browser path

- Prerendered HTML is replaced by the React tree on boot (`createRoot`, no
  hydration mismatch); the h1 is visible, the console shows only the expected
  `401` for an anonymous `/auth/me`, and the primary call to action reaches
  `/login` in a real click.
- `pnpm e2e` → **9 passed** against the live stack (sign-in, sign-out, the full
  request lifecycle, tenant isolation) — the change did not break the app.

## What is still open (needs something this machine does not have)

1. **A real deployment origin.** `SEO_SITE_URL` has no default. The verification
   build above used `https://fixflow.example` as a build input; the repository
   contains no domain, and a build without the variable emits `robots.txt` with no
   `Sitemap:` line and **no** `sitemap.xml`. Set it in the deployment pipeline.
2. **A host that serves the two files as static assets.** Vite emits them into
   `dist/`; a production host must not rewrite `/robots.txt` or `/sitemap.xml` to
   `index.html`. `vercel.json` does not rewrite them (its rewrites are `/api/*` and
   `/socket.io/*`), and `vite preview` serves them with the right types — but the
   deployed host was not exercised because there is no deployment.
3. **Chromium at build time for the prerender.** Without it the script warns and
   keeps the SPA shell (no SEO content, no error). A slim CI image must either
   install Chromium or accept the fallback; `PRERENDER=0` opts out explicitly.
4. **Search Console / CrUX.** Still unmeasurable here; the audit's keyword and
   authority sections remain unmeasured by design.
