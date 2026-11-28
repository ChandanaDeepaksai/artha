"""Extract the Artha source tree from the mailed markdown parts."""
import base64
import re
from pathlib import Path

src_dir = Path(r"C:\Users\deepa\Downloads\re")
out = Path(r"C:\Users\deepa\github-projects\artha")
parts = [
    "01-config-api-database.md",
    "02-artha-shell-and-data.md",
    "03-artha-core-logic.md",
    "04-artha-pages-and-components.md",
    "05-artha-styles.md",
    "06-trade-shell-store-and-engines.md",
    "07-trade-core-logic.md",
    "08-trade-pages-and-components.md",
    "09-trade-styles.md",
    "10-trading-worker.md",
    "11-tests.md",
    "12-icons-and-test-fixtures.md",
    "13-vendored-libraries.md",
]

written = []
problems = []

for name in parts:
    text = (src_dir / name).read_text(encoding="utf-8")
    chunks = re.split(r"(?m)^## ", text)
    for chunk in chunks[1:]:
        rel = chunk.splitlines()[0].strip()
        if not rel or " " in rel or rel.startswith("|") or ".." in rel.split("/"):
            problems.append(f"skip heading {rel!r} in {name}")
            continue
        body = chunk.split("\n", 1)[1] if "\n" in chunk else ""
        lines = body.splitlines()
        open_i = next((i for i, line in enumerate(lines) if line.startswith("```")), None)
        if open_i is None:
            problems.append(f"no fence {rel} in {name}")
            continue
        opener = lines[open_i]
        tick = len(opener) - len(opener.lstrip("`"))
        lang = opener[tick:].strip()
        close_i = next(
            (i for i in range(open_i + 1, len(lines)) if lines[i].strip() == "`" * tick),
            None,
        )
        if close_i is None:
            problems.append(f"no close {rel} in {name}")
            continue
        content = "\n".join(lines[open_i + 1 : close_i]) + "\n"
        dest = (out / rel).resolve()
        if out.resolve() not in dest.parents and dest != out.resolve():
            problems.append(f"escape {rel}")
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        if rel.endswith(".png"):
            raw = base64.b64decode(re.sub(r"\s+", "", content))
            dest.write_bytes(raw)
            written.append((rel, len(raw), "png"))
        else:
            dest.write_bytes(content.encode("utf-8"))
            written.append((rel, content.count("\n"), lang or "plain"))

print(f"WROTE {len(written)}")
for item in problems:
    print("PROBLEM", item)

# Expected line counts from each part's file table.
expect = {}
for name in parts:
    text = (src_dir / name).read_text(encoding="utf-8")
    for row in re.finditer(r"\|\s*\[`([^`]+)`\][^|]*\|\s*([^|]+)\|", text):
        path, size = row.group(1), row.group(2).strip()
        m = re.search(r"(\d+)\s*lines", size)
        if m:
            expect[path] = int(m.group(1))
        else:
            m = re.search(r"^(\d+)$", size)
            if m:
                expect[path] = int(m.group(1))

print(f"EXPECTED {len(expect)}")
missing = [p for p in expect if not (out / p).exists()]
print("MISSING", len(missing))
for p in missing:
    print("  ", p)
bad = []
for path, lines in expect.items():
    dest = out / path
    if not dest.exists() or path.endswith(".png"):
        continue
    actual = dest.read_text(encoding="utf-8").count("\n")
    # Tables count source lines; a trailing newline makes count match splitlines
    # when the file ends with a newline and has no extra blank line.
    source_lines = len(dest.read_text(encoding="utf-8").splitlines())
    if source_lines != lines:
        bad.append((path, lines, source_lines))
print("LINE MISMATCHES", len(bad))
for path, lines, actual in bad[:40]:
    print(f"  {path}: expected {lines} got {actual}")
