#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Assemble a compact likes dataset for encryption.

Reads classified Canvas data plus the 6 newest likes that are on the hub
but not yet on genre pages, and writes a plaintext JSON file OUTSIDE site/.

Usage:
  python3 tools/build-dataset.py
  python3 tools/build-dataset.py --src /workspace/x-likes-organize --out /workspace/x-likes-site/data/likes.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

DEFAULT_SRC = Path("/workspace/x-likes-organize")
DEFAULT_OUT = Path("/workspace/x-likes-site/data/likes.json")

# Genres for likes not in compact-payload come from hub-packed.json
# (already classified on the hub with the same 12-genre scheme).

NSFW_RE = re.compile(r"摸咪咪|看穴穴|マンコ")
MEDIA_URL_RE = re.compile(
    r"https?://(?:x\.com|twitter\.com)/[^/\s]+/status/\d+/(?:photo|video|media)/\d+",
    re.I,
)
TCO_RE = re.compile(r"https?://t\.co/\w+")
PIC_X_RE = re.compile(r"https?://(?:pic\.x\.com|pic\.twitter\.com)/\w+")


def display_text(post: dict, cap: int = 800) -> str:
    """Match the Canvas display-text rules (cap 800)."""
    note = post.get("note_tweet") or {}
    text = (note.get("text") if isinstance(note, dict) else None) or post.get("text") or ""
    entities = {}
    if isinstance(note, dict) and note.get("entities"):
        entities = note["entities"]
    # Merge post entities so t.co in the short text also expand if no note.
    post_ents = post.get("entities") or {}
    urls = list(post_ents.get("urls") or []) + list(entities.get("urls") or [])
    # Longer first to avoid partial replacements; unique by t.co url.
    seen = set()
    replacements = []
    for u in urls:
        src = u.get("url") or ""
        exp = u.get("expanded_url") or u.get("unwound_url") or src
        if not src or src in seen:
            continue
        seen.add(src)
        replacements.append((src, exp))
    replacements.sort(key=lambda x: len(x[0]), reverse=True)
    for src, exp in replacements:
        text = text.replace(src, exp)
    if NSFW_RE.search(text):
        return "（リンク付きの投稿）"
    # Strip media-only photo/video URLs and leftover t.co / pic.x.com.
    text = MEDIA_URL_RE.sub("", text)
    text = PIC_X_RE.sub("", text)
    text = TCO_RE.sub("", text)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if not text:
        return "（画像または動画の投稿）"
    if len(text) > cap:
        text = text[: cap - 1].rstrip() + "…"
    return text


def iter_api_pages(src: Path):
    paths = sorted(src.glob("page*.json"), key=lambda p: int(re.search(r"(\d+)", p.name).group(1)))
    paths += sorted((src / "media-hub").glob("likes*.json"))
    for path in paths:
        try:
            with path.open() as f:
                data = json.load(f)
        except Exception as e:
            print(f"warn: skip {path}: {e}", file=sys.stderr)
            continue
        if not isinstance(data, dict) or "data" not in data:
            continue
        yield data


def index_api(src: Path) -> dict[str, dict]:
    """id -> {created_at, username, name, post} from raw liked-posts pages."""
    out: dict[str, dict] = {}
    for data in iter_api_pages(src):
        users = {u["id"]: u for u in (data.get("includes") or {}).get("users") or [] if "id" in u}
        for post in data.get("data") or []:
            pid = post.get("id")
            if not pid or pid in out:
                continue  # keep the first (newest fetch) copy
            author = users.get(post.get("author_id") or "") or {}
            out[pid] = {
                "created_at": post.get("created_at") or "",
                "username": author.get("username") or "",
                "name": author.get("name") or "",
                "post": post,
            }
    return out


def intern_author(authors: list[list[str]], index: dict[str, int], username: str, name: str) -> int:
    key = (username or "").lower()
    if key in index:
        i = index[key]
        # Fill empty name if we now have one.
        if name and not authors[i][1]:
            authors[i][1] = name
        return i
    i = len(authors)
    authors.append([username or "", name or ""])
    index[key] = i
    return i


def ymd_to_iso(ymd) -> str:
    """Fallback created_at from a Canvas date (JST calendar day)."""
    s = str(ymd).replace("-", "")
    if len(s) == 8 and s.isdigit():
        return f"{s[0:4]}-{s[4:6]}-{s[6:8]}T00:00:00+09:00"
    return ""


def main() -> int:
    ap = argparse.ArgumentParser(description="Build plaintext likes JSON (kept outside site/)")
    ap.add_argument("--src", type=Path, default=DEFAULT_SRC)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()
    src: Path = args.src
    out_path: Path = args.out

    with (src / "compact-payload.json").open() as f:
        compact = json.load(f)
    genres: list[str] = list(compact["genres"])
    genre_index = {g: i for i, g in enumerate(genres)}
    authors: list[list[str]] = [list(a) for a in compact["authors"]]
    author_index = {a[0].lower(): i for i, a in enumerate(authors) if a and a[0]}

    with (src / "manifest" / "display-texts.json").open() as f:
        display_texts: dict[str, str] = json.load(f)

    with (src / "media-hub" / "hub-packed.json").open() as f:
        hub = json.load(f)
    hub_authors = hub["authors"]
    new_ids: list[str] = list(hub.get("new_ids") or [])
    if not new_ids:
        compact_ids = {r[4] for r in compact["rows"]}
        new_ids = [r[4] for r in hub["packed"] if r[4] not in compact_ids]

    api = index_api(src)

    posts: list[list] = []

    # 1) The 6 newest likes, in liked order (hub packed prefix / new_ids order).
    hub_by_id = {r[4]: r for r in hub["packed"]}
    for pid in new_ids:
        row = hub_by_id[pid]
        # row: [genreIdx, authorIdx, ymd, text, postId, images, extra]
        gi = row[0]
        gname = genres[gi]
        ha = hub_authors[row[1]]
        username, name = ha[0], ha[1]
        info = api.get(pid) or {}
        if info.get("username"):
            username = info["username"]
        if info.get("name"):
            name = info["name"]
        ai = intern_author(authors, author_index, username, name)
        created = info.get("created_at") or ymd_to_iso(row[2])
        text = display_texts.get(pid)
        if not text:
            if info.get("post"):
                text = display_text(info["post"])
            else:
                text = (row[3] or "").strip()
                if len(text) > 800:
                    text = text[:799].rstrip() + "…"
        posts.append([pid, ai, created, gi, text])

    # 2) The 15,633 already classified, already in newest-liked-first order.
    for row in compact["rows"]:
        gi, ai, ymd, short, pid = row[0], row[1], row[2], row[3], row[4]
        username, name = authors[ai][0], authors[ai][1]
        info = api.get(pid) or {}
        # Keep interned author (Canvas source of truth); fill gaps only.
        if not username and info.get("username"):
            authors[ai][0] = info["username"]
            username = info["username"]
        if not name and info.get("name"):
            authors[ai][1] = info["name"]
        created = info.get("created_at") or ymd_to_iso(ymd)
        text = display_texts.get(pid) or short or ""
        posts.append([pid, ai, created, gi, text])

    total = len(posts)
    ids = [p[0] for p in posts]
    if len(set(ids)) != total:
        dups = [i for i in ids if ids.count(i) > 1]
        raise SystemExit(f"duplicate post ids: {dups[:5]}")
    expected = 15639
    if total != expected:
        print(f"warn: record count is {total}, expected {expected}", file=sys.stderr)

    counts = {g: 0 for g in genres}
    for p in posts:
        counts[genres[p[3]]] += 1

    payload = {
        "v": 1,
        "total": total,
        "genres": genres,
        "authors": authors,
        "posts": posts,
        "counts": counts,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    # Stats only — no post ids or texts.
    stats_path = out_path.with_name("stats.json")
    with stats_path.open("w", encoding="utf-8") as f:
        json.dump(
            {
                "total": total,
                "authors": len(authors),
                "counts": counts,
                "new_likes_added": len(new_ids),
                "bytes": out_path.stat().st_size,
            },
            f,
            ensure_ascii=False,
            indent=2,
        )

    print(f"wrote {out_path} ({out_path.stat().st_size} bytes)")
    print(f"records: {total}")
    print(f"authors: {len(authors)}")
    print("genre counts:")
    for g in genres:
        print(f"  {g}: {counts[g]}")
    print(f"new likes prepended: {len(new_ids)}")
    # Do not print ids, usernames, or texts.
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
