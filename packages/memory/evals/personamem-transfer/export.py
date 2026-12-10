"""Optional re-export from the private, frozen PersonaMem run directory. No network."""

from collections import Counter
import csv
import json
from pathlib import Path
import sys

root = Path(sys.argv[1])
out = Path(sys.argv[2])
out.mkdir(exist_ok=True, parents=True)
series = root / "v119-incremental-5-10-20-40"
blind = root / "blind-transfer"
arms = {"none": "r0p0", "raw": "r8p0", "profile": "r0p10", "both": "r8p10"}


def read(p):
    return json.loads(p.read_text(encoding="utf8"))


def rows(p, delimiter=","):
    with p.open(encoding="utf-8-sig") as f:
        return list(csv.DictReader(f, delimiter=delimiter))


def save(name, records):
    with (out / name).open("w", encoding="utf8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0]), lineterminator="\n")
        w.writeheader()
        w.writerows(records)


def letter(x):
    return x if x in list("ABCD") else "-"


questions = rows(root / "holdout/benchmark.csv")
answers = {}
for split, folder in [("dev", root / "holdout"), ("blind", blind / "holdout")]:
    gold = read(folder / "scoring.json")
    for q in read(folder / "questions.json"):
        i = q["id"]
        r = questions[int(i)]
        assert i not in answers and q["pid"] == r["persona_id"]
        assert q["options"]["ABCD".index(gold[i]["answer"])] == r["correct_answer"]
        norm = lambda s: " ".join(s.casefold().split())
        a, b = map(norm, (r["topic_query"], r["topic_preference"]))
        kind = {"ask_to_forget": "forget", "sensitive_info": "sensitive"}.get(
            r["pref_type"], "ordinary"
        )
        answers[i] = dict(
            split=split,
            id=i,
            user=q["pid"],
            kind=kind,
            who=r["who"],
            cross=int(bool(a and b and a != b)),
            gold=gold[i]["answer"],
        )
data = read(blind / "summary.json")["records"]
dev = rows(series / "raw-user-isolation/query-budget/逐题结果.csv")
for arm, key in arms.items():
    for row in dev:
        if row["组别"] != key:
            continue
        r = answers[row["题号"]]
        assert r["split"] == "dev" and r["gold"] == row["标准选项"]
        r[arm] = letter(row["首次"]) + letter(row["复测"])
        r[arm + "_tokens"] = int(row["实际新增输入Token"])
    for i, v in data[arm].items():
        r = answers[i]
        assert r["split"] == "blind"
        r[arm] = "".join(map(letter, v["ans"]))
        r[arm + "_tokens"] = v["estimate"]
save("retrieval.csv", list(answers.values()))

experiments = {
    "v118": root / "operations-v118-forget",
    "v119": root / "operations-v119-profile",
    "split": root / "operations-v119-profile-split",
}
experiments.update({f"t{n}": series / f"t{n}" for n in [5, 10, 20, 40]})
generation = {i: dict(id=i) for i, r in answers.items() if r["split"] == "dev"}
usage = []
counts = []
for name, path in experiments.items():
    for r in rows(path / "coverage-v2/questions.csv"):
        i = r["id"]
        assert answers[i]["gold"] == r["gold"]
        generation[i][name] = letter(r["answer"])
        generation[i][name + "_gt"] = r["label"] if r["group"] == "ordinary" else "-"
    for file in sorted((path / "archive").glob("F-*.json")):
        types = Counter(m["type"] for m in read(file)["items"])
        pid = file.stem[2:]
        counts.append(
            dict(
                arm=name,
                user=pid,
                memories=sum(types.values()),
                profiles=types["user"],
                commits=len(list((path / "batches").glob(pid + "-*.json"))),
            )
        )
    for stage in sorted((path / "responses").iterdir()):
        costs = [read(f)["usage"] for f in stage.glob("*.json")]
        usage.append(
            dict(
                arm=name,
                stage=stage.name,
                calls=len(costs),
                input=sum(x["input_tokens"] for x in costs),
                output=sum(x["output_tokens"] for x in costs),
            )
        )
for row in rows(root / "precomem-mechanism/questions.tsv", "\t"):
    if row["arm"] not in ("always", "full"):
        continue
    i = row["id"]
    assert row["expected"] == answers[i]["gold"]
    arm = "pc_" + row["arm"]
    generation[i][arm] = letter(row["answer"])
    generation[i][arm + "_gt"] = (
        ("core" if row["core"] == "1" else "miss")
        if answers[i]["kind"] == "ordinary"
        else "-"
    )
pc = root / "precomem-mechanism"
for name in ["always", "full"]:
    costs = [
        read(pc / "ops" / (read(f)["op"] + ".json"))["usage"]
        for f in (pc / "runs" / name).glob("*/events/*.json")
    ]
    assert len(costs) == 599
    usage.append(
        dict(
            arm="pc_" + name,
            stage="operations",
            calls=len(costs),
            input=sum(x["input_tokens"] for x in costs),
            output=sum(x["output_tokens"] for x in costs),
        )
    )
save("generation.csv", list(generation.values()))
save("writes.csv", counts)
save("usage.csv", usage)

# Capture the actual prompt prefix including its schema, never the user payload.
(out / "prompts").mkdir(exist_ok=True)
for name, stage in [
    ("v118", "operations"),
    ("v119", "operations"),
    ("split", "operations"),
    ("split", "deletion"),
]:
    prefixes = set()
    for f in (experiments[name] / "inputs" / stage).glob("*.json"):
        text = read(f)["input"]
        assert text.count("<input>\n") == 1
        prefix = text.split("<input>\n")[0]
        assert prefix.rstrip().endswith("</output-schema>")
        prefixes.add(prefix)
    assert len(prefixes) == 1
    (out / "prompts" / (name + "-" + stage + ".txt")).write_text(
        prefixes.pop().rstrip() + "\n", encoding="utf8"
    )
