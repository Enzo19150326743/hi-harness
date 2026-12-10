"""Recompute exact evidence coverage for the frozen raw-only run."""
import json
from fixture import ROOT, load, rubric, check


def main():
    data = json.loads((ROOT / "raw-results.json").read_text())
    rows, questions = load()
    chunks = []
    for row in rows:
        text = row["text"]
        for offset in range(0, len(text), 1200):
            if text[offset:offset + 1200].strip():
                chunks.append((row["id"], len(text[:offset].encode()),
                               len(text[:offset + 1200].encode()), row["available_at"]))
    totals = [0] * 5
    print("case pass evidence coarse ranked injected")
    for q in questions:
        key = q["id"]
        run = data[key]
        spans = [e["source"] for e in rubric(key)["key_evidence"]
                 if e["use"] != "question_anchor"]
        check(len(set(run["ranking"])) == 8 and run["budget"] <= 2048, key)
        check(set(run["history"]) <= set(run["ranking"]) <= set(run["coarse"]), key)
        check(all(chunks[i][3] < q["before"] for i in run["coarse"]), key)

        def hits(ids):
            return sum(any(chunks[i][0] == e["record_id"] and
                           chunks[i][1] <= e["span"]["start_inclusive"] and
                           chunks[i][2] >= e["span"]["end_exclusive"] for i in ids)
                       for e in spans)

        values = [int(run["pass"]), len(spans),
                  *(hits(run[stage]) for stage in ("coarse", "ranking", "history"))]
        print(key, *values)
        totals = [a + b for a, b in zip(totals, values)]
    print("total", *totals)


if __name__ == "__main__":
    main()
