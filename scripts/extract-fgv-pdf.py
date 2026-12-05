#!/usr/bin/env python3
"""
Deterministic extractor for FGV Conhecimento objective exam PDFs + official
answer key PDFs (native text layer, two-column FGV booklet layout).

Outputs a lossless intermediate JSON document containing:
- SHA-256 provenance of both PDFs
- Parsed answer key entries (including explicit annulments marked with '*')
- Extracted objective questions with page/column coordinates, subject heading,
  stem text, alternatives (A..E), embedded support images, and structural flags
  so the TypeScript normalizer can validate or explicitly reject any anomaly
  without ever inventing content.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def normalize_spaces(text: str) -> str:
    return re.sub(r"[ \t]+", " ", text).strip()


def clean_joined_lines(lines: list[str]) -> str:
    """Join wrapped PDF lines while preserving paragraph breaks and real hyphens."""
    if not lines:
        return ""
    paragraphs: list[str] = []
    current: list[str] = []
    for raw in lines:
        line = normalize_spaces(raw)
        if not line:
            if current:
                paragraphs.append(" ".join(current))
                current = []
            continue
        if current and current[-1].endswith("-") and not current[-1].endswith(" -"):
            # Only join across soft line-break hyphens when the next token starts
            # with a lowercase letter and the prefix isn't a known standalone prefix.
            prev = current[-1]
            if re.match(r"^[a-záàâãéêíóôõúç]", line) and not re.search(
                r"(?:^|\s)(?:anti|auto|co|contra|ex|extra|hiper|infra|inter|intra|macro|micro|mini|multi|neo|pan|pos|pós|pre|pré|pro|pró|pseudo|semi|sobre|sub|super|supra|tele|ultra|vice|bem|mal|recém|além|aquém|sem|pré|pós|pró)-$",
                prev,
                re.I,
            ):
                # Keep hyphen for Portuguese enclitic verbs like "referem-se", "torna-se", "diz-se"
                if re.match(r"^(?:se|me|te|nos|vos|lhe|lhes|o|a|os|as|lo|la|los|las|no|na|nos|nas)\b", line):
                    current[-1] = prev + line
                else:
                    current[-1] = prev[:-1] + line
                continue
        current.append(line)
    if current:
        paragraphs.append(" ".join(current))
    return "\n\n".join(paragraphs).strip()


def parse_fgv_answer_key(pdf_path: Path, cargo_pattern: str) -> dict[str, Any]:
    """
    Parse an FGV Conhecimento official answer key PDF for a given cargo + Tipo 1.

    Supports both FGV table formats observed across 2023-2026 exams:
    - Row-banded (20 numbers followed by 20 letters, e.g. SJC/Vitoria/Jaboatao/Sao Lourenco)
    - Interleaved pairs (1 A 2 B 3 C ..., e.g. Salvador 2026)
    """
    doc = fitz.open(pdf_path)
    regex = re.compile(cargo_pattern, re.I)

    matched_header: str | None = None
    matched_page: int | None = None
    collected_tokens: list[str] = []

    for pno, page in enumerate(doc):
        lines = [line.strip() for line in page.get_text("text").splitlines()]
        capturing = False
        for line in lines:
            if not line:
                continue
            if not capturing:
                if regex.search(line):
                    matched_header = line
                    matched_page = pno + 1
                    capturing = True
                continue

            # Stop when another cargo/tipo block begins or footnote appears
            if re.search(r"TIPO\s+[234]\b", line, re.I) or re.search(
                r"-\s*[234]\s*-\s*Turno", line, re.I
            ):
                break
            if line.startswith("(*)") or re.match(r"^Página\s+\d+", line, re.I):
                break
            # Another cargo header with TIPO 1 on same page
            if (
                re.search(r"TIPO\s+1\b", line, re.I)
                or re.search(r"-\s*1\s*-\s*Turno", line, re.I)
            ) and not regex.search(line):
                break

            for tok in line.split():
                if re.fullmatch(r"\d{1,3}|[A-Ea-e]|\*|ANULADA|NULA", tok, re.I):
                    collected_tokens.append(tok.upper())

        if matched_header is not None and collected_tokens:
            break

    if matched_header is None:
        raise ValueError(
            f"Cargo header matching /{cargo_pattern}/ not found in {pdf_path.name}"
        )

    answers: dict[int, str] = {}
    annulled: list[int] = []

    def record(num: int, ans: str) -> None:
        if ans in ("*", "ANULADA", "NULA"):
            answers[num] = "*"
            if num not in annulled:
                annulled.append(num)
        elif ans in ("A", "B", "C", "D", "E"):
            answers[num] = ans
        else:
            raise ValueError(f"Unexpected answer token '{ans}' for question {num}")

    # Detect interleaved pairs vs banded rows:
    # Interleaved starts with: "1", "A", "2", "B"...
    if (
        len(collected_tokens) >= 4
        and collected_tokens[0] == "1"
        and not collected_tokens[1].isdigit()
        and collected_tokens[2] == "2"
    ):
        idx = 0
        while idx + 1 < len(collected_tokens):
            if collected_tokens[idx].isdigit() and not collected_tokens[idx + 1].isdigit():
                record(int(collected_tokens[idx]), collected_tokens[idx + 1])
                idx += 2
            else:
                idx += 1
    else:
        # Banded rows: run of consecutive integers followed by equal-length run of answers
        idx = 0
        n = len(collected_tokens)
        while idx < n:
            nums: list[int] = []
            while idx < n and collected_tokens[idx].isdigit():
                nums.append(int(collected_tokens[idx]))
                idx += 1
            vals: list[str] = []
            while idx < n and not collected_tokens[idx].isdigit() and len(vals) < len(nums):
                vals.append(collected_tokens[idx])
                idx += 1
            if nums and len(nums) == len(vals):
                for qnum, ans in zip(nums, vals):
                    record(qnum, ans)
            elif nums and vals:
                raise ValueError(
                    f"Mismatched answer row in {pdf_path.name}: {len(nums)} numbers vs {len(vals)} answers"
                )

    if not answers:
        raise ValueError(f"No answers parsed for /{cargo_pattern}/ in {pdf_path.name}")

    max_q = max(answers.keys())
    missing = [q for q in range(1, max_q + 1) if q not in answers]
    if missing:
        raise ValueError(f"Missing answer key numbers in {pdf_path.name}: {missing}")

    return {
        "matchedHeader": matched_header,
        "page": matched_page,
        "questionCount": len(answers),
        "annulled": sorted(annulled),
        "answers": {str(k): answers[k] for k in sorted(answers.keys())},
    }


DISCURSIVE_HEADING_RE = re.compile(
    r"^(?:REDA[ÇC][ÃA]O|PROVA\s+DISSERTATIVA|QUEST[ÕO]ES\s+DISCURSIVAS|QUEST[ÃA]O\s+DISCURSIVA)\b",
    re.I,
)

MODULE_BANNER_RE = re.compile(
    r"^(?:M[ÓO]DULO\s+[IVX]+\s*[-–].*|CONHECIMENTOS\s+GERAIS|CONHECIMENTOS\s+B[ÁA]SICOS|CONHECIMENTOS\s+ESPEC[ÍI]FICOS|ESPEC[ÍI]FICOS|PEDAG[ÓO]GICOS)\s*$",
    re.I,
)

HEADER_LINE_RE = re.compile(
    r"(?:FGV\s+CONHECIMENTO|^FGV$|^PREFEITURA\s+|^SECRETARIA\s+)",
    re.I,
)


def is_bold_line(line: dict[str, Any]) -> tuple[bool, float]:
    max_size = 0.0
    bold_chars = 0
    total_chars = 0
    for span in line.get("spans", []):
        txt = span.get("text", "").strip()
        if not txt:
            continue
        sz = float(span.get("size", 0.0))
        max_size = max(max_size, sz)
        n = len(txt)
        total_chars += n
        if "Bold" in span.get("font", "") or (int(span.get("flags", 0)) & 16):
            bold_chars += n
    is_bold = total_chars > 0 and (bold_chars / total_chars) >= 0.6
    return is_bold, max_size


def split_alternatives(lines: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]] | None]:
    """
    Split a question's lines into stem lines and ordered alternatives A..E.

    Matches `(A)`..`(E)` markers in strict order (either at start of line or
    inline when FGV places short alternatives cleanly on line starts).
    """
    # Reconstruct line items, splitting any line that starts with or embeds (A)..(E)
    # Only treat (X) as an alternative marker if it appears at the start of a line
    # (which FGV consistently does for every alternative).
    marker_positions: list[tuple[str, int]] = []
    expected_letters = ["A", "B", "C", "D", "E"]
    next_idx = 0

    for idx, item in enumerate(lines):
        txt = item["text"].strip()
        m = re.match(r"^\(([A-E])\)\s*(.*)$", txt)
        if m and next_idx < len(expected_letters) and m.group(1) == expected_letters[next_idx]:
            marker_positions.append((m.group(1), idx))
            next_idx += 1

    if len(marker_positions) < 2:
        return lines, None

    first_alt_idx = marker_positions[0][1]
    stem_lines = lines[:first_alt_idx]
    alts: dict[str, list[dict[str, Any]]] = {}

    for pos_i, (letter, start_idx) in enumerate(marker_positions):
        end_idx = (
            marker_positions[pos_i + 1][1]
            if pos_i + 1 < len(marker_positions)
            else len(lines)
        )
        alt_slice = []
        for k in range(start_idx, end_idx):
            entry = dict(lines[k])
            if k == start_idx:
                entry["text"] = re.sub(r"^\([A-E]\)\s*", "", entry["text"].strip())
            alt_slice.append(entry)
        alts[letter] = alt_slice

    return stem_lines, alts


def extract_fgv_exam(
    exam_pdf: Path,
    expected_questions: int,
    edition_id: str,
    assets_out_dir: Path | None,
) -> dict[str, Any]:
    doc = fitz.open(exam_pdf)

    # First pass: count image xrefs across pages 2+ to filter repeating logos
    xref_counts: dict[int, int] = {}
    for pno in range(1, len(doc)):
        for info in doc[pno].get_image_info(xrefs=True):
            xref = info["xref"]
            if xref:
                xref_counts[xref] = xref_counts.get(xref, 0) + 1

    # Collect ordered reading stream of lines across pages 2+
    stream: list[dict[str, Any]] = []
    page_images: dict[tuple[int, int], list[dict[str, Any]]] = {}
    discursive_start_page: int | None = None

    for pno in range(1, len(doc)):
        page = doc[pno]
        mid_x = page.rect.width / 2.0

        # Collect content images on this page (ignoring repeating logos and back cover banner)
        for info in page.get_image_info(xrefs=True):
            bbox = info["bbox"]
            w = bbox[2] - bbox[0]
            h = bbox[3] - bbox[1]
            xref = info["xref"]
            if w <= 30 or h <= 30 or bbox[1] < 50 or bbox[3] > 795:
                continue
            if xref and xref_counts.get(xref, 0) > 2:
                continue
            # Back-cover wide logo (x0~144, x1~451, h~31)
            if w > 280 and h < 45 and bbox[0] > 100:
                continue
            col = 0 if ((bbox[0] + bbox[2]) / 2.0) < mid_x else 1
            page_images.setdefault((pno + 1, col), []).append(
                {
                    "page": pno + 1,
                    "col": col,
                    "bbox": [round(v, 2) for v in bbox],
                    "xref": xref,
                }
            )

        raw_lines: list[dict[str, Any]] = []
        page_dict = page.get_text("dict")
        for block in page_dict["blocks"]:
            if block["type"] != 0:
                continue
            for line in block["lines"]:
                bbox = line["bbox"]
                y0, y1 = bbox[1], bbox[3]
                x0, x1 = bbox[0], bbox[2]
                # Skip top header and bottom footer bands
                if y0 < 52 or y0 > 790:
                    continue
                text = "".join(span["text"] for span in line["spans"]).strip()
                if not text:
                    continue
                if y0 < 58 and HEADER_LINE_RE.search(text):
                    continue
                is_bold, max_size = is_bold_line(line)
                col = 0 if x0 < (mid_x - 5) else 1
                raw_lines.append(
                    {
                        "page": pno + 1,
                        "col": col,
                        "x0": round(x0, 2),
                        "y0": round(y0, 2),
                        "x1": round(x1, 2),
                        "y1": round(y1, 2),
                        "text": text,
                        "bold": is_bold,
                        "size": round(max_size, 2),
                    }
                )

        # Sort column 0 top-to-bottom, then column 1 top-to-bottom
        raw_lines.sort(key=lambda item: (item["col"], item["y0"], item["x0"]))
        for item in raw_lines:
            if item["size"] >= 12.5 and item["bold"] and DISCURSIVE_HEADING_RE.match(item["text"]):
                discursive_start_page = pno + 1
                break
            stream.append(item)

        if discursive_start_page is not None:
            break

    # Walk the ordered line stream to segment subjects and questions 1..expected_questions
    current_module: str | None = None
    current_subject: str | None = None
    questions: list[dict[str, Any]] = []
    active_q: dict[str, Any] | None = None
    expected_next = 1

    # Buffer consecutive large bold lines as a single multi-line heading
    i = 0
    n = len(stream)
    while i < n:
        item = stream[i]
        text = item["text"]

        # 1. Detect question number marker (standalone integer matching expected_next)
        col_left = 43.0 if item["col"] == 0 else 312.0
        is_qnum_candidate = (
            re.fullmatch(r"\d{1,2}", text) is not None
            and abs(item["x0"] - col_left) <= 18.0
            and (item["x1"] - item["x0"]) <= 35.0
            and int(text) == expected_next
            and expected_next <= expected_questions
        )
        if is_qnum_candidate:
            if active_q is not None:
                questions.append(active_q)
            active_q = {
                "number": expected_next,
                "module": current_module,
                "subject": current_subject or current_module or "Conhecimentos Específicos",
                "startPage": item["page"],
                "startCol": item["col"],
                "startY": item["y0"],
                "lines": [],
            }
            expected_next += 1
            i += 1
            continue

        # 2. Detect large bold subject/module headings (size >= 12.5)
        if item["bold"] and item["size"] >= 12.5 and not text.startswith("("):
            heading_parts = [text]
            last_y1 = item["y1"]
            last_col = item["col"]
            last_page = item["page"]
            j = i + 1
            while j < n:
                nxt = stream[j]
                if (
                    nxt["page"] == last_page
                    and nxt["col"] == last_col
                    and nxt["bold"]
                    and nxt["size"] >= 12.5
                    and (nxt["y0"] - last_y1) <= 14.0
                    and not re.fullmatch(r"\d{1,2}", nxt["text"])
                    and not nxt["text"].startswith("(")
                ):
                    heading_parts.append(nxt["text"])
                    last_y1 = nxt["y1"]
                    j += 1
                else:
                    break

            # Separate module banners from subject titles if stacked together
            remaining_parts: list[str] = []
            for part in heading_parts:
                clean_part = normalize_spaces(part)
                if MODULE_BANNER_RE.match(clean_part):
                    current_module = clean_part
                    if "ESPECÍFICOS" in clean_part.upper() or "ESPECIFICOS" in clean_part.upper():
                        current_subject = "Conhecimentos Específicos"
                    continue
                # Strip inline "Módulo X - Conhecimentos ..." prefix if merged on same line
                stripped = re.sub(
                    r"^(?:M[ÓO]DULO\s+[IVX]+\s*[-–]\s*CONHECIMENTOS\s+(?:B[ÁA]SICOS|DID[ÁA]TICOS[-–]?|PEDAG[ÓO]GICOS|ESPEC[ÍI]FICOS)|ESPEC[ÍI]FICOS|PEDAG[ÓO]GICOS)\s+",
                    "",
                    clean_part,
                    flags=re.I,
                ).strip()
                if not stripped:
                    continue
                remaining_parts.append(stripped)

            if remaining_parts:
                combined = normalize_spaces(" ".join(remaining_parts))
                if combined.startswith("(") and combined.endswith(")"):
                    if current_subject is None:
                        current_subject = "Conhecimentos Específicos"
                elif re.match(r"^Professor\s+Multidisciplinar\b", combined, re.I):
                    current_subject = "Conhecimentos Específicos"
                else:
                    current_subject = combined
            i = j
            continue

        # 3. Append content line to active question
        if active_q is not None:
            active_q["lines"].append(item)

        i += 1

    if active_q is not None:
        questions.append(active_q)

    # Map images to questions using (page, col, y) spans
    # Build (page, col, y_start, y_end) intervals per question
    q_spans: list[tuple[int, int, int, float, float]] = []
    for idx, q in enumerate(questions):
        q_lines = q["lines"]
        if not q_lines:
            continue
        # Group lines by (page, col)
        by_pc: dict[tuple[int, int], list[dict[str, Any]]] = {}
        for ln in q_lines:
            by_pc.setdefault((ln["page"], ln["col"]), []).append(ln)
        for (pg, col), grp in by_pc.items():
            y_min = min(ln["y0"] for ln in grp)
            if pg == q["startPage"] and col == q["startCol"]:
                y_min = min(y_min, q["startY"])
            y_max = max(ln["y1"] for ln in grp)
            q_spans.append((idx, pg, col, y_min, y_max))

    # Assign each page image to the question whose (page, col) span encloses or immediately precedes it
    q_images: dict[int, list[dict[str, Any]]] = {}
    unassigned_images: list[dict[str, Any]] = []

    for (pg, col), imgs in page_images.items():
        # Filter out images on/after discursive section
        if discursive_start_page is not None and pg >= discursive_start_page:
            continue
        col_spans = [s for s in q_spans if s[1] == pg and s[2] == col]
        col_spans.sort(key=lambda s: s[3])
        for img in imgs:
            iy0, iy1 = img["bbox"][1], img["bbox"][3]
            iy_mid = (iy0 + iy1) / 2.0
            owner: int | None = None
            # Prefer exact enclosure (image between top and bottom of a question in this column)
            for q_idx, _, _, sy0, sy1 in col_spans:
                if (sy0 - 15.0) <= iy_mid <= (sy1 + 15.0):
                    owner = q_idx
                    break
            # Fallback: image sitting right above the first line of a question (or right below its header)
            if owner is None and col_spans:
                # Find last question starting before iy_mid
                prev = [s for s in col_spans if s[3] <= iy_mid]
                if prev:
                    owner = prev[-1][0]
                else:
                    # Image at top of column belongs to previous question continued from previous column/page
                    first_q_idx = col_spans[0][0]
                    owner = first_q_idx - 1 if first_q_idx > 0 else first_q_idx
            if owner is not None:
                q_images.setdefault(owner, []).append(img)
            else:
                unassigned_images.append(img)

    # Finalize structured questions and optionally extract support images
    extracted_questions: list[dict[str, Any]] = []
    exported_assets: list[str] = []

    if assets_out_dir is not None:
        assets_out_dir.mkdir(parents=True, exist_ok=True)

    for idx, q in enumerate(questions):
        q_lines = q["lines"]
        stem_lines, alt_map = split_alternatives(q_lines)

        # Determine if images belong to the stem or to the alternatives
        imgs = q_images.get(idx, [])
        first_alt_pos: tuple[int, int, float] | None = None
        if alt_map and "A" in alt_map and alt_map["A"]:
            a0 = alt_map["A"][0]
            first_alt_pos = (a0["page"], a0["col"], a0["y0"])

        stem_imgs: list[dict[str, Any]] = []
        alt_imgs: list[dict[str, Any]] = []
        for img in sorted(imgs, key=lambda im: (im["page"], im["col"], im["bbox"][1])):
            im_pos = (img["page"], img["col"], img["bbox"][1])
            if first_alt_pos is not None and im_pos >= first_alt_pos:
                alt_imgs.append(img)
            else:
                stem_imgs.append(img)

        saved_files: list[str] = []
        if assets_out_dir is not None and stem_imgs and not alt_imgs:
            for img_i, img in enumerate(stem_imgs):
                page = doc[img["page"] - 1]
                clip = fitz.Rect(img["bbox"])
                # Render cropped clip at 2x DPI for crisp display and exact visual fidelity
                pix = page.get_pixmap(clip=clip, matrix=fitz.Matrix(2, 2), alpha=False)
                rel_name = f"q{q['number']}-{img_i}.png"
                out_file = assets_out_dir / rel_name
                pix.save(str(out_file))
                saved_files.append(f"{edition_id}/{rel_name}")
                exported_assets.append(f"{edition_id}/{rel_name}")

        # Build paragraph-aware stem text (insert blank line when vertical gap > 14pt)
        def format_lines(items: list[dict[str, Any]]) -> str:
            raw: list[str] = []
            prev: dict[str, Any] | None = None
            for it in items:
                if (
                    prev is not None
                    and prev["page"] == it["page"]
                    and prev["col"] == it["col"]
                    and (it["y0"] - prev["y1"]) > 8.0
                ):
                    raw.append("")
                raw.append(it["text"])
                prev = it
            return clean_joined_lines(raw)

        stem_text = format_lines(stem_lines)
        alternatives: list[dict[str, Any]] = []
        if alt_map:
            for letter in ["A", "B", "C", "D", "E"]:
                if letter in alt_map:
                    alternatives.append(
                        {
                            "letter": letter,
                            "text": format_lines(alt_map[letter]),
                        }
                    )

        extracted_questions.append(
            {
                "number": q["number"],
                "module": q["module"],
                "subject": q["subject"],
                "page": q["startPage"],
                "context": stem_text,
                "alternatives": alternatives,
                "files": saved_files,
                "stemImageCount": len(stem_imgs),
                "alternativeImageCount": len(alt_imgs),
            }
        )

    return {
        "pageCount": len(doc),
        "discursiveStartPage": discursive_start_page,
        "extractedQuestionCount": len(extracted_questions),
        "unassignedImageCount": len(unassigned_images),
        "exportedAssets": exported_assets,
        "questions": extracted_questions,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract FGV objective exam PDF + final answer key")
    parser.add_argument("--exam-pdf", required=True, type=Path)
    parser.add_argument("--answer-key-pdf", required=True, type=Path)
    parser.add_argument("--cargo-pattern", required=True)
    parser.add_argument("--edition-id", required=True)
    parser.add_argument("--expected-exam-sha256")
    parser.add_argument("--expected-key-sha256")
    parser.add_argument("--assets-dir", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    exam_sha = sha256_file(args.exam_pdf)
    key_sha = sha256_file(args.answer_key_pdf)

    if args.expected_exam_sha256 and exam_sha != args.expected_exam_sha256.lower():
        raise SystemExit(
            f"Exam PDF SHA-256 mismatch: {exam_sha} != {args.expected_exam_sha256.lower()}"
        )
    if args.expected_key_sha256 and key_sha != args.expected_key_sha256.lower():
        raise SystemExit(
            f"Answer key PDF SHA-256 mismatch: {key_sha} != {args.expected_key_sha256.lower()}"
        )

    answer_key = parse_fgv_answer_key(args.answer_key_pdf, args.cargo_pattern)
    exam = extract_fgv_exam(
        exam_pdf=args.exam_pdf,
        expected_questions=answer_key["questionCount"],
        edition_id=args.edition_id,
        assets_out_dir=args.assets_dir,
    )

    payload = {
        "schemaVersion": 1,
        "board": "fgv",
        "editionId": args.edition_id,
        "provenance": {
            "examPdf": {
                "fileName": args.exam_pdf.name,
                "sha256": f"sha256:{exam_sha}",
                "byteSize": args.exam_pdf.stat().st_size,
            },
            "answerKeyPdf": {
                "fileName": args.answer_key_pdf.name,
                "sha256": f"sha256:{key_sha}",
                "byteSize": args.answer_key_pdf.stat().st_size,
            },
        },
        "answerKey": answer_key,
        "exam": exam,
    }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
