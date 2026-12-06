#!/usr/bin/env python3
"""Build the music page data: recent listens plus top albums / tracks per period.

Output:
  data/music.json            - page data read by Hugo
  static/data/music/*.json   - lazy shards (see emit_page_shards.emit_music)

Source selection (priority: env `MUSIC_SOURCE` > hugo.toml `[params.dataSources].music` > default):

- `listenbrainz` (default): `data/listenbrainz/compat/{top,loved}.json` plus
  `data/listenbrainz/listens.json` converted via `listens_to_scrobbles()`.
- `lastfm`: `data/lastfm/{scrobbles,top,loved}.json` (with optional CAA artwork
  fallback from `data/listenbrainz/listens.json`).

To add another source in the future, register a loader in `MUSIC_LOADERS` that
returns a `MusicRaw` bundle; downstream formatting and page output stay unchanged.

Artwork (all sources):

1. `image` on the listen / album row (Fastly or CAA)
2. else Cover Art Archive via ListenBrainz `caa_release_mbid`
3. else the shared no-art placeholder

Recent-listen title links:

1. this row's `recording_mbid` (MusicBrainz recording page)
2. else a unique historical `recording_mbid` under the same artist+title key
   (skip a history row when both sides have an album and they differ; if the
   same key maps to multiple distinct recording MBIDs, do not guess)
3. else leave the title unlinked (empty url); do not invent a search page or a
   guessed recording URL

Cover and link history share `track_key(artist, title)`; matching does not
strip feat./parentheses/translations. Inferred links are display-only for this
build and are never written back to life-data.

Top charts (albums / tracks) get a display-only merge before the page rows are
built. Rows share a `track_key(artist, name)` (album charts use artist+album).
Same key with one side missing `mbid` merges into the side that has it (counts
add; url / cover / mbid come from the identified row). Same key with no mbid on
either side also merges. Same key with two different mbids stays split
(recording for tracks, release-group for albums in compat/top.json). This never
rewrites life-data or invents a mapping.

CAA is only used when the row itself has no art. The page lazy-loads covers and
falls back on error, so a failed CAA request does not block the document.
Cover URLs are rewritten to the cache Worker proxy.
"""

from __future__ import annotations

import math
import os
import re
import sys
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from paths import (
    dump_data,
    field_text,
    life_data_root,
    load_archive,
    require_files,
    resolve_data_source,
)

# Periods the top archive reports, most recent first. Only the ones with data are
# emitted, so a page never offers a tab that leads to an empty chart.
PERIODS = (
    ("7day", "近一周"),
    ("1month", "近一个月"),
    ("3month", "近三个月"),
    ("6month", "近半年"),
    ("12month", "近一年"),
    ("overall", "全部时间"),
)
CHARTS = (
    ("albums", "专辑"),
    ("tracks", "歌曲"),
)
# Page timestamps are China Standard Time, not the build machine's zone.
DISPLAY_TZ = timezone(timedelta(hours=8))
PLACEHOLDER = "2a96cbd8b46e442fc41c2b86b821562f"
# Last.fm's own "no artwork" image for music, hotlinked from their CDN.
NO_MUSIC_ART = "https://lastfm-img.freetls.fastly.net/i/u/64s/4128a6eb29f94943c9d206c08e625904.jpg"
CAA_FRONT = "https://coverartarchive.org/release/{mbid}/front-250"
# Cover proxy origin; override with COVER_PROXY_ORIGIN for local testing.
COVER_PROXY_ORIGIN = os.environ.get("COVER_PROXY_ORIGIN", "https://cache.viazure.cc").rstrip("/")
LASTFM_IMG_PREFIX = "https://lastfm-img.freetls.fastly.net/i/u/"
CAA_RELEASE_PREFIX = "https://coverartarchive.org/release/"
RECENT_LIMIT = 10
# Cap the artwork lookup so an unexpected archive cannot blow up the run.
ART_SCAN_LIMIT = 20000


def local_stamp(uts: int) -> tuple[str, str]:
    moment = datetime.fromtimestamp(int(uts), UTC).astimezone(DISPLAY_TZ)
    return moment.strftime("%Y-%m-%d"), moment.strftime("%H:%M")


def image_of(images) -> str:
    """Largest non-placeholder image in a compat `image` array."""
    if not isinstance(images, list):
        return ""
    for size in ("extralarge", "large", "medium", "small"):
        for image in images:
            if isinstance(image, dict) and image.get("size") == size:
                url = field_text(image)
                if url and PLACEHOLDER not in url:
                    return url
    for image in reversed(images):
        url = field_text(image)
        if url and PLACEHOLDER not in url:
            return url
    return ""


def track_key(artist: str, title: str) -> tuple[str, str]:
    return artist.casefold(), title.casefold()


def caa_cover(release_mbid: str) -> str:
    mbid = field_text(release_mbid)
    if not mbid:
        return ""
    return CAA_FRONT.format(mbid=mbid)


def art_indexes(scrobbles: list) -> dict[tuple[str, str], str]:
    """Latest known album art per track, from the converted listen rows.

    The key is (artist, title) because two different artists can share a track
    title. `items` is oldest-first, so later entries overwrite earlier ones and
    the newest art wins.
    """
    tracks: dict[tuple[str, str], str] = {}
    rows = scrobbles[-ART_SCAN_LIMIT:] if len(scrobbles) > ART_SCAN_LIMIT else scrobbles
    for row in rows:
        cover = image_of(row.get("image"))
        if not cover:
            continue
        title = field_text(row.get("name"))
        artist = field_text(row.get("artist"))
        if artist and title:
            tracks[track_key(artist, title)] = cover
    return tracks


def lb_history_indexes(
    listens: list,
) -> tuple[
    dict[tuple[str, str], str],
    dict[tuple[str, str], str],
    dict[tuple[str, str], list[tuple[str, str]]],
]:
    """Shared ListenBrainz history keyed by the same artist+title `track_key`.

    Returns:
      track_covers: CAA front URL per track key (newest within the scan wins)
      album_covers: CAA front URL per artist+album key
      recordings: (album, recording_mbid) candidates per track key for link fallback
    """
    tracks: dict[tuple[str, str], str] = {}
    albums: dict[tuple[str, str], str] = {}
    recordings: dict[tuple[str, str], list[tuple[str, str]]] = {}
    rows = listens[-ART_SCAN_LIMIT:] if len(listens) > ART_SCAN_LIMIT else listens
    for row in rows:
        meta = row.get("track_metadata") or {}
        if not isinstance(meta, dict):
            continue
        mapping = meta.get("mbid_mapping") or {}
        if not isinstance(mapping, dict):
            mapping = {}
        artist = field_text(meta.get("artist_name"))
        track = field_text(meta.get("track_name"))
        album = field_text(meta.get("release_name"))
        cover = caa_cover(mapping.get("caa_release_mbid"))
        recording = field_text(mapping.get("recording_mbid"))
        if cover:
            if artist and track:
                tracks[track_key(artist, track)] = cover
            if artist and album:
                albums[track_key(artist, album)] = cover
        if recording and artist and track:
            recordings.setdefault(track_key(artist, track), []).append((album, recording))
    return tracks, albums, recordings


def lb_art_indexes(listens: list) -> tuple[dict[tuple[str, str], str], dict[tuple[str, str], str]]:
    """Cover Art Archive URLs from ListenBrainz listens (track + album indexes)."""
    tracks, albums, _recordings = lb_history_indexes(listens)
    return tracks, albums


def resolve_recording_url(
    artist: str,
    title: str,
    album: str,
    row_url: str,
    history: dict[tuple[str, str], list[tuple[str, str]]],
) -> str:
    """Title link for a recent listen: row mapping, unique history, or empty.

    History uses the same artist+title key as cover fallback. When both this row
    and a history row have an album and they differ, that history recording is
    not borrowed. Multiple distinct recording MBIDs under the key are treated as
    ambiguous (no link), never "latest wins". Matching does not strip
    feat./parentheses/translations. When nothing unique can be borrowed, return
    an empty url so the title stays plain text.
    """
    if row_url:
        return row_url
    if not artist or not title:
        return ""
    album_cf = album.casefold()
    mbids: set[str] = set()
    for hist_album, recording in history.get(track_key(artist, title), []):
        if not recording:
            continue
        hist_cf = hist_album.casefold()
        if album_cf and hist_cf and album_cf != hist_cf:
            continue
        mbids.add(recording)
    if len(mbids) == 1:
        return f"https://musicbrainz.org/recording/{next(iter(mbids))}"
    return ""


def listens_to_scrobbles(listens: list) -> list[dict]:
    """ListenBrainz listens as scrobble-shaped rows (name / artist / album / date / image / url).

    Rows without a track name, artist name or a numeric `listened_at` are
    skipped. `loved` is left unset: the caller decides it through loved_keys.
    """
    rows: list[dict] = []
    for listen in listens or []:
        if not isinstance(listen, dict):
            continue
        meta = listen.get("track_metadata")
        if not isinstance(meta, dict):
            continue
        listened_at = listen.get("listened_at")
        if isinstance(listened_at, bool) or not isinstance(listened_at, (int, float)):
            continue
        if not math.isfinite(listened_at):
            continue
        track = field_text(meta.get("track_name"))
        artist = field_text(meta.get("artist_name"))
        if not track or not artist:
            continue
        mapping = meta.get("mbid_mapping")
        if not isinstance(mapping, dict):
            mapping = {}
        cover = caa_cover(mapping.get("caa_release_mbid"))
        recording = field_text(mapping.get("recording_mbid"))
        rows.append(
            {
                "album": {"#text": field_text(meta.get("release_name"))},
                "artist": {"#text": artist},
                "date": {"uts": str(int(listened_at))},
                "image": [{"size": "extralarge", "#text": cover}] if cover else [],
                "name": track,
                "url": f"https://musicbrainz.org/recording/{recording}" if recording else "",
            }
        )
    return rows


def proxy_cover(url: str) -> str:
    """Rewrite Last.fm / CAA hotlinks to the Worker proxy; leave others alone."""
    if not url:
        return url
    if url.startswith(LASTFM_IMG_PREFIX):
        rest = url[len(LASTFM_IMG_PREFIX) :]
        if "/" in rest:
            size, file = rest.split("/", 1)
            # Keep in sync with worker LASTFM_SIZE whitelist.
            if size in {"64s", "300x300"} and re.fullmatch(r"[a-f0-9]+\.(jpg|png|gif)", file, re.I):
                return f"{COVER_PROXY_ORIGIN}/cover/lastfm/{size}/{file}"
        return url
    if url.startswith(CAA_RELEASE_PREFIX):
        rest = url[len(CAA_RELEASE_PREFIX) :]
        match = re.fullmatch(
            r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/front-250",
            rest,
            re.I,
        )
        if match:
            return f"{COVER_PROXY_ORIGIN}/cover/caa/{match.group(1)}/front-250"
        return url
    return url


def pick_cover(*candidates: str) -> str:
    """First usable cover (CAA or Fastly), else the shared no-art placeholder."""
    for url in candidates:
        if url and PLACEHOLDER not in url:
            return proxy_cover(url)
    return proxy_cover(NO_MUSIC_ART)


def playcount_of(row: dict) -> int:
    return int(row.get("playcount") or 0)


def chart_row_mbid(row: dict) -> str:
    """Identity for a compat top row: recording (tracks) or release-group (albums)."""
    return field_text(row.get("mbid"))


def _chart_row_richer(a: dict, b: dict) -> dict:
    """Prefer the row that carries an mbid, else the one with a url / cover."""
    a_mbid = chart_row_mbid(a)
    b_mbid = chart_row_mbid(b)
    if a_mbid and not b_mbid:
        return a
    if b_mbid and not a_mbid:
        return b
    a_url = field_text(a.get("url"))
    b_url = field_text(b.get("url"))
    if a_url and not b_url:
        return a
    if b_url and not a_url:
        return b
    if image_of(a.get("image")) and not image_of(b.get("image")):
        return a
    if image_of(b.get("image")) and not image_of(a.get("image")):
        return b
    return a


def _merge_two_chart_rows(base: dict, extra: dict) -> dict:
    """Copy display fields from the richer row; sum playcounts."""
    preferred = _chart_row_richer(base, extra)
    other = extra if preferred is base else base
    merged = dict(preferred)
    merged["playcount"] = playcount_of(preferred) + playcount_of(other)
    # Keep string playcount when the source used strings (compat top.json).
    if isinstance(preferred.get("playcount"), str) or isinstance(other.get("playcount"), str):
        merged["playcount"] = str(merged["playcount"])
    return merged


def merge_chart_rows(rows: list) -> list:
    """Display-only merge of compat top rows that share artist+title/album.

    Does not strip feat./parentheses. Does not invent mbids. Within one key:
    - one mbid + empties → merge empties into that mbid row
    - only empties → merge together
    - several distinct mbids → keep each mbid row; leave empties as their own
      merged group (do not guess which recording / release-group they belong to)
    """
    if not rows:
        return []

    # Preserve first-seen order of each (key, identity) bucket.
    order: list[tuple[tuple[str, str], str]] = []
    buckets: dict[tuple[tuple[str, str], str], dict] = {}
    # Empties held aside per artist+name key until we know how many mbids exist.
    empties: dict[tuple[str, str], list[dict]] = {}
    mbid_keys: dict[tuple[str, str], set[str]] = {}

    for row in rows:
        if not isinstance(row, dict):
            continue
        artist = field_text(row.get("artist"))
        title = field_text(row.get("name"))
        if not artist or not title:
            continue
        key = track_key(artist, title)
        mbid = chart_row_mbid(row)
        if not mbid:
            empties.setdefault(key, []).append(row)
            continue
        bucket_id = (key, mbid)
        mbid_keys.setdefault(key, set()).add(mbid)
        if bucket_id not in buckets:
            buckets[bucket_id] = dict(row)
            order.append(bucket_id)
        else:
            buckets[bucket_id] = _merge_two_chart_rows(buckets[bucket_id], row)

    for key, empty_rows in empties.items():
        distinct = mbid_keys.get(key) or set()
        if len(distinct) == 1:
            only = next(iter(distinct))
            bucket_id = (key, only)
            for empty in empty_rows:
                buckets[bucket_id] = _merge_two_chart_rows(buckets[bucket_id], empty)
            continue
        # Zero or several mbids: merge empties with each other, keep separate.
        bucket_id = (key, "")
        for empty in empty_rows:
            if bucket_id not in buckets:
                buckets[bucket_id] = dict(empty)
                order.append(bucket_id)
            else:
                buckets[bucket_id] = _merge_two_chart_rows(buckets[bucket_id], empty)

    merged = [buckets[item] for item in order if item in buckets]
    # Playcounts changed; keep the board ordered like a chart.
    merged.sort(key=playcount_of, reverse=True)
    return merged


def loved_keys(items) -> set[tuple[str, str]]:
    """(artist, title) pairs from the loved-tracks archive."""
    keys: set[tuple[str, str]] = set()
    for row in items or []:
        artist = field_text(row.get("artist"))
        title = field_text(row.get("name"))
        if artist and title:
            keys.add(track_key(artist, title))
    return keys


def is_loved(artist: str, title: str, keys: set[tuple[str, str]], scrobble_flag=None) -> bool:
    if artist and title and track_key(artist, title) in keys:
        return True
    return str(scrobble_flag) in ("1", "true", "True")


def bar_percent(value: int, top: int) -> int:
    """Log scale: all-time counts span 114..2778, a linear bar flattens the tail.

    A short period can have a top count of 1, where log10() is zero and cannot
    be divided by, so those rows all get a full bar — within a period where
    everything was played once, that is the honest picture.
    """
    if value <= 0 or top <= 1:
        return 0 if value <= 0 else 100
    share = math.log10(value) / math.log10(top)
    return int(round(min(100.0, max(0.0, share * 100))))


@dataclass(frozen=True)
class MusicRaw:
    """Standard upstream bundle returned by every music source adapter."""

    user: str
    top: dict
    loved_items: list
    scrobble_items: list
    lb_listens: list


def _load_listenbrainz(data_root: Path) -> MusicRaw:
    lb_root = data_root / "listenbrainz"
    top_path = lb_root / "compat" / "top.json"
    loved_path = lb_root / "compat" / "loved.json"
    listens_path = lb_root / "listens.json"
    require_files("music (listenbrainz)", top_path, loved_path, listens_path)

    top = load_archive(top_path)
    loved = load_archive(loved_path)
    listens = load_archive(listens_path).get("items") or []
    return MusicRaw(
        user=top.get("user") or "viazure",
        top=top,
        loved_items=loved.get("items") or [],
        scrobble_items=listens_to_scrobbles(listens),
        lb_listens=listens,
    )


def _load_lastfm(data_root: Path) -> MusicRaw:
    lastfm_root = data_root / "lastfm"
    scrobble_path = lastfm_root / "scrobbles.json"
    top_path = lastfm_root / "top.json"
    loved_path = lastfm_root / "loved.json"
    listens_path = data_root / "listenbrainz" / "listens.json"
    require_files("music (lastfm)", scrobble_path, top_path)

    scrobbles = load_archive(scrobble_path)
    top = load_archive(top_path)
    loved = load_archive(loved_path) if loved_path.exists() else {"items": []}
    listens = load_archive(listens_path).get("items") or [] if listens_path.exists() else []
    return MusicRaw(
        user=top.get("user") or scrobbles.get("user") or "viazure",
        top=top,
        loved_items=loved.get("items") or [],
        scrobble_items=scrobbles.get("items") or [],
        lb_listens=listens,
    )


DEFAULT_SOURCE = "listenbrainz"
MUSIC_LOADERS: dict[str, Callable[[Path], MusicRaw]] = {
    "listenbrainz": _load_listenbrainz,
    "lastfm": _load_lastfm,
}


def main() -> None:
    source = resolve_data_source(
        "music",
        default=DEFAULT_SOURCE,
        env_var="MUSIC_SOURCE",
        allowed=MUSIC_LOADERS,
    )
    raw = MUSIC_LOADERS[source](life_data_root() / "data")
    top = raw.top
    items = raw.scrobble_items
    hearts = loved_keys(raw.loved_items)
    track_art = art_indexes(items)
    lb_tracks, lb_albums, lb_recordings = lb_history_indexes(raw.lb_listens)

    stamped = []
    for row in items:
        uts = (row.get("date") or {}).get("uts")
        if uts in (None, ""):
            continue
        stamped.append((int(uts), row))
    stamped.sort(key=lambda item: item[0], reverse=True)

    # Collapse consecutive identical (artist, track) runs, keep the newest stamp,
    # and scan further so the panel still has RECENT_LIMIT rows.
    recent = []
    last_key: tuple[str, str] | None = None
    for uts, row in stamped:
        artist = field_text(row.get("artist"))
        track = field_text(row.get("name"))
        key = track_key(artist, track)
        if key == last_key and recent:
            recent[-1]["plays"] = int(recent[-1].get("plays") or 1) + 1
            continue
        if len(recent) >= RECENT_LIMIT:
            break
        last_key = key
        day, clock = local_stamp(uts)
        album = field_text(row.get("album"))
        entry = {
            "album": album,
            "artist": artist,
            "date": day,
            "image": pick_cover(image_of(row.get("image")), lb_tracks.get(key, "")),
            "loved": is_loved(artist, track, hearts, row.get("loved")),
            "time": clock,
            "track": track,
            "url": resolve_recording_url(
                artist, track, album, field_text(row.get("url")), lb_recordings
            ),
        }
        recent.append(entry)

    # One board set per period, so the page can switch between them. Charts are
    # albums and tracks only: the source has no artist
    # artwork, and a leaderboard without pictures next to two with them reads as
    # broken rather than plain.
    periods = []
    for key, label in PERIODS:
        boards = []
        for kind, board_label in CHARTS:
            # Merge same artist+title/album display rows (mbid vs empty) first,
            # then cap; life-data already sends ≤50 but merge can free slots.
            batch = merge_chart_rows((top.get(kind) or {}).get(key) or [])[:50]
            rows = []
            for row in batch:
                title = field_text(row.get("name"))
                artist = field_text(row.get("artist"))
                name_key = track_key(artist, title)
                if kind == "albums":
                    cover = pick_cover(
                        image_of(row.get("image")),
                        lb_albums.get(name_key, ""),
                    )
                else:
                    cover = pick_cover(
                        track_art.get(name_key, ""),
                        lb_tracks.get(name_key, ""),
                    )
                entry = {
                    "artist": artist,
                    "cover": cover,
                    "playcount": playcount_of(row),
                    "title": title,
                    "url": field_text(row.get("url")),
                }
                # Hearts are track-level; albums stay unmarked.
                if kind == "tracks":
                    entry["loved"] = is_loved(artist, title, hearts)
                rows.append(entry)
            if not rows:
                continue
            top_count = max((row["playcount"] for row in rows), default=0)
            for row in rows:
                row["share"] = bar_percent(row["playcount"], top_count)
            boards.append({"id": kind, "items": rows, "label": board_label})
        if boards:
            periods.append({"boards": boards, "id": key, "label": label})

    dump_data(
        "music.json",
        {
            "periods": periods,
            "recent": recent,
            "scrobbled_to": recent[0]["date"] if recent else "",
            "user": raw.user,
        },
    )
    from emit_page_shards import emit_music

    emit_music()


if __name__ == "__main__":
    main()
