"""Tiny Naive Bayes intent classifier trained at start-up on built-in seed phrases.

This is part of Krikbuzz's own AI engine: no pre-trained model, no downloads.
The rule layer in answer.py detects high-precision statistical cues, and this
classifier arbitrates when a question matches more than one cue.
"""
import math
from collections import Counter, defaultdict

from .text import words

TRAINING = {
    "top_scorer": [
        "who is the top scorer", "who has scored the most runs", "who is the highest run scorer",
        "which batter has the most runs", "who is the leading run scorer", "best batter in this innings",
        "who has the highest score", "top run getter", "who scored the most runs", "most runs in the innings",
    ],
    "score": [
        "what is the score", "what is the current score", "how many runs has the team scored",
        "what is the total score", "give me the scorecard", "what is the team total",
        "how many runs are on the board", "score update", "current score", "how many runs have been scored",
    ],
    "player_runs": [
        "how many runs did the batter score", "how many runs has the batter scored", "runs scored by the batter",
        "how many runs does the batter have", "batter score", "batter runs", "total runs by the batter",
    ],
    "player_sixes": [
        "how many sixes did the batter hit", "how many sixes has the batter hit", "sixes by the batter",
        "how many maximums for the batter",
    ],
    "player_fours": [
        "how many fours did the batter hit", "how many fours has the batter hit", "fours by the batter",
    ],
    "player_wickets": [
        "how many wickets did the bowler take", "how many wickets has the bowler taken", "bowler wickets",
        "how did the bowler bowl", "bowling figures of the bowler",
    ],
    "most_sixes": [
        "who hit the most sixes", "who has hit the most sixes", "most sixes in the innings",
        "which batter hit the most sixes",
    ],
    "total_sixes": [
        "how many sixes have been hit", "how many sixes in the innings", "total sixes",
    ],
    "most_fours": [
        "who hit the most fours", "who has hit the most fours", "most fours in the innings",
    ],
    "total_fours": [
        "how many fours have been hit", "how many fours in the innings", "total fours",
    ],
    "most_wickets": [
        "who took the most wickets", "who has taken the most wickets", "most wickets in the innings",
        "best bowler in this innings", "top wicket taker",
    ],
    "run_rate": [
        "what is the run rate", "what is the current run rate", "run rate", "scoring rate",
<<<<<<< HEAD
        "how many runs per over",
    ],
    "target": [
        "what is the target", "what is the target score", "how many runs do they need",
        "how many runs are needed", "how many runs are left", "how many balls are left",
        "how many overs are left", "what is the required run rate", "runs needed to win",
        "what is the chase", "how many more runs do they need",
    ],
    "result": [
        "who won the match", "who wins the match", "who is winning the match",
        "what is the match result", "match result", "who was the winner",
=======
        "how many runs per over", "required run rate",
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
    ],
    "overs": [
        "how many overs have been bowled", "how many overs", "what over is it", "current over",
        "overs completed",
    ],
    "wickets": [
        "how many wickets have fallen", "how many wickets", "total wickets", "number of wickets",
    ],
    "extras": [
        "how many extras", "how many wides", "how many no balls", "extras in the innings",
        "how many extras have been bowled", "how many extras have been conceded",
    ],
    "last_ball": [
        "what happened on the last ball", "what happened on the last delivery", "latest ball",
        "last delivery", "last ball",
    ],
    "last_wicket": [
        "who got out last", "who was the last wicket", "last wicket", "who was dismissed last",
        "who got out",
    ],
    "last_over": [
        "how many runs in the last over", "how many runs in the previous over", "last over runs",
        "what happened in the last over",
    ],
    "current_bowler": [
        "who is bowling", "who is the current bowler", "which bowler is bowling", "current bowler",
    ],
    "leaderboard": [
        "who leads the prediction leaderboard", "who is top of the leaderboard", "who has the most points",
        "prediction leaderboard", "who is winning the predictions", "points table",
    ],
    "summary": [
        "summarise the innings", "summarize the innings", "innings summary", "give me the highlights",
        "recap of the innings",
    ],
    "match_overview": [
        "tell me about the match", "how is the match going", "match status", "match overview",
        "what is happening in the match",
    ],
    "unknown": [
        "who will win the match", "what is the weather", "who won the world cup", "what is the pitch report",
<<<<<<< HEAD
        "who is the best player in the world", "how old is the player",
=======
        "who is the best player in the world", "how old is the player", "what is the target",
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
        "which team will win", "predict the result",
    ],
}


class NaiveBayesIntent:
    """Multinomial Naive Bayes with Laplace smoothing over word tokens."""

    def __init__(self, training=None):
        self.training = training or TRAINING
        self.labels = sorted(self.training.keys())
        self.word_counts = defaultdict(Counter)
        self.totals = Counter()
        self.vocabulary = set()
        self.doc_counts = Counter()
        self.total_docs = 0

        for label, phrases in self.training.items():
            for phrase in phrases:
                tokens = words(phrase)
                self.doc_counts[label] += 1
                self.total_docs += 1
                self.word_counts[label].update(tokens)
                self.totals[label] += len(tokens)
                self.vocabulary.update(tokens)

    def _log_prob(self, text, label):
        prior = (self.doc_counts[label] + 1) / (self.total_docs + len(self.labels))
        score = math.log(prior)
        vocab_size = max(1, len(self.vocabulary))
        tokens = words(text)
        for token in tokens:
            count = self.word_counts[label].get(token, 0)
            score += math.log((count + 1) / (self.totals[label] + vocab_size))
        return score

    def predict_proba(self, text):
        """Return the class distribution as a dict of label -> probability."""
        tokens = words(text)
        if not tokens:
            uniform = 1.0 / max(1, len(self.labels))
            return {label: uniform for label in self.labels}
        scores = {label: self._log_prob(tokens, label) for label in self.labels}
        top = max(scores.values())
        exps = {label: math.exp(value - top) for label, value in scores.items()}
        total = sum(exps.values())
        return {label: value / total for label, value in exps.items()}

    def predict(self, text):
        """Return (label, confidence)."""
        probabilities = self.predict_proba(text)
        label = max(probabilities, key=probabilities.get)
        return label, probabilities[label]
