import json, sys, os
from pathlib import Path
sys.path.insert(0, '.')
from fixture import read_archive, verify_evidence
from case14 import OUTPUT
os.umask(0o077)
Path('local/abd/live/runs').mkdir(parents=True, exist_ok=True)
rows, qs = read_archive(OUTPUT)
assert len(qs) == 14 and len(verify_evidence(rows, qs, OUTPUT)) == 64
Path('local/abd/material.json').write_text(json.dumps([rows, qs], ensure_ascii=False))
