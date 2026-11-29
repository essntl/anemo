"""One-off codemod (spec 28 §1): arbitrary text-[Npx] and spacing-[Npx] classes to the scale.

python scripts/codemod-type-scale.py      (from frontend/)
Kept in the repo as a record of the mapping; safe to run again (it finds nothing).
"""
import re
from pathlib import Path


def text_token(px: float) -> str:
    if px <= 12:
        return 'xs'      # 12
    if px <= 13:
        return 'sm'      # 13
    if px <= 14:
        return 'base'    # 14
    if px <= 16:
        return 'lg'      # 15
    if px <= 20:
        return 'xl'      # 18
    if px <= 30:
        return '2xl'     # 24
    return 'display'     # the focus timer's numerals only


TEXT = re.compile(r'text-\[(\d+(?:\.\d+)?)px\]')
# Padding, margin and gap in px that have a scale step (multiples of 2 px = 0.5 steps).
SPACE = re.compile(r'\b(-?)(p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y)-\[(\d+)px\]')


def space(m: re.Match) -> str:
    px = int(m.group(3))
    if px % 2:
        return m.group(0)
    step = px / 4
    return f'{m.group(1)}{m.group(2)}-{int(step) if step.is_integer() else step}'


def main() -> None:
    root = Path(__file__).resolve().parent.parent / 'src'
    changed = 0
    for path in [*root.rglob('*.tsx'), *root.rglob('*.ts'), *root.rglob('*.css')]:
        if '.test.' in path.name:
            continue  # tests may hold arbitrary sizes on purpose (the lint's own samples)
        text = path.read_text(encoding='utf-8')
        new = SPACE.sub(space, TEXT.sub(lambda m: f'text-{text_token(float(m.group(1)))}', text))
        # The timer dial's smaller numerals (38 px) get their own step.
        if path.name == 'TimerDial.tsx':
            new = new.replace("? 'text-display' : 'text-display'", "? 'text-display' : 'text-display-sm'")
        if new != text:
            path.write_text(new, encoding='utf-8', newline='\n')
            changed += 1
    print(f'{changed} files changed')


if __name__ == '__main__':
    main()
