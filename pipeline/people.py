#!/usr/bin/env python3
"""People with hanja, for the names of words.json (SPEC "Words left out,
endings and people").

우리말샘 has some 6,500 people whose name it writes in hanja: 이순신 李舜臣,
정약용 丁若鏞, 제갈량 諸葛亮. They answer for a run that is nothing else, so
they have a table of their own, `people`, and byHangul does not know them.

people.json has what was read by hand: the presidents, whom 우리말샘 leaves
out, and the names that go before another reading of their hangul.
"""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
RE_NAME = re.compile("[가-힣]{2,7}")
# A name of two syllables is any two syllables. It needs this many mentions in
# the definitions of other words.
MIN_MENTIONS = 3
# A definition goes on with other names and works; the card shows who it was.
LONG = 90

with open(os.path.join(HERE, "people.json"), encoding="utf-8") as _fh:
    BY_HAND = json.load(_fh)


def who(definition):
    """The first sentence, and the next ones while it stays short."""
    out = ""
    for part in re.split(r"(?<=[다람\])제왕])\. ", definition):
        part = part.rstrip(".")
        if out and len(out) + len(part) > LONG:
            break
        out += (" " if out else "") + part + "."
    return out


def select(inter, canon, taken, mentions):
    """{hangul: {spelling: [(code, definition)]}}. `taken`: whether a hangul
    is a word already; `mentions`: hangul -> times in the definitions."""
    out, said = {}, {}
    skip = set(BY_HAND["out"].split())
    for hangul, rows in inter["people"].items():
        if hangul in skip and not taken(hangul) and mentions.get(hangul, 0) >= MIN_MENTIONS:
            skip.discard(hangul)
            continue
        if (not RE_NAME.fullmatch(hangul) or taken(hangul)
                or len(hangul) == 2 and mentions.get(hangul, 0) < MIN_MENTIONS):
            continue
        for code, definition, hanja in rows:
            spelling = canon(hanja)
            if len(spelling) == len(hangul):
                out.setdefault(hangul, {}).setdefault(spelling, []).append(
                    (code, who(definition)))
                said[spelling] = max(said.get(spelling, 0), len(definition))
    idle = sorted(skip)
    for hangul, (hanja, _, definition) in BY_HAND["own"].items():
        if taken(hangul):
            idle.append(hangul)
        out.setdefault(hangul, {}).setdefault(canon(hanja), []).insert(0, (None, definition))
    idle += [h for part in ("lead", "after") for h in BY_HAND[part].split()
             if h not in out or (len(h) == 2) != (part == "lead")]
    idle += [h for h, sp in BY_HAND["first"].items() if sp not in out.get(h, {})]
    if idle:
        raise SystemExit("people.json: entries for nothing: " + ", ".join(idle))
    # Who has more said of them is the better known. BY_HAND["first"] says
    # where that fails.
    first = BY_HAND["first"]
    return {h: dict(sorted(sps.items(), key=lambda kv: (
                kv[1][0][0] is not None, kv[0] != first.get(h), -said.get(kv[0], 0))))
            for h, sps in out.items()}


def add(chosen, words_out):
    """Put them in words.json's table -> (people, definitions)."""
    people, defs = {}, {}
    for hangul, spellings in chosen.items():
        for spelling, rows in spellings.items():
            if spelling in words_out and not any(s.get("name") for s in words_out[spelling]):
                continue
            sense = {"hangul": hangul, "name": 1}
            if hangul in BY_HAND["own"]:
                sense["glosses"] = [BY_HAND["own"][hangul][1]]
            words_out.setdefault(spelling, []).append(sense)
            people.setdefault(hangul, []).append(spelling)
            # One spelling, several people: the first two, as for any word.
            entry = defs.setdefault(spelling, {"d": []})
            entry["d"] = (entry["d"] + [d for _, d in rows])[:2]
            if rows[0][0] is not None:
                entry.setdefault("s", rows[0][0])
    return people, defs
