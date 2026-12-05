# Design sources

The two images the product's identity and landing page were built from. They are
the **originals**: the web app never serves these files directly, because both are
megabytes past what a page should download.

| Source                                    | What it is                                        | Served derivative                                                                                   |
| ----------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `logo-source.png` (1254×1254)             | The FixFlow mark, colour artwork on a black field | `apps/web/public/brand/fixflow-logo.png` (256²), `favicon.png` (64²), `apple-touch-icon.png` (180²) |
| `landing-showcase-source.png` (1536×1024) | The landing artwork                               | `apps/web/public/media/showcase.webp` (1200×800, quality 84) and `showcase.png` (the fallback)      |

Both derivatives are produced with Pillow: resize with LANCZOS, then `optimize=True`
for PNG or `quality=84` for WebP. The landing page uses the WebP through a
`<picture>` element and keeps the PNG as the fallback, and the logo is displayed
inside a rounded tile (`ring-1 ring-white/10`) because its own background is part
of the artwork.

The brand tile, the favicon, and the landing hero all read these files by their
public paths, so replacing the artwork means replacing the derived file — not the
components.
