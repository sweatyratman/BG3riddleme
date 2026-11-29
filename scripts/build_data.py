#!/usr/bin/env python3
"""Build data/characters.json and data/characters.js from bg3.wiki.

Usage:
  python3 scripts/build_data.py --fetch   # download fresh wiki data into .cache/
  python3 scripts/build_data.py           # rebuild from .cache/
  python3 scripts/build_data.py --portraits  # also download missing portraits into img/p/

Hand-written riddles and fixes in data/overrides.json are merged on top.
"""
import json, re, sys, os, io, hashlib, collections, urllib.request, urllib.parse
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, '.cache')
API = 'https://bg3.wiki/w/api.php'
UA = {'User-Agent': 'riddle-me-tav-databuilder/1.0'}


def api(params, post=False):
    params = dict(params, format='json')
    data = urllib.parse.urlencode(params).encode()
    req = urllib.request.Request(API, data=data if post else None, headers=UA) if post else \
        urllib.request.Request(API + '?' + urllib.parse.urlencode(params), headers=UA)
    return json.load(urllib.request.urlopen(req, timeout=120))


def members(cat):
    out, cont = [], {}
    while True:
        d = api(dict({'action': 'query', 'list': 'categorymembers', 'cmtitle': 'Category:' + cat,
                      'cmlimit': '500', 'cmnamespace': '0'}, **cont))
        out += [m['title'] for m in d['query']['categorymembers']]
        if 'continue' not in d:
            return out
        cont = d['continue']


def fetch():
    os.makedirs(CACHE, exist_ok=True)
    cats = {c: members(c) for c in ['Characters', 'Characters in Act One', 'Characters in Act Two',
                                     'Characters in Act Three', 'Companions', 'Bosses', 'Archetypes',
                                     'Hirelings', 'Origins']}
    pages = {}
    titles = sorted(set(cats['Characters']) | set(cats['Bosses']) | set(cats['Companions']))
    for i in range(0, len(titles), 50):
        d = api({'action': 'query', 'prop': 'revisions', 'rvprop': 'content', 'rvslots': 'main',
                 'titles': '|'.join(titles[i:i + 50])}, post=True)
        for p in d['query']['pages'].values():
            if 'revisions' in p:
                pages[p['title']] = p['revisions'][0]['slots']['main']['*']
        print(f'fetched {len(pages)}/{len(titles)}', file=sys.stderr)
    json.dump(cats, open(os.path.join(CACHE, 'cats.json'), 'w'))
    json.dump(pages, open(os.path.join(CACHE, 'pages.json'), 'w'))


# ---------------------------------------------------------------- portraits
PORTRAIT_DIR = os.path.join(ROOT, 'img', 'p')
PORTRAIT_SIZE = 128


def portrait_path(cid):
    return 'img/p/' + hashlib.sha1(cid.encode()).hexdigest()[:12] + '.webp'


def fetch_portraits(wanted):
    """wanted: {character id: wiki file name}. Downloads thumbnails that are not on disk yet."""
    from PIL import Image
    os.makedirs(PORTRAIT_DIR, exist_ok=True)
    todo = {cid: f for cid, f in wanted.items() if not os.path.exists(os.path.join(ROOT, portrait_path(cid)))}
    files = sorted(set(todo.values()))
    urls = {}
    for i in range(0, len(files), 50):
        d = api({'action': 'query', 'prop': 'imageinfo', 'iiprop': 'url', 'iiurlwidth': str(PORTRAIT_SIZE * 2),
                 'titles': '|'.join('File:' + f for f in files[i:i + 50])}, post=True)
        norm = {n['to']: n['from'] for n in d['query'].get('normalized', [])}
        for pg in d['query']['pages'].values():
            if 'imageinfo' in pg:
                ii = pg['imageinfo'][0]
                urls[norm.get(pg['title'], pg['title'])[5:]] = ii.get('thumburl') or ii['url']
    print(f'portraits: {len(todo)} to fetch, {len(urls)}/{len(files)} files resolved', file=sys.stderr)

    def one(item):
        cid, f = item
        url = urls.get(f)
        if not url: return False
        try:
            raw = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read()
            im = Image.open(io.BytesIO(raw)).convert('RGBA')
            w, h = im.size; side = min(w, h)
            im = im.crop(((w - side) // 2, 0, (w - side) // 2 + side, side))  # square, keep the face (top)
            im = im.resize((PORTRAIT_SIZE, PORTRAIT_SIZE), Image.LANCZOS)
            im.save(os.path.join(ROOT, portrait_path(cid)), 'WEBP', quality=78, method=6)
            return True
        except Exception as e:
            print(f'  failed {cid}: {e}', file=sys.stderr)
            return False

    with ThreadPoolExecutor(6) as ex:
        ok = sum(ex.map(one, todo.items()))
    print(f'portraits: saved {ok}', file=sys.stderr)


# ---------------------------------------------------------------- parsing
def strip_templates(v):
    out, depth, i = [], 0, 0
    while i < len(v):
        if v.startswith('{{', i):
            depth += 1; i += 2; continue
        if v.startswith('}}', i) and depth:
            depth -= 1; i += 2; continue
        if not depth:
            out.append(v[i])
        i += 1
    return ''.join(out)


def clean(v):
    v = re.sub(r'<!--.*?-->', '', v, flags=re.S)
    v = re.sub(r'<ref[^>]*/>|<ref.*?</ref>', '', v, flags=re.S)
    v = strip_templates(v)
    v = re.sub(r'\[\[(?:[^|\]]*\|)?([^\]]*)\]\]', r'\1', v)
    v = re.sub(r'<br\s*/?>', ' / ', v)
    v = re.sub(r'<[^>]+>', '', v)
    v = re.sub(r"'''?", '', v)
    return re.sub(r'\s+', ' ', v).strip()


def infobox(text):
    start = text.find('{{Infobox creature')
    if start < 0:
        return None
    depth, i = 0, start
    while i < len(text):
        if text.startswith('{{', i): depth += 1; i += 2; continue
        if text.startswith('}}', i):
            depth -= 1; i += 2
            if depth == 0: break
            continue
        i += 1
    body = text[start + len('{{Infobox creature'):i - 2]
    # split on top-level pipes only
    fields, depth, cur = {}, 0, []
    parts = []
    j = 0
    while j < len(body):
        if body.startswith('{{', j) or body.startswith('[[', j): depth += 1; cur.append(body[j:j+2]); j += 2; continue
        if (body.startswith('}}', j) or body.startswith(']]', j)) and depth: depth -= 1; cur.append(body[j:j+2]); j += 2; continue
        if body[j] == '|' and depth == 0:
            parts.append(''.join(cur)); cur = []; j += 1; continue
        cur.append(body[j]); j += 1
    parts.append(''.join(cur))
    for p in parts:
        if '=' in p:
            k, v = p.split('=', 1)
            fields[k.strip()] = clean(v)
    return fields


CLASSES = ['Barbarian', 'Bard', 'Cleric', 'Druid', 'Fighter', 'Monk', 'Paladin', 'Ranger', 'Rogue',
           'Sorcerer', 'Warlock', 'Wizard']

RACE_FIX = {
    'half-elf': 'Half-Elf', 'half-orc': 'Half-Orc', 'mind flayer': 'Mind Flayer', 'deep gnome': 'Deep Gnome',
    'vampire spawn': 'Vampire Spawn', 'undead dragon': 'Dragon', 'red dragon': 'Dragon', 'adamantine golem': 'Construct',
    'automaton': 'Construct', 'elder brain': 'Mind Flayer', 'githyanki': 'Githyanki', 'githzerai': 'Githzerai',
}

# Characters whose wiki act categories are incomplete (they travel with you or recur).
ACT_OVERRIDES = {
    "Astarion": [1, 2, 3], "Gale": [1, 2, 3], "Shadowheart": [1, 2, 3], "Lae'zel": [1, 2, 3], "Wyll": [1, 2, 3],
    "Karlach": [1, 2, 3], "Halsin": [1, 2, 3], "Minthara": [1, 2, 3], "Jaheira": [2, 3], "Minsc": [3],
    "Withers": [1, 2, 3], "The Dark Urge (Origin)": [1, 2, 3], "Scratch": [1, 2, 3], "Owlbear Cub": [1, 2, 3],
    "The Emperor": [1, 2, 3], "Dream Guardian": [1, 2, 3], "Us": [1, 2, 3], "Sceleritas Fel": [1, 2, 3],
    "Enver Gortash": [2, 3], "Orin": [2, 3], "Kith'rak Voss": [1, 3], "Duke Ulder Ravengard": [2, 3],
    "Elminster": [1, 3], "Boo": [3],
}

# Where you first meet characters whose wiki pages list no location.
REGION_OVERRIDES = {
    "Astarion": ["Ravaged Beach"], "Gale": ["Ravaged Beach"], "Wyll": ["Emerald Grove"],
    "Jaheira": ["Last Light Inn", "Shadow-Cursed Lands"], "Withers": ["Dank Crypt", "Ravaged Beach"],
    "The Dark Urge (Origin)": ["Nautiloid"], "Dream Guardian": ["Camp"], "Sceleritas Fel": ["Camp"],
    "Elminster": ["Camp"], "Boo": ["Counting House", "Lower City"],
}

DISPLAY_NAMES = {
    "Nightwarden Minthara": "Minthara", "Lord Enver Gortash": "Enver Gortash", "Isobel": "Isobel Thorm",
    "Duke Ulder Ravengard": "Ulder Ravengard", "Commander Zhalk": "Zhalk", "True Soul Gut": "Gut",
    "Ch'r'ai W'wargaz": "W'wargaz", "Ch'r'ai Har'rak": "Har'rak", "Ch'r'ai Tska'an": "Tska'an",
    "Sarevok Anchev": "Sarevok", "Fist Marcus": "Marcus", "Disciple Z'rell": "Z'rell",
}
EXTRA_ALIASES = {
    "Nightsong": ["Aylin", "Dame Aylin"], "Withers": ["Jergal"], "The Dark Urge": ["Durge", "Bhaalspawn"],
    "Karlach": ["Karlach Cliffgate"], "Wyll": ["Wyll Ravengard", "Blade of Frontiers"], "Gale": ["Gale Dekarios"],
    "Astarion": ["Astarion Ancunin"], "Owlbear Cub": ["Owlbear"], "Scratch": ["Dog"],
}
FORCE_ICONIC = {"Mystra", "Boo", "Lakrissa", "Lady Esther", "Nocturne", "Valeria", "Grat the Trader", "Lady Jannath",
                "Emmeline Hallowleaf", "Arnell Hallowleaf", "Exxvikyap", "Ikaron", "Brem", "Fezzerk", "Skickpit",
                "Lenore De Hurst", "Thrumbo", "Bex", "Ffion Goldgrind", "Kressa Bonedaughter", "Yenna"}

RACE_BASE = {
    'High Elf': 'Elf', 'Wood Elf': 'Elf', 'High Half-Elf': 'Half-Elf', 'Wood Half-Elf': 'Half-Elf',
    'Drow Half-Elf': 'Half-Elf', 'Gold Dwarf': 'Dwarf', 'Shield Dwarf': 'Dwarf', 'Rock Gnome': 'Gnome',
    'Forest Gnome': 'Gnome', 'Lightfoot Halfling': 'Halfling', 'Strongheart Halfling': 'Halfling',
    'Asmodeus Tiefling': 'Tiefling', 'Mephistopheles Tiefling': 'Tiefling', 'Zariel Tiefling': 'Tiefling',
    'Any': 'Other', 'Humanoid': 'Other', 'Butler Of Bhaal': 'Fiend',
}

GENERIC_PREFIX = ('Dead ', 'Zombie ', 'Civilian', 'Tipplesome', 'Sacrificed', 'Mask of', 'Conjured', 'Summoned',
                  'Spectral ', 'Shadow of ', 'Echo of ')
GENERIC_SUFFIX_RE = re.compile(r'\((wild shape|creature|Minor Illusion|archetype)\)', re.I)


def norm_race(ib):
    r = ib.get('race', '') or ''
    r = re.split(r'/|,|\(', r)[0].strip()
    low = r.lower()
    if low in RACE_FIX: return RACE_FIX[low]
    if not r or len(r) > 22: r = (ib.get('type') or 'Other').split(' ')[0]
    words = r.split()
    if words and words[0] == 'Undead' and len(words) > 1: return 'Undead'
    r = ' '.join(w[:1].upper() + w[1:] for w in words)
    r = RACE_BASE.get(r, r)
    return RACE_FIX.get(r.lower(), r)


def norm_type(ib):
    t = (ib.get('type') or '').split('/')[0].split('.')[0].strip()
    t = t.split(' ')[0] if t else ''
    t = t[:1].upper() + t[1:].lower()
    return t if t in ['Humanoid', 'Undead', 'Beast', 'Monstrosity', 'Fey', 'Fiend', 'Giant', 'Aberration',
                      'Construct', 'Plant', 'Elemental', 'Celestial', 'Dragon', 'Ooze'] else ('Beast' if t == 'Rat' else 'Other')


def norm_class(ib):
    c = ib.get('class') or ''
    for word in re.findall(r'[A-Za-z]+', c):
        if word.capitalize() in CLASSES:
            return word.capitalize()
    return 'None'


def norm_gender(ib):
    g = (ib.get('identity') or '').lower()
    return 'Male' if g.startswith('male') else 'Female' if g.startswith('female') else 'Other'


FACTION_RENAME = {
    'the Absolute': 'Cult of the Absolute', 'the Flaming Fist': 'Flaming Fist', 'the Harpers': 'Harpers',
    'the Zhentarim': 'Zhentarim', 'the Guild': 'The Guild', 'the Circus of the Last Days': 'Circus of the Last Days',
    'the Church of Gond': 'Gondians', 'the Church of Umberlee': 'Umberlee', 'the Church of Ilmater': 'Ilmater',
    'the Cult of Bhaal': 'Bhaal', 'the Society of Brilliance': 'Society of Brilliance',
    'the Anti-Hag Support Group': 'Anti-Hag Support Group',
}


def factions(cats):
    out = []
    for c in cats:
        m = re.match(r'(?:Members|Followers) of (.+)', c.strip())
        if m:
            f = m.group(1).strip()
            f = FACTION_RENAME.get(f, re.sub(r'^the ', '', f))
            if f == 'Cult of Bhaal': f = 'Bhaal'
            if f not in out: out.append(f)
    return out


def regions(cats):
    out = []
    for c in cats:
        c = c.strip()
        m = re.match(r'Characters in (?:the |The )?(.+)', c)
        if m and not m.group(1).startswith('Act '):
            r = m.group(1)
            if re.match(r'Characters in (the|The) ', c): ARTICLE_REGIONS.add(r)
            if r not in out: out.append(r)
    return out


def redact(text, names):
    for n in sorted(names, key=len, reverse=True):
        if len(n) < 3: continue
        text = re.sub(r"\b" + re.escape(n) + r"(?:'s)?\b", '[?]', text, flags=re.I)
    text = re.sub(r'(\[\?\]\s*)+', '[?] ', text).strip()
    text = re.sub(r'\s+([,.;:])', r'\1', text)
    text = re.sub(r'\s+([,.;:])', r'\1', text)
    return text


def first_sentences(text, n=1):
    parts = re.split(r'(?<=[.!?])\s+(?=[A-Z])', text)
    return ' '.join(parts[:n])


HONORIFICS = {'the', 'of', 'lady', 'lord', 'sir', 'master', 'born', 'as', 'de', 'van', 'fist', 'harper', 'gauntlet',
              'manip', 'watchman', 'zealot', 'sentinel', 'disciple', 'commander', 'counsellor', 'duke', 'dame',
              'elder', 'black', 'brother', 'sister', 'mother', 'father', 'captain', 'general', 'gondian', 'true',
              'soul', 'priestess', 'archmage', 'doctor', 'auntie', 'mister', 'madam', 'old', 'young', 'little',
              'big', 'death', 'head', 'bhaal', 'cultist', 'flaming', 'steel', 'watch', 'nightwarden', 'adept'}
ARTICLE_REGIONS = {'Dank Crypt', 'Ravaged Beach', 'Last Light Inn', 'Counting House', 'Nautiloid'}

ROLE_WORDS = {'Origin': 'A soul who could have been you', 'Companion': 'A companion who may share your camp',
              'Boss': 'A formidable foe', 'Trader': 'Someone with wares to sell', 'Hireling': 'A sellsword for hire',
              'Camp Follower': 'A face that may end up around your campfire', 'Child': 'A young one',
              'NPC': 'A figure on your journey'}


def acts_text(acts):
    if len(acts) == 3: return 'all three acts'
    return ('Act ' if len(acts) == 1 else 'Acts ') + ' and '.join(map(str, acts))


def auto_riddle(c):
    fac = [f for f in c['factions'] if f != 'None']
    c1 = ROLE_WORDS.get(c['role'], 'A figure on your journey') + (
        f", bound up with {fac[0]}." if fac else ', sworn to no banner.')
    who = {'Male': 'He', 'Female': 'She'}.get(c['gender'], 'They')
    verb = 'is' if who != 'They' else 'are'
    article = 'an' if c['race'][:1] in 'AEIOU' else 'a'
    c2 = f"{who} {verb} {article} {c['race'].lower() if c['race'] not in ('Other',) else 'being of uncertain origin'}" + (
        f" who walks the path of the {c['class'].lower()}." if c['class'] != 'None' else '.')
    reg = [r for r in c['regions'] if r != 'Unknown']
    obj = {'He': 'him', 'She': 'her'}.get(who, 'them')
    place = ('the ' if reg and reg[0] in ARTICLE_REGIONS else '') + (reg[0] if reg else '')
    c3 = (f"Look for {obj} in {place}" if reg else 'Your paths cross') + f", in {acts_text(c['acts'])}."
    c3 = c3.replace(' in Camp,', ' at camp,')
    c4 = c['clue'] or (f"Known as: {c['title']}" if c['title'] else c3)
    return [c1, c2, c3, c4]


def build():
    cats = json.load(open(os.path.join(CACHE, 'cats.json')))
    pages = json.load(open(os.path.join(CACHE, 'pages.json')))
    overrides_path = os.path.join(ROOT, 'data', 'overrides.json')
    overrides = json.load(open(overrides_path)) if os.path.exists(overrides_path) else {}
    act_sets = {1: set(cats['Characters in Act One']), 2: set(cats['Characters in Act Two']),
                3: set(cats['Characters in Act Three'])}
    archetypes = set(cats.get('Archetypes', []))
    hirelings = set(cats.get('Hirelings', []))
    companions = set(cats.get('Companions', []))
    bosses = set(cats.get('Bosses', []))

    raw = {}
    for title, text in pages.items():
        ib = infobox(text)
        if not ib: continue
        pcats = [c.strip() for c in re.findall(r'\[\[Category:([^\]|]+)', text)]
        raw[title] = (ib, pcats, text)

    # Infer acts for region categories so we can fill gaps.
    region_act = collections.defaultdict(collections.Counter)
    for title, (ib, pcats, _) in raw.items():
        for r in regions(pcats):
            for a in (1, 2, 3):
                if title in act_sets[a]: region_act[r][a] += 1

    chars = []
    for title, (ib, pcats, text) in raw.items():
        name = ib.get('name') or title
        name = re.sub(r'\s*\((Origin|NPC)\)$', '', name).strip()
        generic = (title in archetypes or GENERIC_SUFFIX_RE.search(title) or name.startswith(GENERIC_PREFIX)
                   or 'Mentioned characters' in pcats)
        acts = [a for a in (1, 2, 3) if title in act_sets[a]]
        regs = regions(pcats)
        if not acts:
            for r in regs:
                if region_act[r]: acts.append(region_act[r].most_common(1)[0][0])
            acts = sorted(set(acts))
        regs = REGION_OVERRIDES.get(title, regs)
        if title in ACT_OVERRIDES: acts = ACT_OVERRIDES[title]
        elif name in ACT_OVERRIDES: acts = ACT_OVERRIDES[name]
        if not acts: continue  # never met in game (summons, mentions)

        is_origin = 'Origins' in pcats or 'origin' in (ib.get('role') or '').lower()
        role = ('Origin' if is_origin else
                'Hireling' if title in hirelings or 'Hirelings' in pcats else
                'Companion' if title in companions or 'Companions' in pcats else
                'Boss' if title in bosses or 'Bosses' in pcats else
                'Trader' if 'Traders' in pcats or 'trader' in (ib.get('role') or '').lower() else
                'Camp Follower' if 'Camp Followers' in pcats else
                'Child' if 'Children' in pcats else 'NPC')

        desc = ib.get('page description') or ''
        if not desc:
            body = re.sub(r'\{\{Infobox creature.*?\n\}\}', '', text, flags=re.S)
            m = re.search(r"^'''.+$", body, re.M)
            desc = clean(m.group(0)) if m else ''
        name_bits = {name, title, ib.get('full name', ''), *name.split(), *re.split(r'[ /]', ib.get('full name', ''))}
        name_bits = {b.strip(" ,'()") for b in name_bits if b and b.lower() not in HONORIFICS}

        score = len(text) + (100000 if role in ('Origin', 'Companion') else 0) + (25000 if role == 'Boss' else 0)
        aliases = {title, ib.get('full name', '').split(' / ')[0].split(' (')[0]}
        shown = DISPLAY_NAMES.get(name, name)
        if shown != name: aliases.add(name)
        aliases.update(EXTRA_ALIASES.get(shown, []))
        aliases = sorted(a for a in aliases if a and a != shown and len(a) < 60)
        chars.append({
            'id': title, 'name': shown, 'aliases': aliases, 'gender': norm_gender(ib), 'race': norm_race(ib),
            'type': norm_type(ib), 'class': norm_class(ib), 'role': role,
            'factions': factions(pcats) or ['None'], 'regions': regs or ['Unknown'],
            'acts': acts, 'title': ib.get('title', '')[:80],
            'clue': redact(first_sentences(desc, 2), name_bits)[:320],
            '_portrait': (ib.get('portrait') or ib.get('in game') or ib.get('model') or '').split(' / ')[0].strip(),
            '_score': score, '_generic': bool(generic),
        })

    # Disambiguate duplicate display names.
    counts = collections.Counter(c['name'] for c in chars)
    for c in chars:
        if counts[c['name']] > 1:
            c['name'] = c['id']
    counts = collections.Counter(c['name'] for c in chars)
    chars = [c for c in chars if not (counts[c['name']] > 1 and c['_generic'])]

    # Tiers: 1 iconic, 2 notable, 3 everyone.
    ranked = sorted([c for c in chars if not c['_generic']], key=lambda c: -c['_score'])
    for i, c in enumerate(ranked):
        c['tier'] = 1 if (i < 150 or c['role'] in ('Origin', 'Companion', 'Boss') or c['name'] in FORCE_ICONIC) else 2 if i < 600 else 3
    for c in chars:
        if c['_generic']: c['tier'] = 3

    riddles = {}
    rdir = os.path.join(ROOT, 'data', 'riddles')
    if os.path.isdir(rdir):
        for fn in sorted(os.listdir(rdir)):
            if fn.endswith('.json'):
                riddles.update(json.load(open(os.path.join(rdir, fn))))
    for c in chars:
        hand = riddles.get(c['id'])
        c['riddle'] = hand if hand and len(hand) == 4 else auto_riddle(c)
        c['handwritten'] = bool(hand and len(hand) == 4)
    if '--portraits' in sys.argv:
        fetch_portraits({c['id']: c['_portrait'] for c in chars if c['_portrait']})
    for c in chars:
        c['img'] = portrait_path(c['id']) if os.path.exists(os.path.join(ROOT, portrait_path(c['id']))) else None
        c.pop('_portrait')
    for c in chars:
        o = overrides.get(c['id']) or overrides.get(c['name'])
        if o: c.update(o)
        c.pop('_score'); c.pop('_generic')

    chars.sort(key=lambda c: c['name'])
    os.makedirs(os.path.join(ROOT, 'data'), exist_ok=True)
    json.dump(chars, open(os.path.join(ROOT, 'data', 'characters.json'), 'w'), ensure_ascii=False, indent=1)
    with open(os.path.join(ROOT, 'data', 'characters.js'), 'w') as f:
        f.write('// Generated by scripts/build_data.py from bg3.wiki (CC BY-SA 4.0). Do not edit by hand.\n')
        f.write('window.BG3_CHARACTERS=' + json.dumps(chars, ensure_ascii=False, separators=(',', ':')) + ';\n')
    t = collections.Counter(c['tier'] for c in chars)
    print(f'{len(chars)} characters; tiers {dict(sorted(t.items()))}', file=sys.stderr)


if __name__ == '__main__':
    if '--fetch' in sys.argv:
        fetch()
    build()
