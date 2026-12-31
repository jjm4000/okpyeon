"""The definition a character has under each of its readings.

龜 is 거북 귀, a tortoise, and 터질 균, to crack. A word uses one of the two
(龜裂 균열), so its row for 龜 needs the definition that goes with that
reading. A character whose names have two or more readings carries `by`,
{reading: definition}, beside its English glosses in hanja.json and beside its
Korean definitions in ko.json. A reading no source gives a meaning is left out,
and the row then shows none. Two names with one reading (與 더불 여, 줄 여)
share a definition: the first one's that has any.

SPEC "Definitions by reading".
"""

import io
import json
import os

import sino

TABLE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                          "by_reading.json")


def same(a, b):
    """One reading: 락 and 낙, its form at the start of a word. 량 and 냥 are
    two."""
    return a == b or sino.initial_form(a) == b or sino.initial_form(b) == a


def one_sound(eums):
    return bool(eums) and all(same(a, b) for a in eums for b in eums)


def apart(eumhun):
    """Two readings with two names between them: 樂 노래 악, 즐길 락. 車 is a
    수레 under both of its readings."""
    return (len({x["hun"] for x in eumhun}) > 1
            and not one_sound([x["eum"] for x in eumhun]))


def table():
    """by_reading.json: what was settled by reading the words."""
    with io.open(TABLE_FILE, encoding="utf-8") as fh:
        return json.load(fh)


def corrected(lang, by, entries, value=lambda v: v):
    """`by` ({char: {reading: definition}}) with the table's entries, each of
    which has to change something. null takes a definition away."""
    for char, fixes in entries.items():
        for eum, v in fixes.items():
            new = None if v is None else value(v)
            if char not in by or by[char].get(eum) == new:
                raise SystemExit("dead by_reading.json entry: %s %s %s"
                                 % (lang, char, eum))
            by[char].pop(eum, None)
            if new is not None:
                by[char][eum] = new


def english(entry, sounds_of):
    """-> {reading: gloss}. The first gloss on the card that Wiktionary files
    under the reading, else one the card has no room for. A gloss on top that
    no source files anywhere goes with the name on top."""
    out = {}
    names, glosses = entry["eumhun"], entry["glosses"]
    if glosses and not sounds_of.get(glosses[0]):
        out[names[0]["eum"]] = glosses[0]
    for x in names:
        for g in glosses + list(sounds_of):
            if any(same(x["eum"], s) for s in sounds_of.get(g, ())):
                out.setdefault(x["eum"], g)
                break
    return out


def korean(entry, says):
    """-> {reading: definition}. `says` is what the word each name stands for
    means (ko_huns.define)."""
    out = {}
    for x in entry["eumhun"]:
        if x["hun"] in says:
            out.setdefault(x["eum"], says[x["hun"]])
    return out
