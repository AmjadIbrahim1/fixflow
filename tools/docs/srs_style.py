"""Shared styling and layout for the FixFlow SRS deliverables.

Everything here exists so the twenty-five documents in ``docs/deliverables`` look
like one deliverable rather than twenty-five files: the same cover, the same
typography, the same table treatment, the same footer with page numbers.

Numbers worth knowing before editing: A4 body text is 10.5 pt over 2 cm margins,
which is what makes a page hold about 550 words without feeling cramped; the brand
teal comes from the product's own design tokens so the PDFs match the application.
"""

from __future__ import annotations

from datetime import date
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / "docs" / "deliverables"
ASSETS = OUT / "assets"
LOGO = REPO / "apps" / "web" / "public" / "brand" / "fixflow-logo.png"

TEAL = RGBColor(0x0F, 0x76, 0x6E)
TEAL_DARK = RGBColor(0x0B, 0x3F, 0x3C)
INK = RGBColor(0x0F, 0x17, 0x2A)
MUTED = RGBColor(0x47, 0x55, 0x69)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)

PROJECT = "FixFlow"
PRODUCT_LINE = "Multi-tenant maintenance and facilities operations platform"
DOC_VERSION = "1.0"
DOC_DATE = date(2026, 12, 10)
CLASSIFICATION = "Internal / portfolio publication"


def _shade(cell, hex_fill: str) -> None:
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    cell._tc.get_or_add_tcPr().append(shd)


def _borders(paragraph, color: str = "CBD5E1", size: int = 6) -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    borders = OxmlElement("w:pBdr")
    for edge in ("top", "left", "bottom", "right"):
        element = OxmlElement(f"w:{edge}")
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), str(size))
        element.set(qn("w:space"), "6")
        element.set(qn("w:color"), color)
        borders.append(element)
    p_pr.append(borders)


def _field(paragraph, instruction: str) -> None:
    """A Word field (page number, TOC). Word fills it in when the file opens."""
    run = paragraph.add_run()
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = instruction
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    text = OxmlElement("w:t")
    text.text = "1"
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    run._r.append(begin)
    run._r.append(instr)
    run._r.append(separate)
    run._r.append(text)
    run._r.append(end)


class Doc:
    """One deliverable: a cover, a body built from blocks, and a footer."""

    def __init__(self, title: str, doc_id: str, summary: str) -> None:
        self.title = title
        self.doc_id = doc_id
        self.summary = summary
        self.document = Document()
        self._setup()

    # -- setup ----------------------------------------------------------
    def _setup(self) -> None:
        section = self.document.sections[0]
        section.page_width = Cm(21)
        section.page_height = Cm(29.7)
        section.left_margin = Cm(2)
        section.right_margin = Cm(2)
        section.top_margin = Cm(2)
        section.bottom_margin = Cm(1.8)

        normal = self.document.styles["Normal"]
        normal.font.name = "Calibri"
        normal.font.size = Pt(10.5)
        normal.font.color.rgb = INK
        normal.paragraph_format.space_after = Pt(6)
        normal.paragraph_format.line_spacing = 1.15

        for name, size, color, before in (
            ("Heading 1", 16, TEAL_DARK, 14),
            ("Heading 2", 12.5, TEAL, 10),
            ("Heading 3", 11, INK, 8),
        ):
            style = self.document.styles[name]
            style.font.name = "Calibri"
            style.font.size = Pt(size)
            style.font.bold = True
            style.font.color.rgb = color
            style.paragraph_format.space_before = Pt(before)
            style.paragraph_format.space_after = Pt(4)
            style.paragraph_format.keep_with_next = True

        footer = self.document.sections[0].footer
        line = footer.paragraphs[0]
        line.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = line.add_run(f"{self.doc_id} · {PROJECT} · v{DOC_VERSION} · page ")
        run.font.size = Pt(8)
        run.font.color.rgb = MUTED
        _field(line, "PAGE")
        tail = line.add_run(" of ")
        tail.font.size = Pt(8)
        tail.font.color.rgb = MUTED
        _field(line, "NUMPAGES")

    # -- cover ----------------------------------------------------------
    def cover(self) -> "Doc":
        if LOGO.exists():
            host = self.document.add_paragraph()
            host.alignment = WD_ALIGN_PARAGRAPH.CENTER
            host.add_run().add_picture(str(LOGO), width=Cm(3.2))

        gap = self.document.add_paragraph()
        gap.paragraph_format.space_after = Pt(40)

        kicker = self.document.add_paragraph()
        kicker.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = kicker.add_run("SOFTWARE REQUIREMENTS SPECIFICATION AND PROJECT RECORDS")
        run.font.size = Pt(9)
        run.font.bold = True
        run.font.color.rgb = MUTED
        run.font.name = "Calibri"

        title = self.document.add_paragraph()
        title.alignment = WD_ALIGN_PARAGRAPH.CENTER
        title_run = title.add_run(self.title)
        title_run.font.size = Pt(30)
        title_run.font.bold = True
        title_run.font.color.rgb = TEAL_DARK

        subtitle = self.document.add_paragraph()
        subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
        sub_run = subtitle.add_run(self.summary)
        sub_run.font.size = Pt(12)
        sub_run.font.color.rgb = MUTED
        sub_run.font.italic = True

        spacer = self.document.add_paragraph()
        spacer.paragraph_format.space_after = Pt(26)

        meta = self.document.add_table(rows=0, cols=2)
        meta.alignment = WD_TABLE_ALIGNMENT.CENTER
        for key, value in (
            ("Document ID", self.doc_id),
            ("Product", f"{PROJECT} — {PRODUCT_LINE}"),
            ("Version", DOC_VERSION),
            ("Date", DOC_DATE.strftime("%d %B %Y")),
            ("Status", "Baseline"),
            ("Classification", CLASSIFICATION),
            ("Prepared by", "Amjad Ibrahim"),
            ("Repository", "github.com/AmjadIbrahim1/fixflow"),
        ):
            row = meta.add_row().cells
            row[0].text = key
            row[1].text = value
            row[0].paragraphs[0].runs[0].font.bold = True
            row[0].paragraphs[0].runs[0].font.size = Pt(9.5)
            row[1].paragraphs[0].runs[0].font.size = Pt(9.5)
            _shade(row[0], "F1F5F9")
        self.document.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
        return self

    # -- body blocks ----------------------------------------------------
    def h1(self, text: str) -> "Doc":
        self.document.add_heading(text, level=1)
        return self

    def h2(self, text: str) -> "Doc":
        self.document.add_heading(text, level=2)
        return self

    def h3(self, text: str) -> "Doc":
        self.document.add_heading(text, level=3)
        return self

    def p(self, text: str) -> "Doc":
        """Body text. ``**bold lead.**`` at the start of a paragraph is honoured."""
        paragraph = self.document.add_paragraph()
        if text.startswith("**") and ".**" in text:
            end = text.index(".**") + 3
            lead = paragraph.add_run(text[2:end - 1])
            lead.bold = True
            paragraph.add_run(text[end:])
        else:
            paragraph.add_run(text)
        return self

    def bullets(self, items: list[str]) -> "Doc":
        for item in items:
            paragraph = self.document.add_paragraph(style="List Bullet")
            paragraph.paragraph_format.space_after = Pt(3)
            if " — " in item:
                lead, rest = item.split(" — ", 1)
                run = paragraph.add_run(lead)
                run.bold = True
                paragraph.add_run(" — " + rest)
            else:
                paragraph.add_run(item)
        return self

    def numbered(self, items: list[str]) -> "Doc":
        for index, item in enumerate(items, start=1):
            paragraph = self.document.add_paragraph()
            paragraph.paragraph_format.left_indent = Cm(0.6)
            paragraph.paragraph_format.first_line_indent = Cm(-0.6)
            paragraph.paragraph_format.space_after = Pt(3)
            run = paragraph.add_run(f"{index}.  ")
            run.bold = True
            paragraph.add_run(item)
        return self

    def table(self, header: list[str], rows: list[list[str]], widths: list[float] | None = None) -> "Doc":
        table = self.document.add_table(rows=1, cols=len(header))
        table.style = "Table Grid"
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        head = table.rows[0].cells
        for index, label in enumerate(header):
            head[index].text = ""
            paragraph = head[index].paragraphs[0]
            run = paragraph.add_run(label)
            run.bold = True
            run.font.size = Pt(9)
            run.font.color.rgb = WHITE
            _shade(head[index], "0F766E")
        for row_values in rows:
            cells = table.add_row().cells
            for index, value in enumerate(row_values):
                cells[index].text = ""
                paragraph = cells[index].paragraphs[0]
                run = paragraph.add_run(str(value))
                run.font.size = Pt(9)
        if widths:
            for row in table.rows:
                for index, width in enumerate(widths):
                    row.cells[index].width = Cm(width)
        self.document.add_paragraph().paragraph_format.space_after = Pt(2)
        return self

    def code(self, text: str) -> "Doc":
        for line in text.strip("\n").splitlines():
            paragraph = self.document.add_paragraph()
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.left_indent = Cm(0.4)
            run = paragraph.add_run(line if line else " ")
            run.font.name = "Consolas"
            run.font.size = Pt(8.5)
            _shade(paragraph._p.get_or_add_pPr().getparent(), "FFFFFF") if False else None
        return self

    def note(self, text: str) -> "Doc":
        paragraph = self.document.add_paragraph()
        paragraph.paragraph_format.left_indent = Cm(0.3)
        paragraph.paragraph_format.space_before = Pt(4)
        paragraph.paragraph_format.space_after = Pt(8)
        run = paragraph.add_run("Note.  ")
        run.bold = True
        run.font.color.rgb = TEAL
        run.font.size = Pt(9.5)
        body = paragraph.add_run(text)
        body.font.size = Pt(9.5)
        body.font.color.rgb = MUTED
        _borders(paragraph)
        return self

    def figure(self, path: Path, caption: str, width_cm: float = 16.5) -> "Doc":
        host = self.document.add_paragraph()
        host.alignment = WD_ALIGN_PARAGRAPH.CENTER
        if path.exists():
            host.add_run().add_picture(str(path), width=Cm(width_cm))
        cap = self.document.add_paragraph()
        cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = cap.add_run(caption)
        run.font.size = Pt(8.5)
        run.font.italic = True
        run.font.color.rgb = MUTED
        return self

    def landscape(self) -> "Doc":
        """Start a landscape section, for a figure that needs the wider page."""
        section = self.document.add_section(WD_SECTION.NEW_PAGE)
        section.orientation = 1
        section.page_width = Cm(29.7)
        section.page_height = Cm(21)
        return self

    def portrait(self) -> "Doc":
        section = self.document.add_section(WD_SECTION.NEW_PAGE)
        section.orientation = 0
        section.page_width = Cm(21)
        section.page_height = Cm(29.7)
        return self

    # -- output ---------------------------------------------------------
    def save(self, filename: str) -> Path:
        OUT.mkdir(parents=True, exist_ok=True)
        target = OUT / filename
        self.document.save(target)
        return target
