"""Export only per-question outcomes and counts. Never export model text."""
import json
import sys
import subprocess
from collections import Counter
from fixture import ROOT, SHA256, case_manifest, check, load, rubric

LOCAL = ROOT / "local"
VERSIONS = ["v118", "v119"]
ARMS = [v + "-" + mode for v in VERSIONS for mode in ["raw", "dual"]]


def read(path):
    return json.loads(path.read_text())


def export(questions):
    out = {}
    gen = {}
    groups = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import {batches} from './batches.mjs';"
        "console.log(JSON.stringify(Object.fromEntries(batches().flatMap(p=>p.groups)"
        ".map(g=>[g[0].id,g.map(r=>r.id)]))))",
    ], cwd=ROOT))
    rejected = {v: set() for v in VERSIONS}
    for line in (LOCAL / "gen.log").read_text().splitlines():
        if line.startswith("validation "):
            _, version, start, retry, _ = line.split()
            if retry == "2":
                rejected[version].update(groups[start])
        if line.startswith("GEN "):
            _, version, qid, *values = line.split()
            keys = ["batches", "active", "retrieved", "residentChars", "calls",
                    "invalid", "rejected", "inputTokens", "outputTokens"]
            gen[version, qid] = dict(zip(keys, map(int, values), strict=True))
    for q in questions:
        key = q["id"]
        row = out[key] = {}
        for v in VERSIONS:
            snap = read(LOCAL / f"{v}-{key}.json")
            check(snap["before"] == q["before"], "cutoff")
            row[v] = gen[v, key]
            check(len(snap["resident"]) == row[v]["residentChars"] <= 5000, "index budget")
            evidence = [e for e in rubric(key)["key_evidence"] if e["use"] != "question_anchor"]
            cited = {e["sourceId"] for m in snap["records"] for e in m.get("evidence", [])}
            for name, ids in [("rejectedSpans", rejected[v]), ("citedSourceSpans", cited)]:
                row[v][name] = [e["chunk_id"] for e in evidence if e["source"]["record_id"] in ids]
            row[v]["types"] = dict(Counter(m["memory_type"] for m in snap["records"]))
        for arm in ARMS:
            score = read(LOCAL / f"scores-{arm}.json")[key]
            check(score["residentChars"] == row[arm.split("-")[0]]["residentChars"], "index mismatch")
            row[arm] = {k: score[k] for k in ["pass", "failed", "inputHash", "budget", "history", "memories"]}
            for stage in ["answer", "judge"]:
                row[arm][stage + "Tokens"] = [score[stage]["input"], score[stage]["output"]]
    return out


def main():
    manifest = read(ROOT / "case-manifest.json")
    check(manifest["sha256"] == SHA256 and len(manifest["cases"]) == 13, "manifest")
    if "--public" in sys.argv:
        check("--export" not in sys.argv, "export requires the authorized fixture")
        questions = manifest["cases"]
    else:
        rows, questions = load()
        check(case_manifest(rows, questions) == manifest, "fixture mismatch")
    path = ROOT / "matrix.json"
    if "--export" in sys.argv:
        path.write_text(json.dumps(export(questions), indent=2) + "\n")
    data = read(path)
    check(set(data) == {q["id"] for q in questions}, "incomplete matrix")
    passed = {arm: set() for arm in ARMS}
    raw = read(ROOT / "raw-results.json")
    admission = read(ROOT / "admitted.json")
    allow = set(admission["record"])
    stages = Counter()
    for q in manifest["cases"]:
        key = q["id"]
        for e in q["evidence"]:
            if e["anchor"]:
                continue
            src = e["source"]
            stages["session" if src.startswith("M") else "record" if src in allow else "trash"] += 1
        for arm in ARMS:
            score = data[key][arm]
            check(score["pass"] == (not score["failed"]), key)
            check(all(0 <= i < q["criteria"] for i in score["failed"]), key)
            check(set(score["history"]) <= set(raw[key]["ranking"]), key)
            check(score["budget"] <= 2048 and len(score["memories"]) <= 5, key)
            check(not arm.endswith("-raw") or not score["memories"], key)
            if score["pass"]:
                passed[arm].add(key)
    print("Evidence by source", dict(stages))
    for v in VERSIONS:
        final = data[questions[-1]["id"]][v]
        print(v, "rejected evidence", sum(len(row[v]["rejectedSpans"]) for row in data.values()),
              "cited source", sum(len(row[v]["citedSourceSpans"]) for row in data.values()))
        print(v, "batches", sum(row[v]["batches"] for row in data.values()), "final", final)
    for arm in ARMS:
        print(arm, len(passed[arm]), "/", len(data), sorted(passed[arm]),
              "raw excerpts", sum(len(row[arm]["history"]) for row in data.values()),
              "notes", sum(len(row[arm]["memories"]) for row in data.values()))
    for a, b in [(0, 1), (2, 3), (0, 2), (1, 3)]:
        left, right = ARMS[a], ARMS[b]
        print(left, "->", right, "gained", sorted(passed[right] - passed[left]),
              "lost", sorted(passed[left] - passed[right]))


if __name__ == "__main__":
    main()
