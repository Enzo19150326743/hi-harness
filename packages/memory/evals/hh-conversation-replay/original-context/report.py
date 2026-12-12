"""Recompute paired results without any private text or model calls."""
import json
import sys
from pathlib import Path
LABELS = {
    'A': 'Current tool',
    'C': 'Matching message only',
    'N': 'One per side in search',
    'D': 'Two per side on open',
}
ARMS = tuple(LABELS)
ROOT = Path(__file__).resolve().parent
LIVE = ROOT.parent / 'local/abd/live'
COUNTS = ('search', 'get', 'read', 'tokens', 'readTokens', 'input', 'cached', 'output')

def public(data):
    result = {}
    for case in data['cases']:
        row = {'required': len(case['gt'])}
        for a in ARMS:
            r = case['arms'][a]
            row[a] = {k: r[k] for k in COUNTS}
            row[a].update(passed=r['passed'], searchGT=len(r['gt']), readGT=len(r['all']), centerGT=len(r['centerWithReads']), fixedC=len(r['cmp']['C']), fixedN=len(r['cmp']['N']))
        result[case['id']] = row
    return result

def summarize(rows):
    assert len(rows) == 14 and 'C21' in rows and (sum((r['required'] for r in rows.values())) == 49)
    for k, row in rows.items():
        for a in ARMS:
            x = row[a]
            assert type(x['passed']) is bool
            assert all((type(v) is int and v >= 0 for field, v in x.items() if field != 'passed'))
            assert x['searchGT'] <= x['centerGT'] <= x['readGT'] <= row['required']
            assert x['fixedC'] <= x['fixedN'] <= row['required']
            assert x['read'] <= x['get'] and x['cached'] <= x['input']
            assert a == 'D' or x['readGT'] == x['centerGT']
    for name, group in [('All', rows), ('Frozen', {k: r for k, r in rows.items() if k != 'C21'}), ('Synthetic', {'C21': rows['C21']})]:
        print(name, len(group), 'questions', sum((r['required'] for r in group.values())), 'required spans')
        for a in ARMS:
            total = {k: sum((row[a][k] for row in group.values())) for k in next(iter(group.values()))[a]}
            total['complete'] = sum((r[a]['readGT'] == r['required'] for r in group.values()))
            total['toolTokens'] = total['tokens'] + total['readTokens']
            print(LABELS[a], f"{total['passed']}/{len(group)} passed,",
                  f"{total['readGT']} spans returned, {total['complete']} questions with all evidence,",
                  f"{total['toolTokens']:,} tool tokens")
    for base, alt in ['AC', 'AN', 'AD', 'CN', 'CD', 'ND']:

        def wins(a, b):
            return sorted((k for k, r in rows.items() if r[a]['passed'] and (not r[b]['passed'])))
        print(LABELS[base], '->', LABELS[alt], 'gains', wins(alt, base), 'losses', wins(base, alt))
if __name__ == '__main__':
    if sys.argv[1:] == ['--local']:
        rows = public(json.loads((LIVE / 'analysis.json').read_text()))
        summarize(rows)
        (LIVE / 'results.json').write_text(json.dumps(rows, indent=2, sort_keys=True) + '\n')
    elif not sys.argv[1:]:
        summarize(json.loads((ROOT / 'results.json').read_text()))
    else:
        raise SystemExit('usage: report.py [--local]')
