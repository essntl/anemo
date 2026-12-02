"""Small text helpers shared across the app."""

import re
import unicodedata


def slugify(
    text: str,
    *,
    limit: int,
    fallback: str,
    sep: str = "-",
    fold_accents: bool = True,
    strip_after_cut: bool = False,
) -> str:
    """A lowercase name of letters and digits joined by `sep`: "My Thesis (2026)" ->
    "my-thesis-2026". At most `limit` characters; `fallback` when nothing is left.

    `fold_accents`: "é" becomes "e" (else it counts as a separator).
    `strip_after_cut`: cutting at `limit` can leave a separator at the end; remove it.
    """
    if fold_accents:
        text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", sep, text.lower()).strip(sep)[:limit]
    if strip_after_cut:
        slug = slug.strip(sep)
    return slug or fallback
