---
name: python-scripting
description: Solve a request by writing and running a Python program with run_python when code is more reliable than manual reasoning — calculations, statistics, dates, counting, parsing or converting CSV/JSON/Excel/text, bulk file processing, data checks and report generation. Triggers include 계산, 집계, 통계, 변환, 파싱, 데이터 처리, 일괄 처리, 파이썬, python, script.
---
# Python scripting

Use this skill when the answer depends on exact computation or on processing data/files, where writing code beats estimating by hand. Typical cases:

- Arithmetic beyond a step or two, statistics, unit/currency/date/time arithmetic, counting characters/words/lines.
- Reading, filtering, aggregating, joining or converting CSV, JSON, YAML, XML, logs, spreadsheets or text.
- Applying the same change to many files, renaming, deduplicating, validating formats or schemas.
- Generating files (reports, CSV/JSON/Markdown, charts) or verifying a result you produced another way.

Do not use it for questions answerable directly from knowledge, or for a single trivial edit that `edit_file` handles.

## Procedure

1. Confirm `run_python` is advertised. It requires approvalMode `yolo`; if it is missing or denied, say so and fall back to careful manual work, clearly labelled as unverified.
2. Inspect inputs first with `list_files`/`read_file` (or a short exploratory script) so the code matches the real structure: headers, encodings, delimiters, nesting.
3. Write one complete, self-contained program:
   - Standard library first (`csv`, `json`, `re`, `pathlib`, `datetime`, `decimal`, `statistics`, `collections`, `itertools`, `math`). Use `decimal.Decimal` for money.
   - Paths are relative to the workspace (the working directory). Never touch paths outside it.
   - `print()` the final result in a compact, readable form. Output is capped at 128 KiB, so summarise large data (counts, head/tail, aggregates) or write it to a workspace file and print the path.
   - Fail loudly: let exceptions surface instead of silently skipping bad rows; report skipped counts when skipping is intended.
4. Run it with `run_python` (`code`, optional `timeout_seconds` up to 300; default 60). Use a longer timeout only for genuinely heavy work.
5. If it errors, read the traceback, fix the cause and rerun. Do not report a result from a failed run.
6. Writing files: when the program creates or overwrites workspace files, state which ones. Do not overwrite user files unless the request asked for it; prefer new output files.
7. Answer from the actual printed output. Mention briefly that the result was computed with Python, and include the key code when the user would benefit from reusing it.

## Third-party packages

Check availability before relying on one (`import importlib.util; print(importlib.util.find_spec("pandas"))`). If a package is missing, prefer a standard-library solution. Install with `python3 -m pip install <pkg>` through `run_shell_command` only when the user's request needs it and the environment permits network access; never claim a package is installed without verifying.
