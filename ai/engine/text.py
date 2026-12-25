"""Shared text and grounding helpers for the Krikbuzz AI engine."""
import re
import unicodedata

NUMBER_RE = re.compile(r"\d+(?:\.\d+)?")


def normalize(text):
    """Lowercase, normalise Unicode and straighten apostrophes."""
    value = unicodedata.normalize("NFKC", str(text or "")).lower()
    return value.replace("\u2019", "'").replace("\u2018", "'")


def words(text):
    """Split text into lowercase word tokens. Possessives ("kohli's") lose the suffix."""
    tokens = re.findall(r"[a-z0-9]+(?:'[a-z]+)?", normalize(text))
    return [token[:-2] if token.endswith("'s") else token for token in tokens]


def plural(count, singular, plural_form=None):
    """Return the correct singular or plural noun for a numeric count."""
    try:
        n = abs(int(count))
    except (TypeError, ValueError):
        n = 0
    return singular if n == 1 else (plural_form or singular + "s")


def collect_numbers(obj, out=None):
    """Collect every number reachable in a facts object as floats.

    Numeric strings such as the overs value "5.2" are also collected so that
    a grounded answer can quote them. Booleans are ignored.
    """
    if out is None:
        out = set()
    if isinstance(obj, bool) or obj is None:
        return out
    if isinstance(obj, (int, float)):
        out.add(float(obj))
        return out
    if isinstance(obj, str):
        for match in NUMBER_RE.findall(obj):
            try:
                out.add(float(match))
            except ValueError:
                pass
        return out
    if isinstance(obj, dict):
        for value in obj.values():
            collect_numbers(value, out)
        return out
    if isinstance(obj, (list, tuple, set)):
        for value in obj:
            collect_numbers(value, out)
        return out
    return out


def numbers_in(text):
    """Return every number token in an answer as floats."""
    return [float(match) for match in NUMBER_RE.findall(str(text or ""))]


def format_number(value):
    """Format a fact value without adding false precision."""
    if isinstance(value, bool):
        return str(int(value))
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return f"{value:.2f}".rstrip("0").rstrip(".")
    return str(value)


def is_grounded(text, facts):
    """True only when every number in the answer exists in the supplied facts.

    This is the hard guardrail for "Ask the match": the language layer can
    rephrase facts, but it cannot introduce a number that is not in the data.
    """
    allowed = collect_numbers(facts)
    for number in numbers_in(text):
        if not any(abs(number - candidate) < 0.0005 for candidate in allowed):
            return False
    return True
