"""Builds every FixFlow SRS deliverable in ``docs/deliverables``.

Run from the repository root:

    python tools/docs/build_srs.py

The registry below is the contract: one entry per file the set publishes. Adding a
document means adding a row and a builder, so it is impossible to ship a file
nobody regenerates or a builder output nobody can find.
"""

from __future__ import annotations

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import content_part1 as p1  # noqa: E402
import content_part2 as p2  # noqa: E402
import content_part3 as p3  # noqa: E402
from srs_style import Doc, OUT  # noqa: E402

# (filename, document id, title, subtitle, builder)
REGISTRY: list[tuple[str, str, str, str, object]] = [
    (
        "Purpose.docx",
        "FF-SRS-001",
        "Purpose",
        "Why this product exists, what it covers, and who should read which part of the set",
        p1.purpose,
    ),
    (
        "Intended Audience and Reading Suggestions.docx",
        "FF-SRS-002",
        "Intended Audience and Reading Suggestions",
        "Five reader groups and the shortest path through the set for each",
        p1.audience,
    ),
    (
        "Product_Perspective.docx",
        "FF-SRS-003",
        "Product Perspective",
        "Where FixFlow sits, what crosses its boundaries, and the design posture behind it",
        p1.perspective,
    ),
    (
        "Product Functions.docx",
        "FF-SRS-004",
        "Product Functions",
        "Nine functional areas, the request lifecycle, and where each is implemented",
        p1.functions,
    ),
    (
        "UserClassesAndCharacteristics.docx",
        "FF-SRS-005",
        "User Classes and Characteristics",
        "Six classes of user, their authority, and the design decisions their habits force",
        p1.user_classes,
    ),
    (
        "OperatingEnvironment.docx",
        "FF-SRS-006",
        "Operating Environment",
        "Client, server and environment requirements, with the versions actually deployed",
        p1.operating_environment,
    ),
    (
        "DesignandImplementationConstraints.docx",
        "FF-SRS-007",
        "Design and Implementation Constraints",
        "Ten constraints, what each forces, and the cost accepted for it",
        p1.constraints,
    ),
    (
        "Assumptions and Dependencies.docx",
        "FF-SRS-008",
        "Assumptions and Dependencies",
        "What this set assumes is true, and what happens when it is not",
        p1.assumptions,
    ),
    (
        "Reference.docx",
        "FF-SRS-009",
        "References",
        "Standards followed, project artefacts relied on, and third-party documentation consulted",
        p1.reference,
    ),
    (
        "DocumentConventions.docx",
        "FF-SRS-010",
        "Document Conventions",
        "Identifiers, requirement language, typography and evidence rules used across the set",
        p1.conventions,
    ),
    (
        "Non Functional Requirements.docx",
        "FF-SRS-011",
        "Non-Functional Requirements",
        "Performance, security, reliability, usability and maintainability, each with its evidence",
        p2.nfr,
    ),
    (
        "Software Quality Attributes.docx",
        "FF-SRS-012",
        "Software Quality Attributes",
        "The ISO/IEC 25010 posture and the trade made for every attribute",
        p2.quality,
    ),
    (
        "Business Rules.docx",
        "FF-SRS-013",
        "Business Rules",
        "The invariants a tenant would notice if they broke, and where each is enforced",
        p2.business_rules,
    ),
    (
        "Hardware_Interfaces_Software_Interfaces_Communication_Interfaces.docx",
        "FF-SRS-014",
        "Hardware, Software and Communication Interfaces",
        "Every boundary of the system, what crosses it, and how a failure is presented",
        p2.interfaces,
    ),
    (
        "ERD.docx",
        "FF-SRS-015",
        "Entity Relationship Diagram",
        "Forty-one tables in nine domains, and the rules the schema enforces rather than promises",
        p2.erd,
    ),
    (
        "Use Case Diagram.docx",
        "FF-SRS-016",
        "Use Case Diagram",
        "Seven actors, sixteen use cases, and what the diagram deliberately leaves out",
        p2.use_case,
    ),
    (
        "Front-end_Time_Line.docx",
        "FF-SRS-017",
        "Front-end Timeline",
        "Twenty-eight weeks of front-end work in six blocks, and why the order is that order",
        p2.timeline,
    ),
    (
        "Architecture.docx",
        "FF-SRS-018",
        "Architecture",
        "Two processes, one database, and the decisions worth defending",
        p2.architecture,
    ),
    (
        "Implementation Plan.docx",
        "FF-SRS-020",
        "Implementation Plan",
        "Fifteen phases, their deliverables and the gate that closed each one",
        p3.implementation_plan,
    ),
    (
        "DeploymentPlan.docx",
        "FF-SRS-021",
        "Deployment Plan",
        "Topology, configuration, the provisioning procedure and rollback",
        p3.deployment,
    ),
    (
        "Testing_Document.docx",
        "FF-SRS-022",
        "Testing Document",
        "What is tested, at which layer, the last real run, and what is not covered",
        p3.testing,
    ),
    (
        "User Documentation .docx",
        "FF-SRS-023",
        "User Documentation",
        "Orientation for each role: vocabulary, screens and the things that surprise people",
        p3.user_docs,
    ),
    (
        "User Manual.docx",
        "FF-SRS-024",
        "User Manual",
        "Task-oriented walkthroughs for filing, triage, execution, closing and administration",
        p3.user_manual,
    ),
    (
        "Project Documentation.docx",
        "FF-SRS-025",
        "Project Documentation",
        "How the product was built, the defects that changed it, and the practices worth keeping",
        p3.project_doc,
    ),
    (
        "Proposal.docx",
        "FF-SRS-026",
        "Proposal",
        "The problem, the mechanism that fixes it, and why this implementation is credible",
        p3.proposal,
    ),
    (
        "RiskRegister.docx",
        "FF-SRS-027",
        "Risk Register",
        "Ten risks, scored before mitigation, with the mechanism that would fail",
        p3.risk,
    ),
    (
        "Glossary.docx",
        "FF-SRS-028",
        "Glossary",
        "The vocabulary used by the product, the schema and this document set",
        p3.glossary,
    ),
    (
        "ReleaseNotes.docx",
        "FF-SRS-029",
        "Release Notes",
        "What v0.3.1 contains, and the limitations it states openly",
        p3.release_notes,
    ),
    (
        "backend.pdf",
        "FF-SRS-019",
        "Backend",
        "The API: composition, middleware order, tenancy, error contract and what the worker owns",
        p2.backend,
    ),
]


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    built: list[tuple[str, int]] = []

    for filename, doc_id, title, summary, builder in REGISTRY:
        # The backend document is published as PDF; the source is kept beside it.
        target = filename.replace(".pdf", ".docx")
        doc = Doc(title, doc_id, summary).cover()
        builder(doc)
        path = doc.save(target)
        built.append((path.name, path.stat().st_size))

    for name, size in built:
        print(f"  {name:<62} {size:>8,} bytes")
    print(f"\n{len(built)} documents written to {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
