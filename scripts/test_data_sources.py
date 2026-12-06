"""Build-time data source config resolution and adapter tests."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_music  # noqa: E402
import build_shelf  # noqa: E402
from paths import require_files, resolve_data_source  # noqa: E402


def _write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")


class SourceResolutionTests(unittest.TestCase):
    def test_precedence_env_over_hugo_toml_over_default(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            toml = Path(tmp) / "hugo.toml"
            toml.write_text('[params.dataSources]\nmusic = "lastfm"\n', encoding="utf-8")

            with patch.dict(os.environ, {}, clear=False):
                os.environ.pop("MUSIC_SOURCE", None)
                self.assertEqual(
                    resolve_data_source(
                        "music",
                        default="listenbrainz",
                        env_var="MUSIC_SOURCE",
                        allowed=("listenbrainz", "lastfm"),
                        hugo_toml=toml,
                    ),
                    "lastfm",
                )

            with patch.dict(os.environ, {"MUSIC_SOURCE": "ListenBrainz"}, clear=False):
                self.assertEqual(
                    resolve_data_source(
                        "music",
                        default="listenbrainz",
                        env_var="MUSIC_SOURCE",
                        allowed=("listenbrainz", "lastfm"),
                        hugo_toml=toml,
                    ),
                    "listenbrainz",
                )

            # Empty env string (e.g. unset GitHub Actions var) falls back to hugo.toml.
            with patch.dict(os.environ, {"MUSIC_SOURCE": "  "}, clear=False):
                self.assertEqual(
                    resolve_data_source(
                        "music",
                        default="listenbrainz",
                        env_var="MUSIC_SOURCE",
                        allowed=("listenbrainz", "lastfm"),
                        hugo_toml=toml,
                    ),
                    "lastfm",
                )

    def test_falls_back_to_default_when_toml_missing_key(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            toml = Path(tmp) / "hugo.toml"
            toml.write_text('title = "demo"\n', encoding="utf-8")
            with patch.dict(os.environ, {"MUSIC_SOURCE": ""}, clear=False):
                self.assertEqual(
                    resolve_data_source(
                        "music",
                        default="listenbrainz",
                        env_var="MUSIC_SOURCE",
                        allowed=("listenbrainz", "lastfm"),
                        hugo_toml=toml,
                    ),
                    "listenbrainz",
                )

    def test_invalid_source_aborts_with_origin(self) -> None:
        with patch.dict(os.environ, {"MUSIC_SOURCE": "spotify"}, clear=False):
            with self.assertRaises(SystemExit) as ctx:
                resolve_data_source(
                    "music",
                    default="listenbrainz",
                    env_var="MUSIC_SOURCE",
                    allowed=("listenbrainz", "lastfm"),
                )
            self.assertIn("MUSIC_SOURCE", str(ctx.exception))
            self.assertIn("spotify", str(ctx.exception))

    def test_require_files_lists_missing_paths(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            present = Path(tmp) / "ok.json"
            missing = Path(tmp) / "nope.json"
            present.write_text("{}", encoding="utf-8")
            with self.assertRaises(SystemExit) as ctx:
                require_files("music (listenbrainz)", present, missing)
            self.assertIn("music (listenbrainz) source missing", str(ctx.exception))
            self.assertIn(str(missing), str(ctx.exception))
            self.assertNotIn(str(present), str(ctx.exception))


class MusicAdapterTests(unittest.TestCase):
    def test_listens_to_scrobbles_filters_and_maps_fields(self) -> None:
        mbid = "608ae5d1-9c15-43d1-9af4-476171e2ba3b"
        rec = "00000000-1111-2222-3333-444444444444"
        rows = build_music.listens_to_scrobbles(
            [
                {
                    "listened_at": 1700000000,
                    "track_metadata": {
                        "track_name": "Song A",
                        "artist_name": "Artist A",
                        "release_name": "Album A",
                        "mbid_mapping": {
                            "caa_release_mbid": mbid,
                            "recording_mbid": rec,
                        },
                    },
                },
                # Skipped: missing track / artist / non-numeric timestamp / bool
                {
                    "listened_at": "1700000000",
                    "track_metadata": {"track_name": "X", "artist_name": "Y"},
                },
                {"listened_at": True, "track_metadata": {"track_name": "X", "artist_name": "Y"}},
                {
                    "listened_at": 1700000001,
                    "track_metadata": {"track_name": "", "artist_name": "Y"},
                },
                {
                    "listened_at": 1700000002,
                    "track_metadata": {"track_name": "X", "artist_name": ""},
                },
            ]
        )
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["name"], "Song A")
        self.assertEqual(row["artist"], {"#text": "Artist A"})
        self.assertEqual(row["album"], {"#text": "Album A"})
        self.assertEqual(row["date"], {"uts": "1700000000"})
        self.assertEqual(
            row["image"],
            [
                {
                    "size": "extralarge",
                    "#text": f"https://coverartarchive.org/release/{mbid}/front-250",
                }
            ],
        )
        self.assertEqual(row["url"], f"https://musicbrainz.org/recording/{rec}")
        self.assertNotIn("loved", row)

    def test_listenbrainz_and_lastfm_loaders(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_json(root / "listenbrainz" / "compat" / "top.json", {"schema": 2, "user": "u1"})
            _write_json(root / "listenbrainz" / "compat" / "loved.json", {"schema": 2, "items": []})
            _write_json(root / "listenbrainz" / "listens.json", {"schema": 2, "items": []})
            lb = build_music.MUSIC_LOADERS["listenbrainz"](root)
            self.assertEqual(lb.user, "u1")

            _write_json(
                root / "lastfm" / "scrobbles.json", {"schema": 2, "user": "u2", "items": []}
            )
            _write_json(root / "lastfm" / "top.json", {"schema": 2, "albums": {}, "tracks": {}})
            lf = build_music.MUSIC_LOADERS["lastfm"](root)
            self.assertEqual(lf.user, "u2")


class RecentListenLinkTests(unittest.TestCase):
    """最近在听 title-link fallback: same artist+title key as cover history."""

    REC_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    REC_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"

    def _listen(self, artist, track, album="", recording="", caa=""):
        mapping = {}
        if recording:
            mapping["recording_mbid"] = recording
        if caa:
            mapping["caa_release_mbid"] = caa
        return {
            "listened_at": 1700000000,
            "track_metadata": {
                "artist_name": artist,
                "track_name": track,
                "release_name": album,
                "mbid_mapping": mapping,
            },
        }

    def test_row_mapping_still_preferred(self) -> None:
        history = {
            build_music.track_key("Artist", "Song"): [("Album", self.REC_A)],
        }
        url = build_music.resolve_recording_url(
            "Artist",
            "Song",
            "Album",
            f"https://musicbrainz.org/recording/{self.REC_B}",
            history,
        )
        self.assertEqual(url, f"https://musicbrainz.org/recording/{self.REC_B}")

    def test_unique_history_recording_is_reused(self) -> None:
        history = {
            build_music.track_key("Artist", "Song"): [("Album", self.REC_A), ("Album", self.REC_A)],
        }
        url = build_music.resolve_recording_url("Artist", "Song", "Album", "", history)
        self.assertEqual(url, f"https://musicbrainz.org/recording/{self.REC_A}")

    def test_album_mismatch_does_not_borrow_recording(self) -> None:
        history = {
            build_music.track_key("Artist", "Song"): [("Other Album", self.REC_A)],
        }
        url = build_music.resolve_recording_url("Artist", "Song", "This Album", "", history)
        self.assertEqual(url, "")
        self.assertNotIn(self.REC_A, url)
        cover = build_music.pick_cover("", "")
        self.assertEqual(cover, build_music.proxy_cover(build_music.NO_MUSIC_ART))

    def test_ambiguous_history_mbids_leave_title_unlinked(self) -> None:
        history = {
            build_music.track_key("Artist", "Song"): [
                ("Album", self.REC_A),
                ("Album", self.REC_B),
            ],
        }
        url = build_music.resolve_recording_url("Artist", "Song", "Album", "", history)
        self.assertEqual(url, "")
        cover = build_music.pick_cover("", "")
        self.assertEqual(cover, build_music.proxy_cover(build_music.NO_MUSIC_ART))

    def test_title_only_does_not_match_another_artist(self) -> None:
        history = {
            build_music.track_key("Other Artist", "Song"): [("Album", self.REC_A)],
        }
        url = build_music.resolve_recording_url("Artist", "Song", "Album", "", history)
        self.assertEqual(url, "")
        self.assertNotIn(self.REC_A, url)

    def test_does_not_strip_feat_or_parentheses_for_match(self) -> None:
        history = {
            build_music.track_key("Artist", "Song"): [("Album", self.REC_A)],
        }
        url = build_music.resolve_recording_url(
            "Artist", "Song (feat. Friend)", "Album", "", history
        )
        self.assertEqual(url, "")
        self.assertNotIn(self.REC_A, url)

    def test_empty_albums_still_allow_unique_history(self) -> None:
        history = {
            build_music.track_key("Artist", "Song"): [("", self.REC_A)],
        }
        url = build_music.resolve_recording_url("Artist", "Song", "", "", history)
        self.assertEqual(url, f"https://musicbrainz.org/recording/{self.REC_A}")

    def test_no_row_mapping_and_empty_history_leaves_title_unlinked(self) -> None:
        """无行内 recording_mbid、历史也无可借 mapping：标题不加链接，封面走占位图。"""
        url = build_music.resolve_recording_url(
            "Lonely Artist", "Lonely Song", "Some Album", "", {}
        )
        self.assertEqual(url, "")
        cover = build_music.pick_cover("", "")
        self.assertEqual(cover, build_music.proxy_cover(build_music.NO_MUSIC_ART))
        self.assertIn("4128a6eb29f94943c9d206c08e625904", cover)

    def test_lb_history_indexes_share_track_key_with_covers(self) -> None:
        caa = "608ae5d1-9c15-43d1-9af4-476171e2ba3b"
        listens = [
            self._listen("Artist", "Song", "Album", recording=self.REC_A, caa=caa),
            self._listen("Artist", "Other", "Album", recording=self.REC_B),
        ]
        tracks, albums, recordings = build_music.lb_history_indexes(listens)
        key = build_music.track_key("Artist", "Song")
        self.assertIn(key, tracks)
        self.assertEqual(recordings[key], [("Album", self.REC_A)])
        # Cover index stays artist+title; chart album index stays artist+album.
        self.assertIn(build_music.track_key("Artist", "Album"), albums)



class ChartDisplayMergeTests(unittest.TestCase):
    """排行榜展示合并：同艺人+歌名/专辑，按 mbid 收紧合并。"""

    REC_A = "20919a48-4ad5-409c-b639-8db7ca9f9e7a"
    REC_B = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    RG_A = "c50b180a-12c9-3153-8ba5-eac6a6537d6f"
    RG_B = "9b2adff1-c06f-3250-9f99-7fd2598c1d32"

    def _row(self, artist, name, playcount, mbid="", url="", cover=""):
        image = []
        if cover:
            image = [{"#text": cover, "size": "extralarge"}]
        if not url and mbid:
            # tracks use /recording/, albums use /release-group/; tests pass url when needed.
            url = f"https://musicbrainz.org/recording/{mbid}"
        return {
            "@attr": {"rank": "1"},
            "artist": {"mbid": "", "name": artist, "url": ""},
            "image": image,
            "mbid": mbid,
            "name": name,
            "playcount": str(playcount),
            "url": url,
        }

    def test_merge_mbid_with_empty_prefers_identified_row(self) -> None:
        cover = "https://coverartarchive.org/release/f36a31b8-6edc-4383-a9a8-21add645d6b1/front-250"
        identified = self._row(
            "Coldplay",
            "Fix You",
            1,
            mbid=self.REC_A,
            url=f"https://musicbrainz.org/recording/{self.REC_A}",
            cover=cover,
        )
        bare = self._row("Coldplay", "Fix You", 1)
        merged = build_music.merge_chart_rows([identified, bare])
        self.assertEqual(len(merged), 1)
        row = merged[0]
        self.assertEqual(build_music.playcount_of(row), 2)
        self.assertEqual(build_music.chart_row_mbid(row), self.REC_A)
        self.assertEqual(row["url"], f"https://musicbrainz.org/recording/{self.REC_A}")
        self.assertEqual(build_music.image_of(row.get("image")), cover)

    def test_merge_two_empty_mbid_rows(self) -> None:
        a = self._row("陈粒", "果实", 1)
        b = self._row("陈粒", "果实", 1)
        merged = build_music.merge_chart_rows([a, b])
        self.assertEqual(len(merged), 1)
        self.assertEqual(build_music.playcount_of(merged[0]), 2)
        self.assertEqual(build_music.chart_row_mbid(merged[0]), "")
        self.assertEqual(merged[0]["url"], "")

    def test_different_recording_mbids_do_not_merge(self) -> None:
        a = self._row("Coldplay", "Fix You", 3, mbid=self.REC_A)
        b = self._row("Coldplay", "Fix You", 2, mbid=self.REC_B)
        merged = build_music.merge_chart_rows([a, b])
        self.assertEqual(len(merged), 2)
        mbids = {build_music.chart_row_mbid(row) for row in merged}
        self.assertEqual(mbids, {self.REC_A, self.REC_B})
        counts = {build_music.chart_row_mbid(row): build_music.playcount_of(row) for row in merged}
        self.assertEqual(counts[self.REC_A], 3)
        self.assertEqual(counts[self.REC_B], 2)

    def test_same_title_different_artist_do_not_merge(self) -> None:
        a = self._row("Coldplay", "Fix You", 1, mbid=self.REC_A)
        b = self._row("Other Band", "Fix You", 1)
        merged = build_music.merge_chart_rows([a, b])
        self.assertEqual(len(merged), 2)

    def test_feat_or_paren_literal_difference_does_not_merge(self) -> None:
        a = self._row("Artist", "Song (feat. Friend)", 1, mbid=self.REC_A)
        b = self._row("Artist", "Song", 1)
        c = self._row("Artist", "Song [Live]", 1)
        merged = build_music.merge_chart_rows([a, b, c])
        self.assertEqual(len(merged), 3)
        titles = {row["name"] for row in merged}
        self.assertEqual(titles, {"Song (feat. Friend)", "Song", "Song [Live]"})

    def test_album_merge_and_different_release_groups_stay_split(self) -> None:
        cover = "https://coverartarchive.org/release/f36a31b8-6edc-4383-a9a8-21add645d6b1/front-250"
        identified = self._row(
            "Coldplay",
            "X&Y",
            1,
            mbid=self.RG_A,
            url=f"https://musicbrainz.org/release-group/{self.RG_A}",
            cover=cover,
        )
        bare = self._row("Coldplay", "X&Y", 1)
        merged = build_music.merge_chart_rows([identified, bare])
        self.assertEqual(len(merged), 1)
        self.assertEqual(build_music.playcount_of(merged[0]), 2)
        self.assertEqual(build_music.chart_row_mbid(merged[0]), self.RG_A)
        self.assertEqual(
            merged[0]["url"], f"https://musicbrainz.org/release-group/{self.RG_A}"
        )

        # Same artist+album name but two release-group ids: keep both.
        left = self._row(
            "孫燕姿",
            "My Story,Your Song 经典全记录",
            48,
            mbid=self.RG_A,
            url=f"https://musicbrainz.org/release-group/{self.RG_A}",
        )
        right = self._row(
            "孫燕姿",
            "My Story,Your Song 经典全记录",
            27,
            mbid=self.RG_B,
            url=f"https://musicbrainz.org/release-group/{self.RG_B}",
        )
        split = build_music.merge_chart_rows([left, right])
        self.assertEqual(len(split), 2)
        self.assertEqual(
            {build_music.chart_row_mbid(row) for row in split}, {self.RG_A, self.RG_B}
        )

    def test_ambiguous_mbids_do_not_absorb_empty_row(self) -> None:
        """同键已有两个不同 mbid 时，无编号行不猜归属，单独成组。"""
        a = self._row("Coldplay", "Fix You", 1, mbid=self.REC_A)
        b = self._row("Coldplay", "Fix You", 1, mbid=self.REC_B)
        empty = self._row("Coldplay", "Fix You", 1)
        merged = build_music.merge_chart_rows([a, b, empty])
        self.assertEqual(len(merged), 3)
        mbids = {build_music.chart_row_mbid(row) for row in merged}
        self.assertEqual(mbids, {self.REC_A, self.REC_B, ""})



class ShelfAdapterTests(unittest.TestCase):
    def test_normalize_neodb_url(self) -> None:
        self.assertEqual(
            build_shelf._normalize_neodb_url("/book/abc"),
            "https://neodb.social/book/abc",
        )
        self.assertEqual(
            build_shelf._normalize_neodb_url("https://example.com/x"),
            "https://example.com/x",
        )
        self.assertEqual(build_shelf._normalize_neodb_url("javascript:alert(1)"), "")
        self.assertEqual(build_shelf._normalize_neodb_url(""), "")


if __name__ == "__main__":
    unittest.main()
