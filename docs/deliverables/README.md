# FixFlow — specification and project records

Twenty-nine documents covering what FixFlow is, what it must do, how it is built, how it is tested
and how it is used. They are generated, not hand-assembled:

```bash
python tools/docs/build_srs.py     # rebuilds every .docx in this folder
```

The builder in [`tools/docs/`](../../tools/docs) owns the cover, typography and table treatment, so
the set reads as one deliverable. Content lives beside it in `content_part1/2/3.py`; editing a
document means editing a block there and re-running the command.

## Reading order

| If you are…               | Start with                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Evaluating the product    | [Purpose](Purpose.docx) → [Product Functions](Product%20Functions.docx) → [User Documentation .docx](User%20Documentation%20.docx)                                                                                 |
| Reviewing the engineering | [Architecture](Architecture.docx) → [ERD](ERD.docx) → [Non Functional Requirements](Non%20Functional%20Requirements.docx) → [Testing Document](Testing_Document.docx)                                              |
| Joining the project       | [Architecture](Architecture.docx) → [Business Rules](Business%20Rules.docx) → [Design and Implementation Constraints](DesignandImplementationConstraints.docx) → [Implementation Plan](Implementation%20Plan.docx) |
| Operating it              | [Operating Environment](OperatingEnvironment.docx) → [Deployment Plan](DeploymentPlan.docx) → [User Manual](User%20Manual.docx)                                                                                    |
| Using it                  | [User Documentation .docx](User%20Documentation%20.docx) → [User Manual](User%20Manual.docx)                                                                                                                       |

## The set

| #   | Document                                                                                                                 | What it answers                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| 001 | [Purpose](Purpose.docx)                                                                                                  | Why the product exists and what is in scope         |
| 002 | [Intended Audience and Reading Suggestions](Intended%20Audience%20and%20Reading%20Suggestions.docx)                      | Who reads what, first                               |
| 003 | [Product Perspective](Product_Perspective.docx)                                                                          | Where it sits and what crosses its boundaries       |
| 004 | [Product Functions](Product%20Functions.docx)                                                                            | The nine functional areas and the request lifecycle |
| 005 | [User Classes and Characteristics](UserClassesAndCharacteristics.docx)                                                   | Six classes, their rights, their habits             |
| 006 | [Operating Environment](OperatingEnvironment.docx)                                                                       | Client, server and environment requirements         |
| 007 | [Design and Implementation Constraints](DesignandImplementationConstraints.docx)                                         | Ten constraints and what each costs                 |
| 008 | [Assumptions and Dependencies](Assumptions%20and%20Dependencies.docx)                                                    | What is assumed, and what happens if it is false    |
| 009 | [Reference](Reference.docx)                                                                                              | Standards, artefacts and third-party documentation  |
| 010 | [Document Conventions](DocumentConventions.docx)                                                                         | Identifiers, requirement language, evidence rules   |
| 011 | [Non Functional Requirements](Non%20Functional%20Requirements.docx)                                                      | Performance, security, reliability, usability       |
| 012 | [Software Quality Attributes](Software%20Quality%20Attributes.docx)                                                      | The quality posture and every trade made            |
| 013 | [Business Rules](Business%20Rules.docx)                                                                                  | The invariants, and where each is enforced          |
| 014 | [Hardware, Software and Communication Interfaces](Hardware_Interfaces_Software_Interfaces_Communication_Interfaces.docx) | Every boundary and its failure mode                 |
| 015 | [ERD](ERD.docx)                                                                                                          | Forty-one tables in nine domains                    |
| 016 | [Use Case Diagram](Use%20Case%20Diagram.docx)                                                                            | Seven actors, sixteen use cases                     |
| 017 | [Front-end Timeline](Front-end_Time_Line.docx)                                                                           | Twenty-eight weeks and why that order               |
| 018 | [Architecture](Architecture.docx)                                                                                        | Two processes, one database, the decisions          |
| 019 | [Backend](backend.pdf)                                                                                                   | The API: layers, middleware order, error contract   |
| 020 | [Implementation Plan](Implementation%20Plan.docx)                                                                        | Fifteen phases and their gates                      |
| 021 | [Deployment Plan](DeploymentPlan.docx)                                                                                   | Topology, configuration, procedure, rollback        |
| 022 | [Testing Document](Testing_Document.docx)                                                                                | What is tested, the last run, what is not covered   |
| 023 | [User Documentation .docx](User%20Documentation%20.docx)                                                                 | Orientation for each role                           |
| 024 | [User Manual](User%20Manual.docx)                                                                                        | Task-oriented walkthroughs                          |
| 025 | [Project Documentation](Project%20Documentation.docx)                                                                    | How it was built and what broke                     |
| 026 | [Proposal](Proposal.docx)                                                                                                | The problem, the fix, the credibility               |
| 027 | [Risk Register](RiskRegister.docx)                                                                                       | Ten risks, scored, with mitigations                 |
| 028 | [Glossary](Glossary.docx)                                                                                                | The vocabulary                                      |
| 029 | [Release Notes](ReleaseNotes.docx)                                                                                       | What this release contains and its limits           |

## Figures

The diagrams are PNGs in [`assets/`](assets) and are embedded in the documents at full width, so the
standalone files are the readable copy:

| File                                          | Used by                           |
| --------------------------------------------- | --------------------------------- |
| [`architecture.png`](assets/architecture.png) | Architecture, Product Perspective |
| [`erd.png`](assets/erd.png)                   | ERD                               |
| [`use-case.png`](assets/use-case.png)         | Use Case Diagram                  |
| [`timeline.png`](assets/timeline.png)         | Front-end Timeline                |

## Also here

- [`linkedIn post.md`](linkedIn%20post.md) — the announcement, with the links and the notes on posting it.
