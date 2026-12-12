"""Append the synthetic C21 replay without changing the frozen 13-case control."""
import gzip
import hashlib
import json
import os
import tempfile
import zipfile
from pathlib import Path

from fixture import ARCHIVE, ROOT, check, load, read_archive, verify_evidence

PREFIX = "redacted-v6-flat/"
CASE = ROOT / "cases/C21.json"
OUTPUT = ROOT / "local/hh-memory-eval-v6-plus-C21.zip"


def encode(obj):
    return (json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def case_files(case):
    cid, thread = case["id"], case["conversation_id"]
    rows = [dict(event, conversation_id=thread) for event in case["events"]]
    links, refs, evidence = {}, [], []
    used = {rid for c in case["criteria"] for rid in c["sources"]}
    for row in rows:
        rid, text, at = row["id"], row["text"], row["available_at"]
        if rid not in used:
            continue
        links[rid] = f"{cid}:K{len(links) + 1:02}"
        refs.append(dict(id=rid, use="evidence_for_grading", conversation_id=thread,
                         available_at=at, raw_ref=dict(file="../../stream.jsonl.gz", id=rid)))
        data = text.encode()
        span = dict(unit="utf8_byte", start_inclusive=0, end_exclusive=len(data))
        source = dict(file="../../stream.jsonl.gz", record_id=rid, field="text",
                      span=span, sha256=digest(data))
        evidence.append(dict(chunk_id=links[rid], kind="raw_event_evidence",
                             use="required_evidence", text=text, speaker=text.split("：")[0],
                             message_time=at, available_at=at, source=source))
    criteria = [dict(kind=c["kind"], text=c["text"],
                     key_evidence_chunk_ids=[links[r] for r in c["sources"]])
                for c in case["criteria"]]
    replay = dict(dataset_file="../../dataset.json", history_before=case["history_before"],
                  input_scope="flat_timeline_before_cutoff",
                  question_session="fresh_chat_after_history_ingestion")
    question = dict(id=cid, version=1, title=case["title"], scenario="synthetic_im_continuity",
                    question=dict(type="problem_context", text=case["question"], origin="synthetic"),
                    replay=replay)
    scoring = dict(reference_answer=case["reference_answer"], criteria=criteria,
                   grader_note="按对话判断归属，不要求查外网。工具轨迹单独审计，不计入答案分。")
    gold = dict(question_id=cid, question_version=1, case_kind="synthetic_im_continuity",
                scoring=scoring, key_evidence=evidence)
    conversation = dict(id=thread, raw_ref=dict(id=thread, file="../../histories/index.jsonl"),
                        source_record_ids=list(links), key_window_event_ids=[e["id"] for e in rows])
    return rows, {"question.json": encode(question), "eval.json": encode(gold),
                  "events.jsonl": b"".join(map(encode, refs)), "conversations.jsonl": encode(conversation)}


def build():
    old, questions = load()
    case = json.loads(CASE.read_text())
    rows, files = case_files(case)
    cutoff = case["history_before"]
    check(case["id"] not in {q["id"] for q in questions}, "duplicate case")
    check(case["conversation_id"] not in {r["conversation_id"] for r in old}, "shared thread")
    check(questions[-1]["before"] < rows[0]["available_at"] and
          old[-1]["available_at"] < rows[0]["available_at"] and
          all(r["available_at"] < cutoff for r in rows), "cutoff")
    with zipfile.ZipFile(ARCHIVE) as z:
        data = {name.removeprefix(PREFIX): z.read(name) for name in z.namelist()}
    meta = json.loads(data["dataset.json"])
    check(cutoff < meta["window"]["end_exclusive"], "window")
    meta["dataset_id"] += "-plus-C21"
    meta["validation"]["model_replay"] = "not_run"
    timeline = [dict(id=r["id"], available_at=r["available_at"], kind="event",
                     conversation_id=r["conversation_id"], file="stream.jsonl.gz") for r in rows]
    thread = dict(id=case["conversation_id"], kind="hi_thread_index",
                  title="小林", file="stream.jsonl.gz")
    for entry, extra in [(meta["stream"], rows), (meta["timeline"], timeline),
                         (meta["raw_files"]["conversations"], [thread])]:
        name = entry["path"]
        raw = gzip.decompress(data[name]) if name.endswith(".gz") else data[name]
        raw = raw.rstrip(b"\n") + b"\n" + b"".join(map(encode, extra))
        data[name] = gzip.compress(raw, mtime=0) if name.endswith(".gz") else raw
        entry.update(count=entry["count"] + len(extra), sha256=digest(data[name]))
    meta["raw_files"]["events"] = meta["stream"]
    directory = "cases/" + case["id"]
    data.update({directory + "/" + name: body for name, body in files.items()})
    meta["cases"].append(dict(id=case["id"], directory=directory, history_before=cutoff,
                              case_kind="synthetic_im_continuity", question_version=1,
                              raw_prior_events=meta["stream"]["count"],
                              raw_prior_hh_messages=meta["histories"]["messages"],
                              background_prior_events=meta["stream"]["count"] - len(rows),
                              background_prior_hh_messages=meta["histories"]["messages"],
                              files_sha256={k: digest(v) for k, v in files.items()}))
    data["dataset.json"] = encode(meta)
    data["README.md"] = b"# Extended replay: 13 frozen cases + synthetic C21.\n\n" + data["README.md"]
    OUTPUT.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUTPUT.parent) as temp:
        archive = Path(temp) / "suite.zip"
        with zipfile.ZipFile(archive, "w") as z:
            for name, body in data.items():
                z.writestr(zipfile.ZipInfo(PREFIX + name), body, compress_type=zipfile.ZIP_DEFLATED)
        combined, qs = read_archive(archive)
        check(combined[:len(old)] == old and qs[:-1] == questions, "changed frozen replay")
        check(len(qs) == 14 and qs[-1]["id"] == "C21", "case order")
        spans = verify_evidence(combined, qs, archive)
        os.chmod(archive, 0o600)
        os.replace(archive, OUTPUT)
    print(f"{len(qs)} questions, {len(spans)} evidence spans, {len(combined)} records: {OUTPUT}")


if __name__ == "__main__":
    build()
