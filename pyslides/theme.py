"""Default theme: a Beamer-style light theme (Singapore layout, seagull colours).

Precedence, lowest first: THEME, the profile (profile.json, see build.py), Deck.theme."""

THEME = {
    "paper": "#ffffff",
    "ink": "#111111",
    "structure": "#46413c",
    "secondary": "#aaa5a0",
    "alert": "#e10019",
    "teal": "#009682",
    "proton": "#2a78d6",
    "neutron": "#eb6834",
    "mix": "#1baf7a",
    "ink_soft": "#5d5955",
    "rule": "#d9d7d5",
    "surface": "#f7f6f5",
    "surface_2": "#f7f6f5",
    "s4": "#878078",
    "s5": "#b4aea7",
    "s6": "#68635e",
    "muted": "#5d5955",
    "ink_2": "#46413c",
    "line": "#d9d7d5",
    "line_2": "#bdb9b5",
    "accent": "#009682",
    "shadow": "0 2px 10px #00000018",
    "f_body": 'Pretendard, "LINE Seed JP", sans-serif',
    "f_mono": "ui-monospace, SFMono-Regular, Consolas, monospace",
    "font_body": 'Pretendard, "LINE Seed JP", sans-serif',
    "font_mono": "ui-monospace, SFMono-Regular, Consolas, monospace",
    "ink_muted": "#5d5955",
    "canvas_width": 1600,
    "canvas_height": 900,
    "author": "",
    "institute": (),
    "short_institute": "",
    "title_logos": (),
    "short_title": "",
    "date": "",
    # "normal" or "large" (bigger text, buttons and chart labels everywhere).
    "text_size": "normal",
}


# Theme keys that are not CSS: text and logos for the title slide, and the text size (a data attribute).
NOT_CSS = {"author", "institute", "short_institute", "title_logos", "short_title", "date", "text_size"}
CSS_NAMES = {"canvas_width": "deck-w", "canvas_height": "deck-h"}


def css_variables(theme: dict = THEME) -> str:
    """The theme as CSS custom properties for the page's root element: --ink-soft for ink_soft, and so on."""
    return "".join(f"--{CSS_NAMES.get(key, key.replace('_', '-'))}:{theme[key]};" for key in THEME if key not in NOT_CSS)
