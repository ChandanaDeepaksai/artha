#!/usr/bin/env python3
"""Refresh the Material Symbols subsets in every app's index.html (Artha, Trade, Health, Jobs and the Life Suite).

Each app loads only the icons it uses (fast first paint). If you add new icon names in
the code (e.g. `icon: 'pets'`), run this from the project root:

    python3 scripts/update-icons.py                 # downloads the official codepoints list
    python3 scripts/update-icons.py codepoints.txt  # or use a local copy

It scans each app's JS for quoted snake_case words, keeps the ones that are real Material
Symbols, and rewrites the `icon_names=` list in that app's index.html. Standard library only.
"""
import pathlib
import re
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
CODEPOINTS = ('https://raw.githubusercontent.com/google/material-design-icons/master/'
              'variablefont/MaterialSymbolsRounded%5BFILL%2CGRAD%2Copsz%2Cwght%5D.codepoints')
SHARED_LIFE_SRCS = [
    ROOT / 'public' / 'life' / 'shell.js',
    ROOT / 'public' / 'life' / 'store.js',
    ROOT / 'public' / 'js' / 'components' / 'common.js',
    ROOT / 'public' / 'js' / 'components' / 'charts.js',
    ROOT / 'public' / 'js' / 'components' / 'assistant.js',
]
LIFE_MODULES = ('split', 'tax', 'vault', 'focus', 'travel', 'home')

APPS = [
    ([ROOT / 'public' / 'js'], ROOT / 'public' / 'index.html'),
    ([ROOT / 'public' / 'trade' / 'js', ROOT / 'public' / 'js' / 'components' / 'assistant.js'], ROOT / 'public' / 'trade' / 'index.html'),
    ([ROOT / 'public' / 'health' / 'js'] + [ROOT / 'public' / 'js' / 'components' / f for f in ('common.js', 'charts.js', 'assistant.js')],
     ROOT / 'public' / 'health' / 'index.html'),
    ([ROOT / 'public' / 'jobs' / 'js'] + [ROOT / 'public' / 'js' / 'components' / f for f in ('common.js', 'assistant.js')],
     ROOT / 'public' / 'jobs' / 'index.html'),
] + [
    ([ROOT / 'public' / 'life' / 'apps' / f'{m}.js', ROOT / 'public' / 'life' / 'core' / f'{m}.js'] + SHARED_LIFE_SRCS,
     ROOT / 'public' / m / 'index.html')
    for m in LIFE_MODULES
]


def load_valid():
    if len(sys.argv) > 1:
        text = pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')
    else:
        with urllib.request.urlopen(CODEPOINTS, timeout=30) as r:
            text = r.read().decode()
    return {line.split()[0] for line in text.splitlines() if line.strip()}


def main():
    valid = load_valid()
    for sources, index in APPS:
        if not index.exists():
            continue
        found = set()
        files = [f for src in sources for f in ([src] if src.is_file() else src.rglob('*.js'))]
        for f in files:
            src = f.read_text(encoding='utf-8')
            found.update(re.findall(r"""['"]([a-z][a-z0-9_]{1,40})['"]""", src))
            found.update(re.findall(r'class="ms[^"]*"[^>]*>([a-z0-9_]+)<', src))
        icons = sorted(n for n in found if n in valid)
        html = index.read_text(encoding='utf-8')
        html, count = re.subn(r'icon_names=[a-z0-9_,]+', 'icon_names=' + ','.join(icons), html)
        if not count:
            raise SystemExit(f'icon_names= not found in {index}')
        index.write_text(html, encoding='utf-8')
        print(f'{len(icons)} icons written to {index.relative_to(ROOT)}')


if __name__ == '__main__':
    main()
