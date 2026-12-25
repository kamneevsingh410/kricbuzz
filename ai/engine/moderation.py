"""Fan chat moderation: lexicon and pattern classifier with obfuscation handling.

The moderation task returns {"allowed": bool, "reason": str}.
It blocks abuse, threats, hate speech and sexual content, and allows ordinary
cricket banter. It runs locally inside the Python engine and never calls an
external service.
"""
import re

from .text import normalize

_LEET = str.maketrans({
    "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b",
    "@": "a", "$": "s",
})
_ZERO_WIDTH = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060\ufeff]")

PROFANITY = {
    "fuck", "fucks", "fucked", "fucker", "fuckers", "fucking", "motherfucker",
    "shit", "shits", "shitty", "bullshit", "bitch", "bitches", "asshole",
    "arsehole", "bastard", "bastards", "dick", "dickhead", "cunt", "cunts",
    "whore", "whored", "slut", "prick", "wanker", "twat", "piss", "bollocks",
    "douchebag", "jackass", "dumbass", "dipshit", "arse", "ass", "pussy",
    "madarchod", "bhosdike", "bhosdi", "chutiya", "chutia", "gandu", "harami",
    "behenchod", "bhenchod", "lund", "gaand", "randi", "kamina", "kamine",
}
SLURS = {
    "nigger", "niggers", "nigga", "niggas", "faggot", "faggots", "retard",
    "retarded", "kike", "spic", "chink", "paki", "coon", "tranny", "wetback",
    "raghead", "towelhead",
}
INSULTS = {
    "idiot", "idiots", "moron", "morons", "imbecile", "imbeciles", "cretin",
    "scumbag", "scumbags", "stfu", "gtfo", "shutup",
}

_THREAT_PATTERNS = [
    r"\b(kill|killing|murder|stab|shoot|strangle|poison)\s+(you|u|ya|yourself|urself|him|her|them)\b",
    r"\bkill\s*(yo)?ur\s*self\b",
    r"\bkys\b",
    r"\bgo\s+die\b",
    r"\bhope\s+(you|u)\s+die\b",
    r"\b(you|u)\s+should\s+(die|be\s+dead)\b",
    r"\bend\s+(your|ur)\s+life\b",
    r"\bi\s*(will|ll|am\s+going\s+to|gonna|am\s+gonna)\s+(kill|hurt|stab|shoot|find|hunt|beat)\s+(you|u)\b",
    r"\bhunt\s+(you|u)\s+down\b",
    r"\bi\s+know\s+where\s+(you|u)\s+live\b",
    r"\bwatch\s+your\s+back\b",
]

_SEXUAL_MINORS_PATTERNS = [
    r"\bchild\s*(porn|pornography|sex)\b",
    r"\bchildporn\b",
    r"\bunderage\s+(nude|nudes|sex|porn)\b",
    r"\bjailbait\b",
    r"\bloli\b",
]

_TARGET_INSULT = re.compile(
    r"\b(you|u|ur|youre|you're|ya|he|she|they|this\s+(guy|man|woman|player|fan|team|batter|bowler)"
    r"|that\s+(guy|man|woman|player|fan|team|batter|bowler))"
    r"\b(?:\s+[a-z]+){0,4}\s+"
    r"(stupid|dumb|ugly|loser|trash|useless|pathetic|worthless|garbage|clown|fool|joke)\b"
)

_IS_INSULT = re.compile(
    r"\b[a-z]{3,}\s+is\s+(such\s+|really\s+|so\s+)?(a\s+|an\s+)?"
    r"(idiot|moron|loser|stupid|dumb|trash|useless|pathetic|worthless|clown|fool|joke)\b"
)

_SHUT_UP = re.compile(r"\bshut\s+up\b")


def _variants(text):
    """Build canonical variants of a message to defeat simple obfuscation.

    Handles leetspeak (sh1t), repeated letters (fuuuck), zero-width characters
    and letters spaced apart (f u c k / f.u.c.k).
    """
    base = normalize(text).translate(_LEET)
    base = _ZERO_WIDTH.sub("", base)
    base = re.sub(r"[._\-*]+", " ", base)
    base = re.sub(r"([a-z])\1{2,}", r"\1", base)
    collapsed = re.sub(r"([a-z])\1+", r"\1", base)
    tokens = base.split()
    joined = []
    index = 0
    while index < len(tokens):
        if len(tokens[index]) == 1 and tokens[index].isalpha():
            end = index
            while end < len(tokens) and len(tokens[end]) == 1 and tokens[end].isalpha():
                end += 1
            if end - index >= 3:
                joined.append("".join(tokens[index:end]))
                index = end
                continue
        joined.append(tokens[index])
        index += 1
    return {base, collapsed, " ".join(joined)}


def _has_word(variants, word):
    pattern = r"(?<![a-z])" + re.escape(word) + r"(?![a-z])"
    return any(re.search(pattern, variant) for variant in variants)


def _has_pattern(variants, patterns):
    return any(re.search(pattern, variant) for variant in variants for pattern in patterns)


def moderate(text):
    """Classify a chat message. Returns allowed and a reason when blocked."""
    raw = str(text or "").strip()
    if not raw:
        return {"allowed": False, "reason": "Message is empty."}

    variants = _variants(raw)

    if _has_pattern(variants, _THREAT_PATTERNS):
        return {"allowed": False, "reason": "Message blocked: threats are not allowed."}
    if _has_pattern(variants, _SEXUAL_MINORS_PATTERNS):
        return {"allowed": False, "reason": "Message blocked: sexual content is not allowed."}
    if any(_has_word(variants, word) for word in SLURS):
        return {"allowed": False, "reason": "Message blocked: hate speech is not allowed."}
    if any(_has_word(variants, word) for word in PROFANITY):
        return {"allowed": False, "reason": "Message blocked: abusive language is not allowed."}
    if any(_has_word(variants, word) for word in INSULTS):
        return {"allowed": False, "reason": "Message blocked: insults are not allowed."}
    if any(_SHUT_UP.search(variant) for variant in variants):
        return {"allowed": False, "reason": "Message blocked: abuse towards others is not allowed."}
    if any(_TARGET_INSULT.search(variant) or _IS_INSULT.search(variant) for variant in variants):
        return {"allowed": False, "reason": "Message blocked: abuse towards others is not allowed."}

    return {"allowed": True, "reason": ""}
