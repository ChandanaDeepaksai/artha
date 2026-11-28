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

def iter_sections(text):
    """Yield (heading, content) pairs using CommonMark-safe fence tracking."""
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        if not lines[i].startswith("## "):
            i += 1
            continue
        rel = lines[i][3:].strip()
        i += 1
        # Find the opening code fence before the next top-level heading.
        open_match = None
        while i < len(lines) and not lines[i].startswith("## "):
            m = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", lines[i])
            if m and not (m.group(1).startswith("`") and "`" in m.group(2)):
                open_match = m
                i += 1
                break
            i += 1
        if open_match is None:
            yield rel, None, "no fence"
            continue
        fence_char = open_match.group(1)[0]
        fence_len = len(open_match.group(1))
        close_re = re.compile(rf"^ {{0,3}}{re.escape(fence_char)}{{{fence_len},}}[ \t]*$")
        lang = open_match.group(2).strip()
        body_lines = []
        closed = False
        while i < len(lines):
            if close_re.match(lines[i]):
                closed = True
                i += 1
                break
            body_lines.append(lines[i])
            i += 1
        if not closed:
            yield rel, None, "no close"
            continue
        yield rel, ("\n".join(body_lines) + "\n", lang), None


for name in parts:
    text = (src_dir / name).read_text(encoding="utf-8")
    for rel, payload, err in iter_sections(text):
        if not rel or " " in rel or rel.startswith("|") or ".." in rel.split("/"):
            problems.append(f"skip heading {rel!r} in {name}")
            continue
        if err:
            problems.append(f"{err} {rel} in {name}")
            continue
        content, lang = payload
        dest = (out / rel).resolve()
        if out.resolve() not in dest.parents and dest != out.resolve():
            problems.append(f"escape {rel}")
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        if rel.endswith(".png"):
            raw = base64.b64decode(re.sub(r"\s+", "", content))
            if not dest.exists() or dest.read_bytes() != raw:
                dest.write_bytes(raw)
            written.append((rel, len(raw), "png"))
        else:
            raw = content.encode("utf-8")
            if not dest.exists() or dest.read_bytes() != raw:
                dest.write_bytes(raw)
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
