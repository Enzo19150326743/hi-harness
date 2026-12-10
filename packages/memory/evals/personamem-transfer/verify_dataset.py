"""Optional external check against the upstream benchmark, with no model calls."""

import ast
import csv
import hashlib
import json
import os
import random
import sys
from pathlib import Path
from summarize import rows


def verify(path):
    if os.environ.get("PYTHONHASHSEED") != "0":
        raise SystemExit("Run with PYTHONHASHSEED=0 to reproduce option order")
    assert (
        hashlib.sha256(path.read_bytes()).hexdigest()
        == "95f2a8a324aab7baf2af937feae12731369e2abf7cad5ab3e170594cb25a3e52"
    )
    with path.open(encoding="utf8", newline="") as f:
        data = list(csv.DictReader(f))

    def order(pid):
        return hashlib.sha256(("hh-pm-v2-20261204:" + pid).encode()).hexdigest()

    ids = sorted({r["persona_id"] for r in data}, key=order)
    assert len(ids) == 200 and len(data) == 5000
    for split, pids in [("dev", ids[5:10]), ("blind", ids[10:15])]:
        records = {int(r["id"]): r for r in rows("retrieval") if r["split"] == split}
        assert set(records) == {
            i for i, r in enumerate(data) if r["persona_id"] in pids
        }
        for i, r in records.items():
            item = data[i]
            assert r["user"] == item["persona_id"] and r["who"] == item["who"]
            kind = {"ask_to_forget": "forget", "sensitive_info": "sensitive"}.get(
                item["pref_type"], "ordinary"
            )
            assert kind == r["kind"]
            a, b = (
                " ".join(item[k].casefold().split())
                for k in ["topic_query", "topic_preference"]
            )
            assert int(r["cross"]) == int(bool(a and b and a != b))
            question = ast.literal_eval(item["user_query"])["content"]
            request = (
                question
                + " Please recall my related preferences from our conversation history to give personalized responses."
            )
            choices = [item["correct_answer"], *json.loads(item["incorrect_answers"])]
            random.Random(hash(r["user"] + "_" + request) % 2**32).shuffle(choices)
            assert choices["ABCD".index(r["gold"])] == item["correct_answer"], i
        print(split, "verified", len(records), "questions for", pids)


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
