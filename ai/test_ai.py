"""Unit tests for Krikbuzz's own Python AI engine.

Run from the project root:
    py -3 -m unittest discover -s ai -t ai -p "test_*.py"
"""
<<<<<<< HEAD
import copy
=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from engine.answer import REFUSAL, MatchAnswerer  # noqa: E402
from engine.commentary import CommentaryEngine  # noqa: E402
from engine.intent import NaiveBayesIntent  # noqa: E402
from engine.moderation import moderate  # noqa: E402
from engine.summary import SummaryWriter  # noqa: E402
from engine.text import is_grounded, numbers_in  # noqa: E402

BALL_BASE = {
    "seq": 30, "innings": 1, "over_no": 4, "over_label": "4", "over_number": 5, "ball_no": 6,
    "batter": "Rohit Sharma", "bowler": "Adam Zampa", "runs": 1, "extras": 0,
    "extra_type": None, "is_wicket": False, "wicket_type": None, "commentary": None,
}

FACTS = {
    "match": {"id": "demo", "title": "India vs Australia", "team_a": "India", "team_b": "Australia", "status": "live"},
    "innings": 1,
    "teamBatting": "India",
    "teamBowling": "Australia",
    "score": {
        "runs": 52, "wickets": 2, "legalBalls": 35, "overs": "5.5", "runRate": "8.91",
        "extras": 4, "wides": 3, "noBalls": 1, "fours": 5, "sixes": 2, "boundaries": 7,
    },
    "batters": [
        {"name": "Virat Kohli", "runs": 24, "balls": 15, "fours": 2, "sixes": 1, "boundaries": 3, "out": False, "dismissal": None, "strikeRate": 160.0},
        {"name": "Rohit Sharma", "runs": 18, "balls": 12, "fours": 2, "sixes": 1, "boundaries": 3, "out": True, "dismissal": "bowled", "strikeRate": 150.0},
    ],
    "bowlers": [
        {"name": "Pat Cummins", "balls": 12, "runsConceded": 14, "wickets": 2, "economy": 7.0},
        {"name": "Adam Zampa", "balls": 6, "runsConceded": 11, "wickets": 0, "economy": 11.0},
    ],
    "recentBalls": [dict(BALL_BASE)],
    "lastBall": dict(BALL_BASE),
    "lastWicket": {
        "seq": 25, "innings": 1, "over_no": 4, "over_label": "4", "over_number": 5, "ball_no": 1,
        "batter": "Rohit Sharma", "bowler": "Pat Cummins", "runs": 0, "extras": 0,
        "extra_type": None, "is_wicket": True, "wicket_type": "bowled", "commentary": None,
    },
    "lastOver": {"over_no": 4, "label": "5", "runs": 9, "wickets": 1, "balls": 5},
    "topOver": {"over_no": 2, "label": "3", "runs": 14, "wickets": 0, "balls": 6},
    "recentBatters": ["Virat Kohli", "Rohit Sharma"],
    "currentBowler": "Adam Zampa",
    "extras": {"total": 4, "wides": 3, "noBalls": 1},
    "leaderboard": [{"id": 1, "name": "Asha", "points": 23, "predictions": 3, "exact": 2}],
    "chatCount": 4,
    "summaries": [],
    "totalDeliveries": 30,
}


class ModerationTests(unittest.TestCase):
    def test_allows_normal_banter(self):
        for text in ["What a shot!", "India will win this one", "That was a stupid shot",
                     "This match is killing me", "Great six by Rohit", "Kohli is class"]:
            result = moderate(text)
            self.assertTrue(result["allowed"], f"should allow: {text!r} -> {result}")

    def test_blocks_abuse(self):
        for text in ["fuck you", "sh1t umpire", "fuuuck this", "you are an idiot",
                     "you are stupid", "kys", "kill yourself", "go die", "f u c k you",
                     "madarchod", "this nigger", "shut up"]:
            result = moderate(text)
            self.assertFalse(result["allowed"], f"should block: {text!r}")

    def test_empty_message_is_blocked(self):
        self.assertFalse(moderate("   ")["allowed"])

    def test_reason_is_present_when_blocked(self):
        result = moderate("fuck this")
        self.assertFalse(result["allowed"])
        self.assertTrue(result["reason"])


class CommentaryTests(unittest.TestCase):
    def setUp(self):
        self.engine = CommentaryEngine()

    def _ball(self, **overrides):
        ball = {"seq": 1, "over_no": 0, "over_label": "0", "ball_no": 1, "batter": "Rohit Sharma",
                "bowler": "Pat Cummins", "runs": 0, "extras": 0, "extra_type": None,
                "is_wicket": False, "wicket_type": None}
        ball.update(overrides)
        return ball

    def test_single_line_with_batter_and_bowler(self):
        for runs in (0, 1, 2, 3, 4, 6):
            line = self.engine.commentary(self._ball(runs=runs, seq=runs + 10))
            self.assertNotIn("\n", line)
            self.assertIn("Rohit Sharma", line)
            self.assertIn("Pat Cummins", line)
            self.assertLessEqual(len(line.split()), 26)

    def test_wicket_line_mentions_out(self):
        line = self.engine.commentary(self._ball(seq=2, is_wicket=True, wicket_type="bowled", ball_no=2))
        self.assertIn("OUT", line.upper())
        self.assertIn("Rohit Sharma", line)

    def test_wide_and_no_ball(self):
        wide = self.engine.commentary(self._ball(seq=3, extras=1, extra_type="wide", ball_no=3))
        self.assertIn("Wide", wide)
        self.assertIn("1 extra", wide)
        no_ball = self.engine.commentary(self._ball(seq=4, extras=1, extra_type="no-ball", ball_no=4))
        self.assertIn("No-ball", no_ball)

    def test_only_uses_ball_data(self):
        line = self.engine.commentary(self._ball(seq=5, runs=6, ball_no=5))
        # Digits in the line may only come from the delivery (the over prefix 0.5 is notation).
        for number in numbers_in(line):
            self.assertIn(number, {0.0, 0.5, 1.0, 5.0, 6.0})

    def test_variety_across_deliveries(self):
        lines = {self.engine.commentary(self._ball(seq=seq, runs=1, ball_no=(seq % 6) + 1)) for seq in range(1, 15)}
        self.assertGreater(len(lines), 3)


class IntentClassifierTests(unittest.TestCase):
    def test_classifies_common_questions(self):
        classifier = NaiveBayesIntent()
        cases = {
            "who leads the prediction leaderboard": "leaderboard",
            "what is the current run rate": "run_rate",
            "who has put up the most runs": "top_scorer",
            "who will win the match": "unknown",
            "how many extras have been bowled": "extras",
<<<<<<< HEAD
            "what is the target": "target",
            "who won the match": "result",
=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
        }
        for question, expected in cases.items():
            label, confidence = classifier.predict(question)
            self.assertEqual(label, expected, f"{question!r} -> {label} ({confidence})")
            self.assertGreater(confidence, 0.2)


class AnswerTests(unittest.TestCase):
    def setUp(self):
        self.answerer = MatchAnswerer()

    def ask(self, question, facts=None):
        return self.answerer.answer(question, FACTS if facts is None else facts)

    def test_top_scorer(self):
        answer = self.ask("Who is the top scorer?")
        self.assertIn("Virat Kohli", answer)
        self.assertIn("24", answer)

    def test_score(self):
        answer = self.ask("What is the score?")
        self.assertIn("52/2", answer)
        self.assertIn("5.5", answer)
        self.assertIn("8.91", answer)

    def test_player_questions_by_name_variants(self):
        self.assertIn("24", self.ask("How many runs did Kohli score?"))
        self.assertIn("24", self.ask("How many runs has virat kohli scored?"))
        self.assertIn("1 six", self.ask("How many sixes did rohit hit?"))
        self.assertIn("15", self.ask("How many balls has Kohli faced?"))
        self.assertIn("2", self.ask("How many wickets did Cummins take?"))
        self.assertIn("7", self.ask("What is the economy of Pat Cummins?"))

    def test_general_stats(self):
        self.assertIn("8.91", self.ask("What is the run rate?"))
        self.assertIn("2 wickets", self.ask("How many wickets have fallen?"))
        self.assertIn("35", self.ask("How many overs have been bowled?"))
        self.assertIn("Virat Kohli", self.ask("Who hit the most sixes?"))
        self.assertIn("Pat Cummins", self.ask("Who took the most wickets?"))
        self.assertIn("9", self.ask("How many runs in the last over?"))
        self.assertIn("4 extras", self.ask("How many extras?"))
        self.assertIn("Rohit Sharma", self.ask("Who got out?"))
        self.assertIn("Adam Zampa", self.ask("What happened on the last ball?"))
        self.assertIn("Asha", self.ask("Who leads the prediction leaderboard?"))
        self.assertIn("Rohit Sharma", self.ask("What was the last wicket?"))

    def test_refuses_unknown_player(self):
        answer = self.ask("How many runs did Unknown Player score?")
        self.assertEqual(answer, REFUSAL)

    def test_refuses_what_data_cannot_answer(self):
        for question in ["Who will win the World Cup?", "What is the weather in Mumbai?",
                         "Who is the best player in the world?", "What is the target?",
                         "How many runs are left?", "What is the pitch report?",
                         "Who won the match?", "How old is Virat Kohli?"]:
            answer = self.ask(question)
            self.assertIn("can't", answer, question)
            self.assertEqual(numbers_in(answer), [], f"refusal must not contain numbers: {answer!r}")

    def test_refuses_without_data(self):
        for question in ["Who is the top scorer?", "What is the score?", "What happened on the last ball?"]:
            answer = self.ask(question, {})
            self.assertTrue("can't" in answer or "no " in answer.lower(), answer)
            self.assertEqual(numbers_in(answer), [])

    def test_no_invented_numbers_in_any_answer(self):
        questions = [
            "Who is the top scorer?", "What is the score?", "How many runs did Kohli score?",
            "How many sixes did Rohit hit?", "How many sixes have been hit?", "How many fours have been hit?",
            "Who hit the most sixes?", "What is the run rate?", "How many wickets have fallen?",
            "How many extras?", "Who got out?", "What happened on the last ball?",
            "How many runs in the last over?", "Who leads the prediction leaderboard?",
            "Who took the most wickets?", "Tell me about the match", "How many overs have been bowled?",
            "Summarise the innings", "Who is bowling?", "How many boundaries?",
            "What is Kohli's strike rate?", "How many boundaries did Kohli hit?",
        ]
        for question in questions:
            answer = self.ask(question)
            self.assertNotEqual(answer, REFUSAL, question)
            self.assertTrue(is_grounded(answer, FACTS), f"ungrounded answer for {question!r}: {answer!r}")

<<<<<<< HEAD
    def test_chase_target_questions(self):
        facts = copy.deepcopy(FACTS)
        facts["innings"] = 2
        facts["teamBatting"] = "Australia"
        facts["teamBowling"] = "India"
        facts["chase"] = {
            "match_no": 1, "innings": 2, "maxOvers": 6, "target": 53, "runsNeeded": 21,
            "ballsLeft": 19, "oversLeft": "3.1", "requiredRunRate": 6.63,
            "chasingTeam": "Australia", "defendingTeam": "India",
            "firstInnings": {"runs": 52, "wickets": 10, "overs": "6.0"},
        }
        target = self.ask("What is the target?", facts)
        self.assertIn("53", target)
        self.assertIn("21", target)
        need = self.ask("How many runs do Australia need?", facts)
        self.assertIn("21", need)
        self.assertIn("19", need)
        rate = self.ask("What is the required run rate?", facts)
        self.assertIn("6.63", rate)
        balls = self.ask("How many balls are left?", facts)
        self.assertIn("19", balls)
        for answer in (target, need, rate, balls):
            self.assertTrue(is_grounded(answer, facts), answer)

        in_progress = self.ask("Who won the match?", facts)
        self.assertIn("still in progress", in_progress)
        self.assertTrue(is_grounded(in_progress, facts))

        facts["result"] = {
            "match_no": 1, "innings": 2, "winner": "Australia", "margin": "6 wickets",
            "result": "Australia won by 6 wickets",
        }
        won = self.ask("Who won the match?", facts)
        self.assertIn("Australia won by 6 wickets", won)
        self.assertTrue(is_grounded(won, facts))

    def test_future_result_still_refused(self):
        for question in ["Who will win the match?", "Which team will win?", "Predict the result"]:
            answer = self.ask(question)
            self.assertIn("can't", answer, question)
            self.assertEqual(numbers_in(answer), [])

=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
    def test_guardrail_rejects_invented_number(self):
        self.assertFalse(is_grounded("India scored 99 runs.", FACTS))
        self.assertTrue(is_grounded("India are 52/2 after 5.5 overs.", FACTS))
        # Injecting a bogus fact value would be the only way to change a number.
        self.assertTrue(is_grounded("Over 5 went for 9 runs.", FACTS))


class SummaryTests(unittest.TestCase):
    def test_summary_has_three_grounded_highlights(self):
        result = SummaryWriter().write(FACTS)
        self.assertIsNotNone(result)
        self.assertIn("52/2", result["summary"])
        self.assertEqual(len(result["highlights"]), 3)
        self.assertTrue(is_grounded(result["summary"], FACTS))
        self.assertTrue(is_grounded(" ".join(result["highlights"]), FACTS))
        self.assertIn("Virat Kohli", result["highlights"][0])

    def test_summary_without_data_returns_none(self):
        self.assertIsNone(SummaryWriter().write({}))


class StdioProtocolTests(unittest.TestCase):
    def test_engine_process_round_trip(self):
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "krikbuzz_ai.py")
        proc = subprocess.Popen(
            [sys.executable, script],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        try:
            ready = json.loads(proc.stdout.readline().decode("utf-8"))
            self.assertEqual(ready.get("type"), "ready")
            self.assertEqual(ready.get("engine"), "krikbuzz-ai")

            requests = [
                {"id": 1, "task": "ping", "payload": {}},
                {"id": 2, "task": "moderate", "payload": {"text": "fuck this"}},
                {"id": 3, "task": "moderate", "payload": {"text": "Great shot!"}},
                {"id": 4, "task": "commentary", "payload": {"ball": BALL_BASE}},
                {"id": 5, "task": "ask", "payload": {"question": "Who is the top scorer?", "facts": FACTS}},
                {"id": 6, "task": "summary", "payload": {"facts": FACTS}},
            ]
            for request in requests:
                line = (json.dumps(request) + "\n").encode("utf-8")
                proc.stdin.write(line)
            proc.stdin.flush()

            responses = {}
            for _ in requests:
                raw = proc.stdout.readline().decode("utf-8")
                message = json.loads(raw)
                responses[message["id"]] = message

            self.assertTrue(responses[1]["ok"])
            self.assertTrue(responses[1]["result"]["pong"])
            self.assertFalse(responses[2]["result"]["allowed"])
            self.assertTrue(responses[3]["result"]["allowed"])
            self.assertIn("Rohit Sharma", responses[4]["result"]["commentary"])
            self.assertIn("Virat Kohli", responses[5]["result"]["answer"])
            self.assertEqual(len(responses[6]["result"]["highlights"]), 3)

            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=5), 0)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                try:
                    stream.close()
                except Exception:
                    pass


if __name__ == "__main__":
    unittest.main()
