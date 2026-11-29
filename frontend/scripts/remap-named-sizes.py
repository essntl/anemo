"""One-off (spec 28 §1): the named sizes that existed before the scale meant Tailwind's
defaults (sm 14, base 16, lg 18, xl 20). Map them to the new scale's nearest step, from the
original lines at the given commit, then let the codemod handle the arbitrary sizes.

python scripts/remap-named-sizes.py <base commit>   (from frontend/)
"""
import importlib.util
import re
import subprocess
import sys
from pathlib import Path

base = sys.argv[1]
here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('codemod', here / 'codemod-type-scale.py')
codemod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(codemod)

OLD_TO_NEW = {'sm': 'base', 'base': 'lg', 'lg': 'xl', 'xl': 'xl'}
NAMED = re.compile(r'\btext-(sm|base|lg|xl)\b(?!-)')
out = subprocess.run(['git', 'grep', '-nE', r'\btext-(sm|base|lg|xl)\b', base, '--', 'src'], capture_output=True, text=True, encoding='utf-8').stdout
for row in out.splitlines():
    _, path, line, _ = row.split(':', 3)
    if '.test.' in path:
        continue
    original = subprocess.run(['git', 'show', f'{base}:frontend/{path}'], capture_output=True, text=True, encoding='utf-8').stdout.split('\n')[int(line) - 1]
    mapped = NAMED.sub(lambda m: f'text-{OLD_TO_NEW[m.group(1)]}', original)
    mapped = codemod.SPACE.sub(codemod.space, codemod.TEXT.sub(lambda m: f'text-{codemod.text_token(float(m.group(1)))}', mapped))
    file = here.parent / path
    lines = file.read_text(encoding='utf-8').split('\n')
    lines[int(line) - 1] = mapped
    file.write_text('\n'.join(lines), encoding='utf-8', newline='\n')
    print(path, line)
