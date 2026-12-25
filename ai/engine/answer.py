"""Grounded "Ask the match" engine.

Pipeline:
1. Rule layer finds high-precision statistical cues in the question.
2. The small Naive Bayes classifier arbitrates when several cues match.
3. Deterministic handlers build the answer from the server-supplied facts only.
4. A numeric guardrail rejects any answer that contains a number absent from facts.
"""
import difflib
import re

from .intent import NaiveBayesIntent
from .text import format_number as _num, is_grounded, normalize, plural, words

REFUSAL = (
    "I can't answer that from the recorded match data. "
    "Try asking about the score, top scorer, run rate, wickets or the last ball."
)
NO_BATTING_DATA = "I can't answer that yet because no batting data has been recorded for this innings."
NO_BALL_DATA = "I can't answer that yet because no deliveries have been recorded for this innings."

_LEADERBOARD_QUAL = re.compile(
    r"\b(lead|leads|leading|top|most|win|wins|winning|won|rank|ranked|first|best|points|predictor)\b"
)
_LEADERBOARD_WORD = re.compile(r"\b(leader\s*board|points table|predictions?|predictors?)\b")
_PLAYER_QUESTION = re.compile(
    r"\bhow many (?:runs|sixes|fours|balls|wickets)\s+(?:did|does|has|have|had|is|was|were)\s+"
    r"(?!(?:been|the|this|that|a|an|any|all|total|team)\b)([a-z][a-z'.]*(?:\s+[a-z][a-z'.]*){0,3})\s+"
    r"(?:score[ds]?|get|got|make|made|hit|take|took|bowl|bowled|face|faced|have|had|in|for)\b"
)

_OUT_OF_SCOPE = [
    r"\b(will|would|should|going to|gonna|might|maybe|likely)\b",
    r"\bpredict(ion|ions|ed|ing)?\b",
    r"\bfuture\b",
    r"\bnext (match|game|over|ball|series|tournament|season)\b",
    r"\bweather\b",
    r"\btoss\b",
    r"\bpitch report\b",
    r"\bstadium\b",
    r"\battendance\b",
    r"\btickets?\b",
    r"\bworld cup\b",
    r"\bipl\b",
    r"\bcareer\b",
    r"\bnet worth\b",
    r"\bsalary\b",
    r"\bage\b",
    r"\bborn\b",
    r"\bman of the match\b",
    r"\bicc\b",
    r"\brankings?\b",
    r"\bcentury\b",
    r"\bcenturies\b",
    r"\bodi\b",
    r"\btest cricket\b",
    r"\bt20 world\b",
    r"\bbest\b.{0,25}\b(world|ever|history|all time)\b",
    r"\bgreatest\b",
    r"\bgoat\b",
    r"\bcompare\b",
    r"\bbetter than\b",
    r"\bhow old\b",
    r"\bhometown\b",
]


class MatchAnswerer:
    def __init__(self):
        self.classifier = NaiveBayesIntent()

    # ------------------------------------------------------------------ routing
    def answer(self, question, facts):
        facts = facts if isinstance(facts, dict) else {}
        q = normalize(question)
        q = re.sub(r"[^a-z0-9\s'.+\-]", " ", q)
        q = " ".join(q.split())
        if not q:
            return REFUSAL

        player = self._find_player(q, facts)
        if player is None and self._is_unknown_player_question(q, facts):
            return REFUSAL
        candidates = self._candidates(q, facts, player)
        if not candidates or candidates[0] == "refuse":
            return REFUSAL

        if len(candidates) > 1:
            label, _confidence = self.classifier.predict(q)
            intent = label if label in candidates else candidates[0]
        else:
            intent = candidates[0]

        handler = getattr(self, "_answer_" + intent, None)
        if handler is None:
            return REFUSAL
        try:
            result = handler(q, facts, player)
        except Exception:
            return REFUSAL
        if not result:
            return REFUSAL
        result = " ".join(str(result).split())
        # Hard guardrail: a number that is not in the facts never reaches the fan.
        if not is_grounded(result, facts):
            return REFUSAL
        return result

    def _is_leaderboard(self, q):
        if re.search(r"\bleader\s*board\b|\bpoints\s+table\b|\bmost\s+points\b|\btop\s+predictor\b", q):
            return True
        return bool(_LEADERBOARD_WORD.search(q) and _LEADERBOARD_QUAL.search(q))

    def _out_of_scope(self, q):
        return any(re.search(pattern, q) for pattern in _OUT_OF_SCOPE)

    def _is_target_question(self, q):
        if re.search(r"\b(target|chase|chasing)\b", q):
            return True
        if re.search(r"\bhow many\b.{0,30}\b(need|needs|needed|require|requires|required|left|remaining)\b", q):
            return True
        if re.search(r"\b(runs?|balls?|overs?)\s+(needed|required|left|remaining)\b", q):
            return True
        if re.search(r"\b(required|needed|remaining)\s+(run\s*rate|rate)\b", q):
            return True
        return False

    def _is_result_question(self, q):
        return bool(re.search(
            r"\bwho\s+(won|wins|is winning|was the winner|is the winner)\b|"
            r"\bwhich team\s+(won|wins|is winning)\b|"
            r"\bmatch result\b|\bwhat(?:'s| is) the result\b|\bresult of the match\b",
            q,
        ))

    def _is_unknown_player_question(self, q, facts):
        """Detect stat questions about a player name that is not in the scorecard."""
        match = _PLAYER_QUESTION.search(q)
        if not match:
            return False
        # Team-level questions (for example "how many runs did India score") are answerable.
        teams = [facts.get("teamBatting"), facts.get("teamBowling"), (facts.get("match") or {}).get("team_a"), (facts.get("match") or {}).get("team_b")]
        lowered = {str(team).lower() for team in teams if team}
        if any(team in q for team in lowered) or re.search(r"\b(team|side|innings|bowling|batting)\b", q):
            return False
        return True

    def _candidates(self, q, facts, player):
        if self._is_leaderboard(q):
            return ["leaderboard"]
        if re.search(r"\b(summar(y|ise|ize)|recap|highlights|innings report)\b", q):
            return ["summary"]
        if self._out_of_scope(q):
            return ["refuse"]

        if self._is_target_question(q) or self._is_result_question(q):
            if player:
                return ["refuse"]
            return ["target"] if self._is_target_question(q) else ["result"]

        if player:
            if re.search(r"\b(sixes?|maximums?)\b", q):
                return ["player_sixes"]
            if re.search(r"\b(fours?)\b", q):
                return ["player_fours"]
            if re.search(r"\bboundar(y|ies)\b", q):
                return ["player_boundaries"]
            if re.search(r"strike\s*rate|\bsr\b", q):
                return ["player_strike_rate"]
            if re.search(r"\beconomy\b|\bruns per over\b|\bconcede[ds]?\b", q):
                return ["player_economy"]
            if re.search(r"\bhow many balls\b|\bballs? (faced|face|played)\b", q):
                return ["player_balls"]
            if re.search(r"\b(wickets?|bowling|bowl|bowled)\b", q):
                return ["player_wickets"]
            if re.search(r"\b(runs?|score[ds]?|total|how many|stats?|average)\b", q):
                return ["player_runs"]
            return ["player_summary"]

        found = []
        if re.search(
            r"\btop\s+scorer\b|\bhighest\s+(run\s+)?scorer\b|\bleading\s+(run\s+)?scorer\b|"
            r"\bmost\s+runs\b|\bhighest\s+runs?\b|\bbest\s+bat(sman|ter)\b|\btop\s+bat(sman|ter)\b|"
            r"\bwho\s+(has\s+)?(scored|made|hit)\s+the\s+most\s+runs\b",
            q,
        ):
            found.append("top_scorer")
        if re.search(r"\bwho\b.{0,30}\bmost\s+sixes\b|\bmost\s+sixes\b|\bhighest\s+(number\s+of\s+)?sixes\b", q):
            found.append("most_sixes")
        if re.search(r"\bhow many sixes\b|\btotal sixes\b|\bsixes in the innings\b", q):
            found.append("total_sixes")
        if re.search(r"\bwho\b.{0,30}\bmost\s+fours\b|\bmost\s+fours\b|\bhighest\s+(number\s+of\s+)?fours\b", q):
            found.append("most_fours")
        if re.search(r"\bhow many fours\b|\btotal fours\b|\bfours in the innings\b", q):
            found.append("total_fours")
        if re.search(r"\bhow many boundaries\b|\btotal boundaries\b", q):
            found.append("total_boundaries")
        if re.search(r"\bmost\s+wickets\b|\btop\s+wicket\b|\bbest\s+bowler\b", q):
            found.append("most_wickets")
        if re.search(r"\blast\s+wicket\b|\bwho\s+(got|was|is|has)\b.{0,15}\b(out|dismissed)\b|\bwhen\s+did\b.{0,30}\b(get|got)\s+out\b", q):
            found.append("last_wicket")
        if re.search(r"\blast\s+(ball|delivery)\b|\blatest\s+(ball|delivery)\b", q):
            found.append("last_ball")
        if re.search(r"\blast\s+over\b|\bprevious\s+over\b", q):
            found.append("last_over")
        if re.search(r"\brun\s*rate\b|\bscoring\s+rate\b|\bcrr\b|\brequired\s+rate\b", q):
            found.append("run_rate")
        if re.search(r"\bextras?\b|\bwides?\b|\bno[\s-]?balls?\b", q):
            found.append("extras")
        if re.search(r"\bhow many overs\b|\bovers\b.{0,25}\b(bowled|completed|played)\b|\bwhat over\b|\bcurrent over\b|\bwhich over\b", q):
            found.append("overs")
        if re.search(r"\bhow many (legal )?balls\b|\bballs bowled\b", q):
            found.append("balls_bowled")
        if re.search(r"\bhow many wickets\b|\bwickets\b.{0,25}\b(fallen|gone|lost)\b|\btotal wickets\b|\bnumber of wickets\b", q):
            found.append("wickets")
        if re.search(r"\bwho\s+is\s+(bowling|the bowler)\b|\bcurrent bowler\b|\bwhich bowler\b", q):
            found.append("current_bowler")
        if re.search(r"\bwho\s+is\s+(batting|on strike|at the crease)\b|\bwho\s+are\s+(batting|at the crease)\b|\bbatting\s+now\b", q):
            found.append("batting")
        if re.search(r"\bwhich team is batting\b|\bwho is batting first\b|\bwhich team bats\b", q):
            found.append("batting_team")
        if re.search(r"\btell me about (the|this) match\b|\bmatch (status|situation|update|overview)\b|\bhow is the match\b|\bwhat.?s happening\b|\boverview\b", q):
            found.append("match_overview")
        if re.search(r"\b(score|scorecard|team total|total score|total|how many runs)\b", q):
            found.append("score")
        return found or ["refuse"]

    # ------------------------------------------------------------ player lookup
    def _find_player(self, q, facts):
        question_words = words(q)
        if not question_words:
            return None
        names = {}
        for batter in facts.get("batters") or []:
            name = batter.get("name")
            if name:
                names.setdefault(name, True)
        for bowler in facts.get("bowlers") or []:
            name = bowler.get("name")
            if name:
                names.setdefault(name, True)

        best_name, best_score = None, 0.0
        for name in names:
            name_words = words(name)
            if not name_words:
                continue
            score = 0.0
            if all(word in question_words for word in name_words):
                score = 100.0 + len(name_words)
            else:
                last = name_words[-1]
                if len(last) >= 3 and last in question_words:
                    score = 80.0 + len(last)
                else:
                    for word in name_words:
                        if len(word) < 4:
                            continue
                        if word in question_words:
                            score = max(score, 65.0 + len(word))
                    if score == 0.0:
                        for name_word in name_words:
                            if len(name_word) < 5:
                                continue
                            for question_word in question_words:
                                if len(question_word) < 5:
                                    continue
                                ratio = difflib.SequenceMatcher(None, name_word, question_word).ratio()
                                if ratio >= 0.86:
                                    score = max(score, 40.0 + ratio * 10.0)
            if score > best_score:
                best_name, best_score = name, score
        return best_name

    def _player_entry(self, name, facts):
        entry = {"bat": None, "bowl": None}
        for batter in facts.get("batters") or []:
            if batter.get("name") == name:
                entry["bat"] = batter
        for bowler in facts.get("bowlers") or []:
            if bowler.get("name") == name:
                entry["bowl"] = bowler
        return entry

    # ----------------------------------------------------------- general intents
    def _answer_top_scorer(self, q, f, player):
        batters = f.get("batters") or []
        if not batters:
            return NO_BATTING_DATA
        top = batters[0]
        return (
            f"{top['name']} is the top scorer in this innings with "
            f"{_num(top['runs'])} {plural(top['runs'], 'run')} from "
            f"{_num(top['balls'])} {plural(top['balls'], 'ball')}."
        )

    def _answer_score(self, q, f, player):
        if re.search(r"\b(left|remaining|need|needs|needed|require|required|chase|target)\b", q):
            return "I can't answer that because the recorded data does not include a target or remaining runs."
        s = f.get("score")
        if not s:
            return None
        team = f.get("teamBatting") or "The batting team"
        return (
            f"{team} are {s['runs']}/{s['wickets']} after {s['overs']} overs, "
            f"with a run rate of {s['runRate']}."
        )

    def _answer_target(self, q, f, player):
        chase = f.get("chase")
        if not chase:
            return "I can't answer that because the recorded data does not include a target for this innings."
        team = chase.get("chasingTeam") or "The chasing team"
        runs_needed = chase.get("runsNeeded", 0)
        balls_left = chase.get("ballsLeft", 0)
        target = chase.get("target", 0)
        if re.search(r"\b(run\s*rate|rate)\b", q):
            rate = chase.get("requiredRunRate")
            if rate is None:
                return "The chase is complete, so there is no required run rate."
            return (
                f"{team} need {_num(runs_needed)} {plural(runs_needed, 'run')} from "
                f"{_num(balls_left)} {plural(balls_left, 'ball')}, so the required run rate is "
                f"{_num(rate)} runs per over."
            )
        if re.search(r"\b(ball|balls|over|overs)\b", q) and re.search(r"\b(left|remaining)\b", q):
            return (
                f"{team} need {_num(runs_needed)} {plural(runs_needed, 'run')} from "
                f"{_num(balls_left)} {plural(balls_left, 'ball')} ({chase.get('oversLeft', '0.0')} overs) "
                f"to reach {_num(target)}."
            )
        if re.search(r"\btarget\b", q) and not re.search(r"\b(need|needs|needed|require|requires|required|left|remaining)\b", q):
            return (
                f"The target is {_num(target)}. {team} need {_num(runs_needed)} more "
                f"{plural(runs_needed, 'run')} from {_num(balls_left)} {plural(balls_left, 'ball')}."
            )
        return (
            f"{team} need {_num(runs_needed)} {plural(runs_needed, 'run')} from "
            f"{_num(balls_left)} {plural(balls_left, 'ball')} to reach {_num(target)}."
        )

    def _answer_result(self, q, f, player):
        result = f.get("result")
        if result and result.get("result"):
            text = str(result["result"]).strip()
            return text if text.endswith(".") else text + "."
        chase = f.get("chase")
        if chase:
            return (
                f"The match is still in progress. {chase.get('chasingTeam')} need "
                f"{_num(chase.get('runsNeeded', 0))} {plural(chase.get('runsNeeded', 0), 'run')} from "
                f"{_num(chase.get('ballsLeft', 0))} {plural(chase.get('ballsLeft', 0), 'ball')}."
            )
        return "I can't answer that because the match result is not recorded yet."

    def _answer_run_rate(self, q, f, player):
        if re.search(r"\b(required|required rate|needed|need|target|chase)\b", q):
            chase = f.get("chase")
            if chase and chase.get("requiredRunRate") is not None:
                return (
                    f"{chase['chasingTeam']} need {_num(chase['runsNeeded'])} "
                    f"{plural(chase['runsNeeded'], 'run')} from {_num(chase['ballsLeft'])} "
                    f"{plural(chase['ballsLeft'], 'ball')}, so the required run rate is "
                    f"{_num(chase['requiredRunRate'])} runs per over."
                )
            return "I can't answer that because the recorded data does not include a target for this innings."
        s = f.get("score")
        if not s:
            return None
        return f"The current run rate is {s['runRate']} runs per over."

    def _answer_overs(self, q, f, player):
        if re.search(r"\b(left|remaining|more|to bowl)\b", q):
            chase = f.get("chase")
            if chase:
                return (
                    f"{_num(chase['ballsLeft'])} {plural(chase['ballsLeft'], 'ball')} remain "
                    f"({chase['oversLeft']} overs) in this innings."
                )
            return "I can't tell how many overs are left because the recorded data does not include an innings limit."
        s = f.get("score")
        if not s:
            return None
        return f"{s['overs']} overs have been bowled in this innings ({s['legalBalls']} legal balls)."

    def _answer_balls_bowled(self, q, f, player):
        s = f.get("score")
        if not s:
            return None
        return f"Legal balls bowled in this innings: {s['legalBalls']}."

    def _answer_wickets(self, q, f, player):
        s = f.get("score")
        if not s:
            return None
        wickets = s["wickets"]
        if wickets == 0:
            return "No wickets have fallen in this innings yet."
        if wickets == 1:
            return "1 wicket has fallen in this innings."
        return f"{wickets} wickets have fallen in this innings."

    def _answer_extras(self, q, f, player):
        extras = f.get("extras") or {}
        s = f.get("score")
        if not s:
            return None
        total = extras.get("total", 0)
        if not total:
            return "No extras have been conceded in this innings."
        wides = extras.get("wides", 0)
        no_balls = extras.get("noBalls", 0)
        return (
            f"There have been {_num(total)} {plural(total, 'extra')}: "
            f"{_num(wides)} {plural(wides, 'wide')} and "
            f"{_num(no_balls)} no-{plural(no_balls, 'ball')}."
        )

    def _answer_most_sixes(self, q, f, player):
        batters = f.get("batters") or []
        if not batters:
            return NO_BATTING_DATA
        top = max(batters, key=lambda b: (b.get("sixes", 0), b.get("runs", 0)))
        if not top.get("sixes"):
            return "No sixes have been hit in this innings yet."
        return f"{top['name']} has hit the most sixes in this innings, with {_num(top['sixes'])}."

    def _answer_total_sixes(self, q, f, player):
        s = f.get("score")
        if not s:
            return None
        sixes = s.get("sixes", 0)
        if not sixes:
            return "No sixes have been hit in this innings yet."
        if sixes == 1:
            return "1 six has been hit in this innings."
        return f"{sixes} sixes have been hit in this innings."

    def _answer_most_fours(self, q, f, player):
        batters = f.get("batters") or []
        if not batters:
            return NO_BATTING_DATA
        top = max(batters, key=lambda b: (b.get("fours", 0), b.get("runs", 0)))
        if not top.get("fours"):
            return "No fours have been hit in this innings yet."
        return f"{top['name']} has hit the most fours in this innings, with {_num(top['fours'])}."

    def _answer_total_fours(self, q, f, player):
        s = f.get("score")
        if not s:
            return None
        fours = s.get("fours", 0)
        if not fours:
            return "No fours have been hit in this innings yet."
        if fours == 1:
            return "1 four has been hit in this innings."
        return f"{fours} fours have been hit in this innings."

    def _answer_total_boundaries(self, q, f, player):
        s = f.get("score")
        if not s:
            return None
        boundaries = s.get("boundaries", 0)
        if not boundaries:
            return "No boundaries have been hit in this innings yet."
        if boundaries == 1:
            return "1 boundary has been hit in this innings."
        return f"{boundaries} boundaries have been hit in this innings."

    def _answer_most_wickets(self, q, f, player):
        bowlers = f.get("bowlers") or []
        if not bowlers:
            return "I can't answer that yet because no bowling data has been recorded for this innings."
        top = max(bowlers, key=lambda b: (b.get("wickets", 0), -b.get("economy", 0)))
        if not top.get("wickets"):
            return "No wickets have been taken in this innings yet."
        return (
            f"{top['name']} has taken the most wickets in this innings: "
            f"{_num(top['wickets'])} {plural(top['wickets'], 'wicket')} for "
            f"{_num(top['runsConceded'])} {plural(top['runsConceded'], 'run')}."
        )

    def _answer_last_wicket(self, q, f, player):
        if not (f.get("recentBalls") or f.get("lastBall")):
            return NO_BALL_DATA
        wicket = f.get("lastWicket")
        if not wicket:
            return "No wickets have fallen in this innings yet."
        wicket_type = wicket.get("wicket_type") or "out"
        return (
            f"The last wicket was {wicket['batter']} ({wicket_type}) off {wicket['bowler']}, "
            f"in over {wicket['over_number']}, ball {wicket['ball_no']}."
        )

    def _ball_outcome(self, ball):
        runs = int(ball.get("runs") or 0)
        extras = int(ball.get("extras") or 0)
        extra_type = str(ball.get("extra_type") or "").strip().lower()
        if ball.get("is_wicket"):
            wicket_type = ball.get("wicket_type") or "out"
            return f"OUT ({wicket_type})"
        if extra_type:
            if runs:
                return f"{extra_type}, {runs} {plural(runs, 'run')} off the bat plus {extras} {plural(extras, 'extra')}"
            return f"{extra_type}, {extras} {plural(extras, 'extra')} added"
        if runs == 0:
            return "no run"
        if runs == 4:
            return "four runs"
        if runs == 6:
            return "six runs"
        return f"{runs} {plural(runs, 'run')}"

    def _answer_last_ball(self, q, f, player):
        ball = f.get("lastBall")
        if not ball:
            return NO_BALL_DATA
        outcome = self._ball_outcome(ball)
        return (
            f"The latest delivery in over {ball['over_number']}, ball {ball['ball_no']}: "
            f"{ball['bowler']} to {ball['batter']}, {outcome}."
        )

    def _answer_last_over(self, q, f, player):
        over = f.get("lastOver")
        if not over:
            return NO_BALL_DATA
        return (
            f"The last over (over {over['label']}) went for {_num(over['runs'])} "
            f"{plural(over['runs'], 'run')}, with {_num(over['wickets'])} "
            f"{plural(over['wickets'], 'wicket')} and {_num(over['balls'])} legal "
            f"{plural(over['balls'], 'ball')}."
        )

    def _answer_current_bowler(self, q, f, player):
        bowler = f.get("currentBowler")
        if not bowler:
            return NO_BALL_DATA
        return f"The current bowler is {bowler}."

    def _answer_batting(self, q, f, player):
        recent = f.get("recentBatters") or []
        if not recent:
            return NO_BALL_DATA
        if len(recent) == 1:
            return f"The latest batter in the recorded data is {recent[0]}."
        return f"The recent batters in the recorded data are {recent[0]} and {recent[1]}."

    def _answer_batting_team(self, q, f, player):
        team = f.get("teamBatting")
        if not team:
            return None
        return f"{team} are batting in this innings."

    def _answer_leaderboard(self, q, f, player):
        board = f.get("leaderboard") or []
        if not board:
            return "No predictions have been scored yet."
        top = board[0]
        points = top.get("points", 0)
        predictions = top.get("predictions", 0)
        return (
            f"{top['name']} leads the prediction leaderboard with {_num(points)} "
            f"{plural(points, 'point')} from {_num(predictions)} "
            f"{plural(predictions, 'prediction')}."
        )

    def _answer_summary(self, q, f, player):
        summaries = f.get("summaries") or []
        if summaries:
            latest = summaries[-1]
            parts = [latest.get("summary") or ""]
            highlights = latest.get("highlights") or []
            if highlights:
                parts.append("Highlights: " + " ".join(f"• {h}" for h in highlights[:3]))
            text = " ".join(part for part in parts if part).strip()
            if text:
                return text
        return self._answer_match_overview(q, f, player)

    def _answer_match_overview(self, q, f, player):
        s = f.get("score")
        if not s:
            return None
        team = f.get("teamBatting") or "The batting team"
        line = (
            f"{team} are {s['runs']}/{s['wickets']} after {s['overs']} overs "
            f"at {s['runRate']} runs per over."
        )
        batters = f.get("batters") or []
        if batters:
            top = batters[0]
            line += (
                f" {top['name']} is the top scorer with {_num(top['runs'])} "
                f"{plural(top['runs'], 'run')}."
            )
        return line

    # ------------------------------------------------------------ player intents
    def _answer_player_runs(self, q, f, player):
        bat = self._player_entry(player, f)["bat"]
        if not bat:
            return "I can't find batting data for that player in this innings."
        return (
            f"{player} has scored {_num(bat['runs'])} {plural(bat['runs'], 'run')} "
            f"from {_num(bat['balls'])} {plural(bat['balls'], 'ball')} in this innings."
        )

    def _answer_player_sixes(self, q, f, player):
        bat = self._player_entry(player, f)["bat"]
        if not bat:
            return "I can't find batting data for that player in this innings."
        sixes = bat.get("sixes", 0)
        return f"{player} has hit {_num(sixes)} {plural(sixes, 'six', 'sixes')} in this innings."

    def _answer_player_fours(self, q, f, player):
        bat = self._player_entry(player, f)["bat"]
        if not bat:
            return "I can't find batting data for that player in this innings."
        fours = bat.get("fours", 0)
        return f"{player} has hit {_num(fours)} {plural(fours, 'four')} in this innings."

    def _answer_player_boundaries(self, q, f, player):
        bat = self._player_entry(player, f)["bat"]
        if not bat:
            return "I can't find batting data for that player in this innings."
        boundaries = bat.get("boundaries", 0)
        return f"{player} has hit {_num(boundaries)} {plural(boundaries, 'boundary', 'boundaries')} in this innings."

    def _answer_player_balls(self, q, f, player):
        bat = self._player_entry(player, f)["bat"]
        if not bat:
            return "I can't find batting data for that player in this innings."
        return f"{player} has faced {_num(bat['balls'])} {plural(bat['balls'], 'ball')} in this innings."

    def _answer_player_strike_rate(self, q, f, player):
        bat = self._player_entry(player, f)["bat"]
        if not bat:
            return "I can't find batting data for that player in this innings."
        return f"{player}'s strike rate is {_num(bat['strikeRate'])}."

    def _answer_player_wickets(self, q, f, player):
        bowl = self._player_entry(player, f)["bowl"]
        if not bowl:
            return "I can't find bowling data for that player in this innings."
        wickets = bowl.get("wickets", 0)
        return (
            f"{player} has taken {_num(wickets)} {plural(wickets, 'wicket')} "
            f"and conceded {_num(bowl['runsConceded'])} {plural(bowl['runsConceded'], 'run')} in this innings."
        )

    def _answer_player_economy(self, q, f, player):
        bowl = self._player_entry(player, f)["bowl"]
        if not bowl:
            return "I can't find bowling data for that player in this innings."
        return f"{player}'s economy is {_num(bowl['economy'])} runs per over."

    def _answer_player_summary(self, q, f, player):
        entry = self._player_entry(player, f)
        bat, bowl = entry["bat"], entry["bowl"]
        if bat:
            line = (
                f"{player} has scored {_num(bat['runs'])} {plural(bat['runs'], 'run')} "
                f"from {_num(bat['balls'])} {plural(bat['balls'], 'ball')}, including "
                f"{_num(bat.get('fours', 0))} {plural(bat.get('fours', 0), 'four')} and "
                f"{_num(bat.get('sixes', 0))} {plural(bat.get('sixes', 0), 'six', 'sixes')}."
            )
            return line
        if bowl:
            wickets = bowl.get("wickets", 0)
            return (
                f"{player} has taken {_num(wickets)} {plural(wickets, 'wicket')} "
                f"and conceded {_num(bowl['runsConceded'])} {plural(bowl['runsConceded'], 'run')} in this innings."
            )
        return None
