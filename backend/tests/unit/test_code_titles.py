"""How a model's answer becomes a Claude Code job's short title, and what names a job."""

from types import SimpleNamespace

from app.features.code_sessions.titles import MAX_SHORT_TITLE, clean, display_title


def test_clean_keeps_one_short_line_without_quotes():
    assert clean('"Token costs round."') == "Token costs round"
    assert clean("Title: “Inbox mobile overflow fix”") == "Inbox mobile overflow fix"
    assert clean("\n\n  **Fix   the   login**  \nmore words") == "Fix the login"
    assert clean("   ") == ""


def test_clean_cuts_long_answers_at_a_word():
    long = "Rework the whole settings page so that every section fits on a phone screen"
    cut = clean(long)
    assert len(cut) <= MAX_SHORT_TITLE and long.startswith(cut) and not cut.endswith(" ")
    assert cut == "Rework the whole settings page so that every section fits"
    word = "x" * 100
    assert clean(word) == "x" * MAX_SHORT_TITLE


def test_display_title_prefers_the_short_title():
    assert display_title(SimpleNamespace(short_title="Login fix", title="Fix the login")) == (
        "Login fix"
    )
    assert display_title(SimpleNamespace(short_title=None, title="Fix the login")) == (
        "Fix the login"
    )
