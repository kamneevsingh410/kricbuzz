"""Innings summary writer (bonus G2): one summary line and exactly three grounded highlights."""
from .text import format_number as _num, is_grounded, plural


class SummaryWriter:
    def write(self, facts):
        facts = facts if isinstance(facts, dict) else {}
        score = facts.get("score")
        if not score or not (facts.get("batters") or []):
            return None

        team = facts.get("teamBatting") or "The batting side"
        extras = facts.get("extras") or {}
        summary = (
            f"{team} finished the innings on {score.get('runs', 0)}/{score.get('wickets', 0)} "
            f"after {score.get('overs', '0.0')} overs, with {_num(extras.get('total', 0))} "
            f"{plural(extras.get('total', 0), 'extra')}."
        )

        highlights = []
        batters = facts.get("batters") or []
        if batters:
            top = batters[0]
            highlights.append(
                f"{top['name']} top-scored with {_num(top['runs'])} {plural(top['runs'], 'run')} "
                f"from {_num(top['balls'])} {plural(top['balls'], 'ball')}, including "
                f"{_num(top.get('fours', 0))} {plural(top.get('fours', 0), 'four')} and "
                f"{_num(top.get('sixes', 0))} {plural(top.get('sixes', 0), 'six', 'sixes')}."
            )

        bowlers = facts.get("bowlers") or []
        if bowlers:
            best = max(bowlers, key=lambda b: (b.get("wickets", 0), -b.get("economy", 0)))
            if best.get("wickets", 0) > 0:
                highlights.append(
                    f"{best['name']} led the bowling with {_num(best['wickets'])} "
                    f"{plural(best['wickets'], 'wicket')} for {_num(best['runsConceded'])} "
                    f"{plural(best['runsConceded'], 'run')}."
                )
            else:
                highlights.append(
                    f"{best['name']} was the most economical bowler, conceding "
                    f"{_num(best['runsConceded'])} {plural(best['runsConceded'], 'run')} "
                    f"from {_num(best['balls'])} {plural(best['balls'], 'ball')}."
                )

        top_over = facts.get("topOver") or {}
        if top_over:
            highlights.append(
                f"The biggest over was over {top_over['label']}, which went for "
                f"{_num(top_over['runs'])} {plural(top_over['runs'], 'run')}."
            )

        if len(highlights) < 3:
            boundaries = score.get("boundaries", 0)
            highlights.append(
                f"The innings included {_num(boundaries)} "
                f"{plural(boundaries, 'boundary', 'boundaries')} in total."
            )
        while len(highlights) < 3:
            highlights.append("The innings is complete.")

        highlights = highlights[:3]
        if not is_grounded(summary, facts) or not is_grounded(" ".join(highlights), facts):
            return None
        return {"summary": summary, "highlights": highlights}
