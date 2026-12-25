"""What the brain may put on the holo desk, checked before the page draws it.

The brain describes a card or a 3D model as JSON; these turn it into exactly
the fields `frontend/src/holo.ts` reads, with every number bounded. ValueError
says what was wrong, in words the brain can act on.
"""
import math
import re

MAX_PARTS = 40
MAX_NOTES = 5
MAX_PARAGRAPHS = 5
# How many numbers each shape's `size` takes.
SHAPES = {"box": 3, "cylinder": 3, "cone": 2, "sphere": 1, "torus": 2}
_COLOUR_RE = re.compile(r"#[0-9a-fA-F]{6}")


def _text(value, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def _numbers(value, count: int, low: float, high: float, what: str) -> list[float]:
    if not isinstance(value, (list, tuple)) or len(value) != count:
        raise ValueError(f"{what} needs {count} numbers")
    out = []
    for v in value:
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            raise ValueError(f"{what} needs {count} numbers")
        out.append(min(high, max(low, float(v))))
    return out


def card(args: dict) -> dict:
    name = _text(args.get("name"), 40)
    if not name:
        raise ValueError("name is missing")
    box = args.get("box")
    if box is not None:
        box = _numbers(box, 4, 0.0, 1.0, "box")
        if box[2] - box[0] < 0.02 or box[3] - box[1] < 0.02:
            raise ValueError("box is left, top, right, bottom as fractions of the picture")
    return {"name": name, "detail": _text(args.get("detail"), 80), "box": box,
            "search": args.get("search") is True}


def article(args: dict) -> dict:
    title = _text(args.get("title"), 60)
    if not title:
        raise ValueError("title is missing")

    def lines(key: str, count: int, limit: int) -> list[str]:
        given = args.get(key)
        given = given if isinstance(given, list) else [given] if given else []
        return [t for t in (_text(v, limit) for v in given[:count]) if t]
    text = lines("text", MAX_PARAGRAPHS, 600)
    if not text:
        raise ValueError("text is empty")
    return {"title": title, "text": text, "facts": lines("facts", 6, 90),
            "sources": lines("sources", 4, 60)}


def model(args: dict) -> dict:
    name = _text(args.get("name"), 40)
    if not name:
        raise ValueError("name is missing")
    parts = args.get("parts")
    if not isinstance(parts, list) or not parts:
        raise ValueError("parts is empty")
    if len(parts) > MAX_PARTS:
        raise ValueError(f"at most {MAX_PARTS} parts")
    notes = args.get("notes") if isinstance(args.get("notes"), list) else []
    return {"name": name, "tagline": _text(args.get("tagline"), 80),
            "notes": [_text(n, 80) for n in notes[:MAX_NOTES] if _text(n, 80)],
            "parts": [_part(p, i + 1) for i, p in enumerate(parts)]}


def _part(p, n: int) -> dict:
    if not isinstance(p, dict) or p.get("shape") not in SHAPES:
        raise ValueError(f"part {n}: shape is one of {', '.join(SHAPES)}")
    shape = p["shape"]
    colour = str(p.get("color") or "#c8d8e0")
    if not _COLOUR_RE.fullmatch(colour):
        raise ValueError(f"part {n}: color looks like #aabbcc")
    opacity = p.get("opacity", 1)
    return {
        "shape": shape,
        "size": _numbers(p.get("size"), SHAPES[shape], 0.001, 1000, f"part {n}: size of a {shape}"),
        "position": _numbers(p.get("position") or [0, 0, 0], 3, -1000, 1000, f"part {n}: position"),
        "rotation": _numbers(p.get("rotation") or [0, 0, 0], 3, -360, 360, f"part {n}: rotation"),
        "colour": colour,
        "opacity": _numbers([opacity], 1, 0.05, 1, f"part {n}: opacity")[0],
    }
