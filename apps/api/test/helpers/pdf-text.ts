import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * Reading a generated PDF back (P9-T4).
 *
 * A test that only asserts "the bytes start with %PDF" proves the renderer ran,
 * not that the report says anything. Extracting the text is what turns "a file was
 * produced" into "the document contains this request".
 *
 * `pdfjs-dist` is a **dev** dependency for exactly that reason: production writes
 * PDFs and never reads them, so shipping a parser to read our own output would be
 * paying for a test in the image.
 *
 * The legacy build is the one pdf.js documents for Node — the default build
 * assumes a browser DOM and warns on import.
 */
export interface ExtractedPdf {
  /** Page count as pdf.js sees it; a report with zero pages failed to render. */
  pages: number;
  /** Every page's text, in reading order, joined for a substring assertion. */
  text: string;
  /** Page 1's size in PDF points, so a caller can tell portrait from landscape. */
  size: { width: number; height: number };
}

export async function extractPdfText(bytes: Uint8Array): Promise<ExtractedPdf> {
  const task = getDocument({ data: bytes, useSystemFonts: true });

  try {
    const document = await task.promise;
    let text = '';

    for (let index = 1; index <= document.numPages; index += 1) {
      const page = await document.getPage(index);
      const content = await page.getTextContent();
      text += `${content.items.map((item) => ('str' in item ? item.str : '')).join(' ')} `;
    }

    const first = await document.getPage(1);
    const viewport = first.getViewport({ scale: 1 });

    return {
      pages: document.numPages,
      text,
      size: { width: viewport.width, height: viewport.height },
    };
  } finally {
    // Releases the worker's fonts and buffers; without it the process keeps a
    // worker alive per document and the suite hangs at exit.
    await task.destroy();
  }
}

/**
 * Whether the extracted text carries shaped Arabic.
 *
 * Chromium embeds a subset font whose glyphs map back through a `ToUnicode` table,
 * and Arabic comes back in **presentation forms** (`ﺎ`, `ﻳ`) rather than logical
 * code points. That is the signature of real shaping: unshaped text — or a font
 * with no Arabic at all — would extract nothing in this range.
 */
export function hasShapedArabic(text: string): boolean {
  return /[\uFB50-\uFDFF\uFE70-\uFEFF]/u.test(text);
}
