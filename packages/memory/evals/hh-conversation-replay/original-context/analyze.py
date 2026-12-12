"""Join checked tool spans with grading data only after Chat has finished."""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, ".")
from fixture import rubric
from case14 import OUTPUT

BASE = Path("local/abd")
ROOT = BASE / "live"
ARMS = "ACND"


def read(name):
    return json.loads((ROOT / (name + ".json")).read_text())


def covered(evidence, spans):
    """Union contiguous or overlapping byte ranges within the same record."""
    source = evidence["source"]
    start = source["span"]["start_inclusive"]
    for span in sorted(spans, key=lambda s: s["start"]):
        if span["source"] == source["record_id"] and span["start"] <= start:
            start = max(start, span["end"])
    return start >= source["span"]["end_exclusive"]


def score(trace, arm, required, checks):
    def hits(spans):
        return [i for i, e in enumerate(required) if covered(e, spans)]

    tools = trace["trace"]
    searches = [x for x in tools if x["type"] == "search"]
    gets = [x for x in tools if x["type"] == "get"]
    alternatives = {
        a: hits([s for step in trace["alternatives"] for s in step[a]["spans"]])
        for a in ARMS
    }
    previews, reads = trace["observed"], trace["opened"]
    assert hits(previews) == alternatives[arm]
    assert not trace["other"] and len(searches) <= 4 and len(gets) <= 3
    seen = hits(previews + reads)
    usage = trace["usage"]
    return dict(
        search=len(searches), get=len(gets), read=sum(bool(x.get("spans")) for x in gets),
        tokens=sum(x["tokens"] for x in searches), readTokens=sum(x["tokens"] for x in gets),
        combined=sum(x["tokens"] for x in tools), input=usage["inputTokens"],
        cached=usage["cachedInputTokens"], output=usage["outputTokens"],
        gt=hits(previews), all=seen, complete=len(seen) == len(required),
        centerWithReads=hits(previews + [s for s in reads if not s["rel"]]),
        cmp=alternatives, trace=tools, answer=trace["answer"], run=trace["runId"],
        passed=all(x["ok"] for x in checks), checks=checks,
    )


def analyze():
    data = read("checked")
    cases = []
    for q in read("../material")[1]:
        k = q["id"]
        gold = rubric(k, OUTPUT)
        required = [e for e in gold["key_evidence"] if e["use"] == "required_evidence"]
        criteria = gold["scoring"]["criteria"]
        judge = read("judge-" + k)
        assert len({read(f"runs/{k}-{a}/instruction") for a in ARMS}) == 1
        results = {}
        for a in ARMS:
            checks = judge["checks"][a]
            assert len(checks) == len(criteria) > 0
            results[a] = score(data[f"{k}-{a}"], a, required, checks)
        cases.append(dict(id=k, q=q["text"], before=q["before"], gt=required,
                          criteria=criteria, arms=results))
    run_ids = {r["run"] for c in cases for r in c["arms"].values()}
    assert len(cases) == 14 and len(run_ids) == len(data) == 56
    assert sum(len(c["gt"]) for c in cases) == 49
    summary = {}
    for a in ARMS:
        rows = [c["arms"][a] for c in cases]
        keys = ["search", "get", "read", "tokens", "readTokens", "combined",
                "input", "cached", "output", "complete"]
        totals = {k: sum(r[k] for r in rows) for k in keys}
        totals.update(
            gt=sum(len(r["gt"]) for r in rows), all=sum(len(r["all"]) for r in rows),
            passes=[c["id"] for c in cases if c["arms"][a]["passed"]],
        )
        summary[a] = totals
        print(a, totals)
    (ROOT / "analysis.json").write_text(
        json.dumps(dict(summary=summary, cases=cases), ensure_ascii=False, indent=2)
    )


if __name__ == "__main__":
    os.umask(0o077)
    analyze()
