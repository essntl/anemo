"""One slugify for the app (core/text.py): each caller keeps the names it always made."""

from app.features.documents.service import slugify as document_slug
from app.features.mcp.service import slugify as mcp_slug
from app.features.projects.service import slugify as project_slug
from app.features.skills.service import slugify as skill_slug


def test_each_kind_of_name_is_as_before() -> None:
    assert document_slug("Café Notes: 2026!") == "cafe-notes-2026"
    assert document_slug("???") == "untitled"
    assert document_slug("a" * 100) == "a" * 80
    assert mcp_slug("My GitHub Server") == "my_github_server"
    assert mcp_slug("Café") == "caf"  # accents are separators here, as before
    assert mcp_slug("abcdefghijklmnopqrstuvw x") == "abcdefghijklmnopqrstuvw"  # no trailing _
    assert mcp_slug("") == "server"
    assert project_slug("My Thesis (2026)") == "my-thesis-2026"
    assert project_slug("Ångström") == "ngstr-m"
    assert project_slug("") == "project"
    assert skill_slug("Écrire un résumé") == "ecrire-un-resume"
    assert skill_slug("!!") == "skill"
