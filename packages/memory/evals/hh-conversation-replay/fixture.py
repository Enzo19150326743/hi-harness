"""Read the frozen archive in memory. Never unpack untrusted paths."""
import gzip
import hashlib
import json
import zipfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ARCHIVE = ROOT / "fixtures/hh-memory-eval-v6-flat.zip"
SHA256 = "b0886edae4079f195179ab4ad2aab2684c2eef744ac2947729f2998b602b93ba"


def check(ok, label):
    if not ok:
        raise ValueError(label)


def load():
    if not ARCHIVE.is_file():
        raise FileNotFoundError("Authorized v6 archive required. For public checks run python3 test_fixture.py and python3 report.py --public")
    check(hashlib.sha256(ARCHIVE.read_bytes()).hexdigest() == SHA256, "archive hash")
    rows, questions = read_archive(ARCHIVE)
    check(len(questions) == 13, "questions")
    check(Counter(r["kind"] for r in rows) == {"event": 26069, "message": 555}, "counts")
    return rows, questions


def read_archive(archive):
    prefix = "redacted-v6-flat/"
    with zipfile.ZipFile(archive) as z:
        def lines(path):
            data = z.read(prefix + path)
            if path.endswith(".gz"):
                data = gzip.decompress(data)
            return list(map(json.loads, data.splitlines()))

        timeline = lines("timeline.jsonl")
        check(timeline == sorted(timeline, key=lambda r: (r["available_at"], r["id"])), "order")
        records = {}
        for path in {t["file"] for t in timeline}:
            for r in lines(path):
                check(r["id"] not in records, "duplicate record")
                records[r["id"]] = dict(r, file=path)
        check(len(set(t["id"] for t in timeline)) == len(timeline) == len(records), "timeline")
        rows = []
        for t in timeline:
            r = records[t["id"]]
            check(all(t[k] == r[k] for k in ("file", "conversation_id", "available_at")), t["id"])
            check(t["kind"] == ("message" if "role" in r else "event"), "kind")
            rows.append(dict(r, kind=t["kind"]))
        questions = []
        for path in z.namelist():
            if path.endswith("/question.json"):
                q = json.loads(z.read(path))
                questions.append(dict(id=q["id"], text=q["question"]["text"],
                                      before=q["replay"]["history_before"]))
    check(len(questions) == len({q["id"] for q in questions}), "questions")
    return rows, sorted(questions, key=lambda q: q["before"])


def rubric(qid, archive=ARCHIVE):
    with zipfile.ZipFile(archive) as z:
        return json.loads(z.read(f"redacted-v6-flat/cases/{qid}/eval.json"))


def verify_evidence(rows, questions, archive=ARCHIVE):
    by_id = {r["id"]: r for r in rows}
    chunks = set()
    for q in questions:
        gold = rubric(q["id"], archive)
        check(gold["question_id"] == q["id"], "question id")
        ids = set()
        for e in gold["key_evidence"]:
            s = e["source"]
            r = by_id[s["record_id"]]
            check(r["file"] == s["file"].removeprefix("../../"), "source file")
            check(r["available_at"] < q["before"] or (e["use"] == "question_anchor" and
                  r["available_at"] == q["before"]), "future evidence " + e["chunk_id"])
            span = s["span"]
            part = r["text"].encode()[span["start_inclusive"]:span["end_exclusive"]]
            check(part.decode() == e["text"] and hashlib.sha256(part).hexdigest() == s["sha256"],
                  e["chunk_id"])
            ids.add(e["chunk_id"])
        for c in gold["scoring"]["criteria"]:
            check(set(c.get("key_evidence_chunk_ids", [])) <= ids, "missing evidence")
        chunks.update(ids)
    return chunks


def case_manifest(rows, questions):
    cases = []
    for q in questions:
        gold = rubric(q["id"])
        visible = Counter(r["kind"] for r in rows if r["available_at"] < q["before"])
        evidence = [dict(id=e["chunk_id"], source=e["source"]["record_id"],
                         anchor=e["use"] == "question_anchor") for e in gold["key_evidence"]]
        cases.append(dict(id=q["id"], visible=dict(visible),
                          criteria=len(gold["scoring"]["criteria"]), evidence=evidence))
    return dict(sha256=SHA256, records=dict(Counter(r["kind"] for r in rows)), cases=cases)


def verify():
    rows, questions = load()
    chunks = verify_evidence(rows, questions)
    check(len(chunks) == 59, "evidence count")
    check(case_manifest(rows, questions) == json.loads((ROOT / "case-manifest.json").read_text()),
          "public manifest differs from fixture")
    print(f"{len(questions)} questions, {len(chunks)} spans, {len(rows)} records verified")
    for q in questions:
        print(q["id"], q["before"], dict(Counter(
            r["kind"] for r in rows if r["available_at"] < q["before"])))


if __name__ == "__main__":
    verify()
