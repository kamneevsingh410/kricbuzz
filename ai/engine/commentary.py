"""Ball-by-ball commentary generator.

The generator is a small template grammar with seeded variation. It receives
exactly ONE delivery (batter, bowler, runs, extras, extra type, wicket flag,
wicket type, over and ball number) and never sees match totals or history, so
it cannot invent context or statistics.
"""
import hashlib
import random

from .text import plural

_WICKET_PHRASES = {
    "bowled": "bowled",
    "caught": "caught",
    "lbw": "lbw",
    "stumped": "stumped",
    "run out": "run out",
    "hit wicket": "hit wicket",
    "caught and bowled": "caught and bowled",
    "retired hurt": "retired hurt",
}


def _to_int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


class CommentaryEngine:
    """One energetic line of commentary for a single delivery."""

    WICKET = [
        "{bowler} to {batter}, OUT! {wicket_phrase}.",
        "Wicket! {batter} is out {wicket_phrase} off {bowler}.",
        "Gone! {bowler} gets {batter}, {wicket_phrase}.",
        "Big wicket! {batter} departs, {wicket_phrase} off {bowler}.",
    ]
    WICKET_GENERIC = [
        "{bowler} to {batter}, OUT!",
        "Wicket for {bowler}! {batter} has to go.",
        "Gone! {bowler} gets {batter}.",
    ]
    SIX = [
        "Six! {batter} smashes {bowler} over the ropes.",
        "{batter} goes big off {bowler} — that's a six!",
        "Maximum! {bowler} to {batter}, six runs.",
        "Boom! {batter} launches {bowler} for six.",
    ]
    FOUR = [
        "Four! {batter} finds the gap off {bowler}.",
        "Cracking shot by {batter} — four runs off {bowler}.",
        "Boundary! {batter} scores four off {bowler}.",
        "That's four! {batter} takes on {bowler}.",
    ]
    WIDE = [
        "Wide! {bowler} to {batter}, {extra_count} {extra_word} added.",
        "Wide called on {bowler} to {batter}; {extra_count} {extra_word} added.",
        "Wide from {bowler} to {batter} — {extra_count} {extra_word} added.",
    ]
    NO_BALL = [
        "No-ball! {bowler} to {batter}, {extra_count} {extra_word} added.",
        "No-ball called on {bowler} to {batter}; {extra_count} {extra_word} added.",
        "No-ball from {bowler} to {batter} — {extra_count} {extra_word} added.",
    ]
    DOT = [
        "Dot ball. {batter} can't score off {bowler}.",
        "No run. {bowler} keeps {batter} quiet.",
        "{bowler} to {batter}, no run.",
        "Dot ball for {bowler} against {batter}.",
    ]
    ONE = [
        "Single for {batter} off {bowler}.",
        "{batter} takes one off {bowler}.",
        "Quick single! {batter} picks up one off {bowler}.",
    ]
    TWO = [
        "Two runs for {batter} off {bowler}.",
        "{batter} picks up a couple off {bowler}.",
        "Good running off {bowler}, two runs for {batter}.",
    ]
    THREE = [
        "Three runs for {batter} off {bowler}.",
        "{batter} runs three off {bowler}.",
    ]
    OTHER = [
        "{batter} scores {runs} {run_word} off {bowler}.",
        "{runs} {run_word} for {batter} off {bowler}.",
    ]

    def _rng(self, ball):
        source = "|".join(str(ball.get(key, "")) for key in (
            "seq", "over_no", "ball_no", "batter", "bowler", "runs", "extras",
            "extra_type", "is_wicket", "wicket_type",
        ))
        digest = hashlib.sha256(source.encode("utf-8")).hexdigest()[:12]
        return random.Random(int(digest, 16))

    def commentary(self, ball):
        ball = ball or {}
        batter = str(ball.get("batter") or "The batter").strip() or "The batter"
        bowler = str(ball.get("bowler") or "The bowler").strip() or "The bowler"
        runs = max(0, _to_int(ball.get("runs")))
        extras = max(0, _to_int(ball.get("extras")))
        extra_type = str(ball.get("extra_type") or "").strip().lower()
        is_wicket = bool(ball.get("is_wicket"))
        wicket_type = str(ball.get("wicket_type") or "").strip().lower()
        over_no = max(0, _to_int(ball.get("over_no")))
        ball_no = max(0, _to_int(ball.get("ball_no")))
        over_label = str(ball.get("over_label") or over_no)
        rng = self._rng(ball)

        fields = {
            "batter": batter,
            "bowler": bowler,
            "runs": runs,
            "run_word": plural(runs, "run"),
            "extra_count": extras,
            "extra_word": plural(extras or 1, "extra"),
            "wicket_phrase": _WICKET_PHRASES.get(wicket_type, "out"),
        }

        if is_wicket:
            templates = self.WICKET if wicket_type else self.WICKET_GENERIC
            line = rng.choice(templates).format(**fields)
        elif extra_type == "wide":
            line = rng.choice(self.WIDE).format(**fields)
        elif extra_type in ("no-ball", "no_ball", "noball"):
            line = rng.choice(self.NO_BALL).format(**fields)
        elif runs == 6:
            line = rng.choice(self.SIX).format(**fields)
        elif runs == 4:
            line = rng.choice(self.FOUR).format(**fields)
        elif runs == 0:
            line = rng.choice(self.DOT).format(**fields)
        elif runs == 1:
            line = rng.choice(self.ONE).format(**fields)
        elif runs == 2:
            line = rng.choice(self.TWO).format(**fields)
        elif runs == 3:
            line = rng.choice(self.THREE).format(**fields)
        else:
            line = rng.choice(self.OTHER).format(**fields)

        if extras and extra_type not in ("wide", "no-ball", "no_ball", "noball") and not is_wicket:
            line = f"{extras} {extra_word} added. {line}"

        if ball_no and rng.random() < 0.35:
            line = f"{over_label}.{ball_no}: {line}"

        return " ".join(line.split())
