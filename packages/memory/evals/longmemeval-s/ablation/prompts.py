"""Prepare private prompts using the pinned LongMemEval evaluation function."""
import ast
import hashlib
import json
import os
from pathlib import Path

root = Path(os.environ["OUT"])
raw = (root / "evaluate_qa.py").read_bytes()
blob = hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest()
if blob != "4732f3772b04a2b9069121ade304e6320494abc2":
    raise ValueError("Wrong evaluator revision")
fn, = [n for n in ast.parse(raw).body
       if isinstance(n, ast.FunctionDef) and n.name == "get_anscheck_prompt"]
exec(compile(ast.Module(body=[fn], type_ignores=[]), "evaluate_qa.py", "exec"))

inputs = {q["question_id"]: q for q in json.loads(Path(os.environ["DATA"]).read_text())}
prompts = {}
rows = {}
arms = "ZN" if os.getenv("CONTROLS") else "ZNABCDE"
for path in sorted(root.glob("*-response-Z.json")):
    i = path.name.removesuffix("-response-Z.json")
    if os.getenv("ONLY") and i not in os.environ["ONLY"].split(","):
        continue
    q = inputs[i]
    rows[i] = {}
    for arm in arms:
        answer = json.loads((root / f"{i}-response-{arm}.json").read_text())["data"]
        prompt = get_anscheck_prompt(q["question_type"], q["question"], q["answer"],
                                     answer, abstention="_abs" in i)
        key = hashlib.sha256(prompt.encode()).hexdigest()
        prompts[key] = prompt
        rows[i][arm] = {"key": key, "answer": hashlib.sha256(answer.encode()).hexdigest()}
if not rows:
    raise ValueError("No answers")
(root / "prompts.json").write_text(json.dumps(prompts))
for i, row in rows.items():
    (root / f"{i}-labels.json").write_text(json.dumps(row))
print(len(rows), "questions,", len(prompts), "distinct prompts")
