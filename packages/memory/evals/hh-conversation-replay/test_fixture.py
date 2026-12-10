"""Public synthetic fixture. No account, private archive, or model calls required."""
import gzip
import hashlib
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from fixture import read_archive, verify_evidence


def write_example(path, anchor=True, corrupt=False):
    prefix = "redacted-v6-flat/"
    cutoff = "2026-01-02T12:00:00Z"
    records = [
        ("E1", "2026-01-01T12:00:00Z", "Atlas 选蓝色", "event"),
        ("M1", cutoff, "Which color did Atlas choose?", "message"),
        ("M2", "2026-01-03T12:00:00Z", "Switch to green", "message"),
    ]
    timeline, evidence = [], []
    with zipfile.ZipFile(path, "w") as z:
        for rid, time, text, kind in records:
            name = rid + ".jsonl.gz"
            row = dict(id=rid, available_at=time, conversation_id="demo")
            timeline.append(dict(row, kind=kind, file=name))
            if kind == "message":
                row["role"] = "user"
            data = json.dumps(dict(row, text=text)).encode()
            z.writestr(prefix + name, gzip.compress(data))
            if rid == "M2":
                continue
            start = 6 if rid == "E1" else 0
            part = text.encode()[start:]
            span = dict(start_inclusive=start, end_exclusive=len(text.encode()))
            source = dict(record_id=rid, file="../../" + name, span=span,
                          sha256=hashlib.sha256(part).hexdigest())
            evidence.append(dict(chunk_id=rid, text="wrong" if corrupt else part.decode(),
                                 source=source, use="question_anchor" if rid == "M1" and anchor else "fact"))
        z.writestr(prefix + "timeline.jsonl", "\n".join(map(json.dumps, timeline)))
        case = prefix + "cases/demo/"
        z.writestr(case + "question.json", json.dumps(dict(
            id="demo", question=dict(text=records[1][2]), replay=dict(history_before=cutoff))))
        z.writestr(case + "eval.json", json.dumps(dict(
            question_id="demo", key_evidence=evidence,
            scoring=dict(criteria=[dict(key_evidence_chunk_ids=["E1"])]))))


class ReplayTest(unittest.TestCase):
    def test_source_bytes_and_strict_cutoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "demo.zip"
            write_example(archive)
            rows, questions = read_archive(archive)
            self.assertEqual(verify_evidence(rows, questions, archive), {"E1", "M1"})
            self.assertEqual([r["id"] for r in rows if r["available_at"] < questions[0]["before"]], ["E1"])
            write_example(archive, anchor=False)
            with self.assertRaisesRegex(ValueError, "future evidence"):
                verify_evidence(rows, questions, archive)
            write_example(archive, corrupt=True)
            with self.assertRaisesRegex(ValueError, "E1"):
                verify_evidence(rows, questions, archive)


if __name__ == "__main__":
    unittest.main()
