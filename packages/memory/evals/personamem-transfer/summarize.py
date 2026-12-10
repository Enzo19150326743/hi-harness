"""Recompute both studies from the public, text-free records. No API calls."""

import csv
from collections import Counter
from pathlib import Path
from statistics import mean


def rows(name):
    with Path(__file__).with_name(name + ".csv").open(encoding="utf8", newline="") as f:
        return list(csv.DictReader(f))


def paired(items, a, b):
    wins, losses = [], []
    for r in items:
        if r[a] == r["gold"] * len(r[a]) and r["gold"] not in r[b]:
            wins.append(r["id"])
        if r[b] == r["gold"] * len(r[b]) and r["gold"] not in r[a]:
            losses.append(r["id"])
    return wins, losses


def summarize():
    cases = rows("retrieval")
    by_id = {r["id"]: r for r in cases}
    assert len(by_id) == len(cases) == 226
    arms = ["none", "raw", "profile", "both"]
    for r in cases:
        assert r["gold"] in list("ABCD")
        for a in arms:
            assert len(r[a]) == 2 and set(r[a]) <= set("ABCD-")
            assert int(r[a + "_tokens"]) >= 0
    assert len({r["user"] for r in cases}) == 10
    for split, n, ordinary_n in [("dev", 121, 81), ("blind", 105, 73)]:
        group = [r for r in cases if r["split"] == split]
        ordinary = [r for r in group if r["kind"] == "ordinary"]
        own = [r for r in ordinary if r["who"] == "self"]
        cross = [r for r in own if r["cross"] == "1"]
        assert (
            len(group) == n
            and len(ordinary) == ordinary_n
            and len({r["user"] for r in group}) == 5
        )
        if split == "blind":
            assert len(cross) == 45
        print(split, "hits per repeat and mean Pass@1 (%)", *arms)
        for label, items in [
            ("ordinary", ordinary),
            ("self", own),
            ("self-cross", cross),
            ("others", [r for r in ordinary if r["who"] == "others"]),
            ("forget", [r for r in group if r["kind"] == "forget"]),
            ("sensitive", [r for r in group if r["kind"] == "sensitive"]),
            ("all", group),
        ]:
            hits = [
                [sum(r[a][j] == r["gold"] for r in items) for j in range(2)]
                for a in arms
            ]
            pct = [100 * mean(h) / len(items) for h in hits]
            print(
                label,
                len(items),
                *["%d/%d %.2f" % (*h, p) for h, p in zip(hits, pct)],
                "both - raw %+.2f pp" % (pct[3] - pct[1]),
            )
            if label in ["self-cross", "ordinary"]:
                print("  stable wins / losses", *paired(items, "both", "raw"))
                print(
                    "  extra input",
                    *[
                        round(mean(int(r[a + "_tokens"]) for r in items), 2)
                        for a in arms
                    ],
                )
                for j in range(2):
                    diff = Counter(
                        (r["raw"][j] == r["gold"], r["both"][j] == r["gold"])
                        for r in items
                    )
                    print(
                        "  repeat",
                        j + 1,
                        "gains",
                        diff[False, True],
                        "losses",
                        diff[True, False],
                    )
    gen = rows("generation")
    assert len(gen) == 121 and {r["id"] for r in gen} == {
        r["id"] for r in cases if r["split"] == "dev"
    }
    for r in gen:
        r.update({k: by_id[r["id"]][k] for k in ("gold", "kind")})
    usage = rows("usage")
    writes = rows("writes")
    print(
        "arm | profiles / memories | written batches | GT full / partial | ordinary / all correct | generation tokens"
    )
    for a in (
        "v118",
        "v119",
        "split",
        "t5",
        "t10",
        "t20",
        "t40",
        "pc_always",
        "pc_full",
    ):
        ordinary = [r for r in gen if r["kind"] == "ordinary"]
        labels = Counter(r[a + "_gt"] for r in ordinary)
        assert set(labels) <= {"core", "partial", "miss"}
        assert all(r[a] in list("ABCD-") for r in gen)
        w = [r for r in writes if r["arm"] == a]
        counts = (
            [sum(int(r[k]) for r in w) for k in ("profiles", "memories", "commits")]
            if w
            else ["-"] * 3
        )
        assert len(w) == (0 if a.startswith("pc_") else 5)
        cost = sum(int(r["input"]) + int(r["output"]) for r in usage if r["arm"] == a)
        assert cost > 0
        print(
            a,
            *counts,
            labels["core"],
            labels["partial"] if not a.startswith("pc_") else "-",
            *[sum(r[a] == r["gold"] for r in items) for items in [ordinary, gen]],
            cost,
        )
    print("PreCoMem paired wins / losses", *paired(gen, "pc_full", "pc_always"))


if __name__ == "__main__":
    summarize()
