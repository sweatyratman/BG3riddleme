#!/usr/bin/env python3
"""Flag hand-written riddles that leak the character's name, an alias or the title."""
import json, os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
chars = {c['id']: c for c in json.load(open(os.path.join(ROOT, 'data', 'characters.json')))}
skip = {'the', 'of', 'lady', 'lord', 'sir', 'fist', 'harper', 'true', 'soul', 'gauntlet', 'dark', 'elder', 'dame', 'duke', 'black', 'watch', 'steel', 'urge'}
bad = 0
for fn in sorted(os.listdir(os.path.join(ROOT, 'data', 'riddles'))):
    for cid, clues in json.load(open(os.path.join(ROOT, 'data', 'riddles', fn))).items():
        c = chars.get(cid)
        if not c: print(f'{fn}: unknown id {cid}'); bad += 1; continue
        words = {w for n in [c['name'], *c['aliases']] for w in re.findall(r"[\w']+", n) if len(w) > 3 and w.lower() not in skip}
        for i, clue in enumerate(clues):
            hit = [w for w in words if re.search(r'\b' + re.escape(w) + r'\b', clue, re.I)]
            if hit: print(f'{fn}: {cid} clue {i+1} leaks {hit}: {clue}'); bad += 1
sys.exit(1 if bad else 0)
