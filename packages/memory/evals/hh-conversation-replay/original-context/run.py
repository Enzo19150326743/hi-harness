"""One Chat send per case/arm. A failed initialization may be retried before send."""
import concurrent.futures
import json
import os
import random
import subprocess
import time
from pathlib import Path

os.umask(0o077)
base = Path("local/abd/live")


def run(job):
    q, arm = job
    tag = f"{q}-{arm}"
    dest = base / "runs" / tag
    if (dest / "done.json").exists():
        done = json.loads((dest / "done.json").read_text())
        assert done["id"] == q and done["arm"] == arm
        return
    for attempt in range(2):
        if (dest / "instruction.json").exists():
            raise RuntimeError(f"{tag} previously submitted, inspect before continuing")
        with (base / f"{tag}-{attempt}.log").open("x") as log:
            code = subprocess.call(
                ["node", "original-context/chat.mjs", q, arm], stdout=log, stderr=log
            )
        print(time.strftime("%T"), tag, code, flush=True)
        if not code:
            return
    raise RuntimeError(f"Chat failed: {tag}")


if __name__ == "__main__":
    packets = json.loads((base.parent / "material.json").read_text())[1]
    jobs = []
    for packet in reversed(packets):
        case_id = packet["id"]
        arms = list("ACND")
        random.Random(case_id).shuffle(arms)
        jobs.extend((case_id, arm) for arm in arms)
    with concurrent.futures.ThreadPoolExecutor(max_workers=int(os.getenv("JOBS", 5))) as pool:
        list(pool.map(run, jobs))
