"""足迹清单与分片的回归测试。直接运行：python scripts/test_footprints.py"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_footprints import (  # noqa: E402
    FootprintsError,
    build_shards,
    load_dataset,
    run,
)

# 测试用样例：与仓库里的示例数据同形，但每个用例会按需改一处。
META = {
    "schema": 1,
    "crs": "WGS84",
    "updated": "2026-11-17",
}
ADMIN_CODES = {
    "schema": 1,
    "countries": [{"code": "CN", "name": "中国"}, {"code": "JP", "name": "日本"}],
    "provinces": [
        {"code": "CN-42", "name": "湖北省", "country": "CN"},
        {"code": "CN-51", "name": "四川省", "country": "CN"},
    ],
}
PLACE = {
    "id": "place_demo_park",
    "name": "示例公园",
    "region": "示例市",
    "admin": {"country": "CN", "province": "CN-42"},
    "public_location": {"lat": 1.0, "lng": 1.0, "crs": "WGS84", "granularity": "district"},
}
PLACE_COUNTRY_ONLY = {
    "id": "place_demo_town",
    "name": "示例小镇",
    "admin": {"country": "JP"},
    "public_location": None,
}
VISIT_DAY = {
    "id": "visit_demo_day",
    "place_id": "place_demo_park",
    "when": {"precision": "day", "start": "2024-04-06", "end": "2024-04-08", "tz": "+08:00"},
}
VISIT_UNKNOWN = {
    "id": "visit_demo_unknown",
    "place_id": "place_demo_park",
    "when": {"precision": "unknown"},
}
PHOTO = {
    "id": "photo_demo_day",
    "asset": "https://webpimg.viazure.cc/footprints/demo.webp",
    "caption": "示例照片",
    "visit_id": "visit_demo_day",
}
LINK = {
    "article_ref": "posts/life/demo",
    "fragment": "示例小节",
    "place_ids": ["place_demo_park"],
    "visit_ids": ["visit_demo_day"],
    "photo_ids": ["photo_demo_day"],
}
ARTICLE = """---
title: 示例文章
---

## 示例小节

正文。
"""


def _write(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def make_repo(base: Path) -> Path:
    """造一个最小的「仓库」：只有 data/footprints 与一篇文章。"""
    repo = base / "repo"
    data = repo / "data" / "footprints"
    _write(data / "meta.json", META)
    _write(data / "admin-codes.json", ADMIN_CODES)
    _write(
        data / "places.json", {"schema": 1, "crs": "WGS84", "places": [PLACE, PLACE_COUNTRY_ONLY]}
    )
    _write(
        data / "visits.json",
        {"schema": 1, "visits": [VISIT_DAY, VISIT_UNKNOWN]},
    )
    _write(data / "photos.json", {"schema": 1, "photos": [PHOTO]})
    _write(data / "article-links.json", {"schema": 1, "links": [LINK]})
    article = repo / "content" / "zh" / "posts" / "life" / "demo.md"
    article.parent.mkdir(parents=True, exist_ok=True)
    article.write_text(ARTICLE, encoding="utf-8")
    return repo


def edit_json(repo: Path, name: str, mutate) -> None:
    path = repo / "data" / "footprints" / name
    obj = json.loads(path.read_text(encoding="utf-8"))
    mutate(obj)
    _write(path, obj)


class FootprintsTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        self.repo = make_repo(self.base)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    # ------------------------------------------------------------ 辅助断言

    def load(self):
        return load_dataset(self.repo)

    def assert_rejected(self, needle: str) -> None:
        with self.assertRaises(FootprintsError) as ctx:
            self.load()
        joined = "\n".join(ctx.exception.errors)
        self.assertIn(needle, joined)

    # ------------------------------------------------------------ 基线

    def test_baseline_dataset_is_valid(self):
        ds = self.load()
        self.assertEqual(len(ds.places), 2)
        self.assertEqual(ds.visit_years["visit_demo_day"], frozenset({2024}))
        self.assertEqual(ds.visit_years["visit_demo_unknown"], frozenset())

    def test_repo_sample_data_is_valid(self):
        # 仓库里的示例清单也必须过校验，避免示例自身坏掉。
        ds = load_dataset(ROOT)
        self.assertTrue(ds.places)

    # ------------------------------------------------------------ 重复 ID

    def test_duplicate_id_across_kinds(self):
        def dup(obj):
            obj["visits"].append(dict(VISIT_DAY))  # 同 id 再出现一次

        edit_json(self.repo, "visits.json", dup)
        self.assert_rejected("重复")

    def test_photo_cannot_borrow_a_place_id(self):
        def clash(obj):
            obj["photos"].append(
                {
                    "id": "place_demo_park",  # 借用地点 id
                    "asset": "https://webpimg.viazure.cc/footprints/x.webp",
                    "visit_id": "visit_demo_day",
                }
            )

        edit_json(self.repo, "photos.json", clash)
        self.assert_rejected("photo_lower_snake")

    def test_duplicate_place_id_is_rejected(self):
        def dup(obj):
            obj["places"][1]["id"] = "place_demo_park"

        edit_json(self.repo, "places.json", dup)
        self.assert_rejected("重复")

    def test_id_shape_is_enforced(self):
        def bad_id(obj):
            obj["places"][0]["id"] = "Place-Demo-Park"

        edit_json(self.repo, "places.json", bad_id)
        self.assert_rejected("place_lower_snake")

    # ------------------------------------------------------------ 断外键

    def test_visit_points_to_missing_place(self):
        def orphan(obj):
            obj["visits"][0]["place_id"] = "place_nope"

        edit_json(self.repo, "visits.json", orphan)
        self.assert_rejected("没有对应地点")

    def test_photo_points_to_missing_visit(self):
        def orphan(obj):
            obj["photos"][0]["visit_id"] = "visit_nope"

        edit_json(self.repo, "photos.json", orphan)
        self.assert_rejected("没有对应到访")

    def test_photo_place_must_match_its_visit(self):
        def mismatch(obj):
            obj["photos"][0]["place_id"] = "place_demo_town"

        edit_json(self.repo, "photos.json", mismatch)
        self.assert_rejected("不一致")

    def test_link_points_to_missing_place(self):
        def orphan(obj):
            obj["links"][0]["place_ids"] = ["place_nope"]

        edit_json(self.repo, "article-links.json", orphan)
        self.assert_rejected("没有对应地点")

    def test_link_photo_must_belong_to_listed_place(self):
        def wrong(obj):
            obj["links"][0]["place_ids"] = ["place_demo_town"]

        edit_json(self.repo, "article-links.json", wrong)
        self.assert_rejected("不在 place_ids 内")

    # ------------------------------------------------------------ 精度

    def test_unknown_precision_is_accepted(self):
        ds = self.load()
        self.assertEqual(ds.visit_by_id["visit_demo_unknown"]["when"]["precision"], "unknown")

    def test_unknown_precision_rejects_dates(self):
        def with_dates(obj):
            obj["visits"][1]["when"]["start"] = "2024"

        edit_json(self.repo, "visits.json", with_dates)
        self.assert_rejected("precision=unknown 时不得填写日期")

    def test_datetime_alias_is_rejected(self):
        def alias(obj):
            obj["visits"][0]["when"] = {"precision": "datetime", "start": "2024-04-06T09:30"}

        edit_json(self.repo, "visits.json", alias)
        self.assert_rejected("precision")

    def test_precision_format_must_match(self):
        # 只到月就不能伪装成日：不补 -01，也不接受 -01。
        def padded(obj):
            obj["visits"][0]["when"] = {"precision": "month", "start": "2024-04-01"}

        edit_json(self.repo, "visits.json", padded)
        self.assert_rejected("与 precision=month 的格式不符")

    def test_year_precision_rejects_zero_padding(self):
        def padded(obj):
            obj["visits"][0]["when"] = {"precision": "year", "start": "2024-01"}

        edit_json(self.repo, "visits.json", padded)
        self.assert_rejected("与 precision=year 的格式不符")

    def test_end_before_start_is_rejected(self):
        def backwards(obj):
            obj["visits"][0]["when"] = {
                "precision": "day",
                "start": "2024-04-08",
                "end": "2024-04-06",
            }

        edit_json(self.repo, "visits.json", backwards)
        self.assert_rejected("不得早于 start")

    def test_impossible_calendar_date_is_rejected(self):
        def bad_day(obj):
            obj["visits"][0]["when"] = {"precision": "day", "start": "2024-02-31"}

        edit_json(self.repo, "visits.json", bad_day)
        self.assert_rejected("不是合法日期")

    def test_missing_precision_is_rejected(self):
        def missing(obj):
            obj["visits"][0]["when"] = {"start": "2024"}

        edit_json(self.repo, "visits.json", missing)
        self.assert_rejected("precision")

    # ------------------------------------------------------------ admin

    def test_province_is_optional_for_country_only_place(self):
        ds = self.load()
        town = ds.place_by_id["place_demo_town"]
        self.assertEqual(town["admin"], {"country": "JP"})

    def test_province_must_exist_in_codes(self):
        def unknown_province(obj):
            obj["places"][0]["admin"]["province"] = "CN-99"

        edit_json(self.repo, "places.json", unknown_province)
        self.assert_rejected("不在 admin-codes.json 内")

    def test_province_must_belong_to_country(self):
        def wrong_country(obj):
            obj["places"][0]["admin"] = {"country": "JP", "province": "CN-42"}

        edit_json(self.repo, "places.json", wrong_country)
        self.assert_rejected("不属于 JP")

    def test_country_must_be_in_codes(self):
        def unknown_country(obj):
            obj["places"][1]["admin"] = {"country": "ZZ"}

        edit_json(self.repo, "places.json", unknown_country)
        self.assert_rejected("不在 admin-codes.json 内")

    def test_admin_must_be_nested_object(self):
        def flat(obj):
            obj["places"][0]["admin"] = "CN-42"

        edit_json(self.repo, "places.json", flat)
        self.assert_rejected("必须是对象")

    # ------------------------------------------------------------ article_ref

    def test_article_ref_with_leading_slash_is_rejected(self):
        def slash(obj):
            obj["links"][0]["article_ref"] = "/posts/life/demo"

        edit_json(self.repo, "article-links.json", slash)
        self.assert_rejected("内容路径")

    def test_article_ref_with_content_prefix_is_rejected(self):
        def prefixed(obj):
            obj["links"][0]["article_ref"] = "content/zh/posts/life/demo"

        edit_json(self.repo, "article-links.json", prefixed)
        self.assert_rejected("不要写 content/zh/ 前缀")

    def test_article_ref_with_md_suffix_is_rejected(self):
        def suffixed(obj):
            obj["links"][0]["article_ref"] = "posts/life/demo.md"

        edit_json(self.repo, "article-links.json", suffixed)
        self.assert_rejected("内容路径")

    def test_article_ref_must_resolve_to_a_file(self):
        def missing(obj):
            obj["links"][0]["article_ref"] = "posts/life/not-there"

        edit_json(self.repo, "article-links.json", missing)
        self.assert_rejected("找不到 content/zh")

    def test_fragment_must_be_written_by_hand(self):
        def empty(obj):
            obj["links"][0]["fragment"] = ""

        edit_json(self.repo, "article-links.json", empty)
        self.assert_rejected("fragment")

    def test_fragment_with_space_is_rejected(self):
        def spaced(obj):
            obj["links"][0]["fragment"] = "示例 小节"

        edit_json(self.repo, "article-links.json", spaced)
        self.assert_rejected("需转义字符")

    def test_one_place_one_link_per_article(self):
        def twice(obj):
            obj["links"].append(dict(LINK))

        edit_json(self.repo, "article-links.json", twice)
        self.assert_rejected("已")

    def test_link_without_photo_ids_does_not_flag_visit_as_photo(self):
        """缺或空的 photo_ids 不得把上一个 visit id 误报成照片不存在。"""

        def drop_photo_ids(obj):
            del obj["links"][0]["photo_ids"]

        edit_json(self.repo, "article-links.json", drop_photo_ids)
        ds = self.load()
        self.assertIsNone(ds.links[0].get("photo_ids"))
        self.assertEqual(ds.links[0]["visit_ids"], ["visit_demo_day"])

        def empty_photo_ids(obj):
            obj["links"][0]["photo_ids"] = []

        edit_json(self.repo, "article-links.json", empty_photo_ids)
        ds = self.load()
        self.assertEqual(ds.links[0]["photo_ids"], [])

    # ------------------------------------------------------------ 坐标与泄露扫描

    def test_public_location_lat_lng_is_not_a_leak(self):
        # 公开坐标是白名单字段：泄露扫描不得把它当私密坐标。
        ds = self.load()
        loc = ds.place_by_id["place_demo_park"]["public_location"]
        self.assertEqual((loc["lat"], loc["lng"], loc["crs"]), (1.0, 1.0, "WGS84"))

    def test_coordinates_outside_public_location_are_flagged(self):
        def sneak(obj):
            obj["places"][0]["lat"] = 1.0

        edit_json(self.repo, "places.json", sneak)
        self.assert_rejected("只能在 public_location 里出现")

    def test_exif_fields_are_flagged(self):
        def exif(obj):
            obj["photos"][0]["exif"] = {"GPSLatitude": "1/1"}

        edit_json(self.repo, "photos.json", exif)
        self.assert_rejected("EXIF")

    def test_exif_checked_must_not_be_published(self):
        def flag(obj):
            obj["photos"][0]["exif_checked"] = True

        edit_json(self.repo, "photos.json", flag)
        self.assert_rejected("exif_checked")

    def test_private_path_is_flagged(self):
        def local(obj):
            obj["photos"][0]["caption"] = "D:\\Pictures\\2024\\a.webp"

        edit_json(self.repo, "photos.json", local)
        self.assert_rejected("本地路径")

    def test_missing_crs_is_rejected(self):
        def no_crs(obj):
            obj["places"][0]["public_location"].pop("crs")

        edit_json(self.repo, "places.json", no_crs)
        self.assert_rejected("必须显式声明")

    def test_non_wgs84_crs_is_rejected(self):
        def gcj(obj):
            obj["places"][0]["public_location"]["crs"] = "GCJ02"

        edit_json(self.repo, "places.json", gcj)
        self.assert_rejected("只接受 WGS84")

    def test_out_of_range_coordinates_are_rejected(self):
        def out(obj):
            obj["places"][0]["public_location"]["lat"] = 91

        edit_json(self.repo, "places.json", out)
        self.assert_rejected("超出")

    def test_front_matter_coordinates_are_flagged(self):
        article = self.repo / "content" / "zh" / "posts" / "life" / "demo.md"
        article.write_text(
            "---\ntitle: 示例\nlat: 1.0\nlng: 1.0\n---\n\n正文。\n", encoding="utf-8"
        )
        self.assert_rejected("front matter 不得写坐标")

    # ------------------------------------------------------------ 图片资产

    def test_heic_asset_is_rejected(self):
        def heic(obj):
            obj["photos"][0]["asset"] = "https://webpimg.viazure.cc/footprints/demo.HEIC"

        edit_json(self.repo, "photos.json", heic)
        self.assert_rejected("不接受 .heic")

    def test_heif_asset_is_rejected(self):
        def heif(obj):
            obj["photos"][0]["asset"] = "https://webpimg.viazure.cc/footprints/demo.heif"

        edit_json(self.repo, "photos.json", heif)
        self.assert_rejected("不接受 .heif")

    def test_heic_file_in_repo_is_rejected(self):
        stray = self.repo / "static" / "img" / "stray.HEIC"
        stray.parent.mkdir(parents=True, exist_ok=True)
        stray.write_bytes(b"not really a heic")
        self.assert_rejected("仓库里不得出现 HEIC/HEIF")

    def test_asset_host_must_be_whitelisted(self):
        def foreign(obj):
            obj["photos"][0]["asset"] = "https://example.com/a.webp"

        edit_json(self.repo, "photos.json", foreign)
        self.assert_rejected("不在白名单")

    def test_asset_must_be_https(self):
        def insecure(obj):
            obj["photos"][0]["asset"] = "http://webpimg.viazure.cc/a.webp"

        edit_json(self.repo, "photos.json", insecure)
        self.assert_rejected("必须是 https")

    def test_asset_relative_path_is_accepted(self):
        def local(obj):
            obj["photos"][0]["asset"] = "/images/footprints/sample-park-1.jpg"

        edit_json(self.repo, "photos.json", local)
        self.load()

    def test_asset_relative_wrong_prefix_is_rejected(self):
        def bad_prefix(obj):
            obj["photos"][0]["asset"] = "/static/images/footprints/a.jpg"

        edit_json(self.repo, "photos.json", bad_prefix)
        self.assert_rejected("/images/footprints/")

    def test_asset_relative_dotdot_is_rejected(self):
        def traversal(obj):
            obj["photos"][0]["asset"] = "/images/footprints/../secret.jpg"

        edit_json(self.repo, "photos.json", traversal)
        self.assert_rejected("..")

    def test_asset_protocol_relative_is_rejected(self):
        def proto(obj):
            obj["photos"][0]["asset"] = "//evil.example/a.jpg"

        edit_json(self.repo, "photos.json", proto)
        self.assert_rejected("//")

    def test_asset_extension_must_be_public_image(self):
        def gif(obj):
            obj["photos"][0]["asset"] = "https://webpimg.viazure.cc/a.gif"

        edit_json(self.repo, "photos.json", gif)
        self.assert_rejected("扩展名")

    def test_photo_needs_visit_or_place(self):
        def floating(obj):
            obj["photos"][0].pop("visit_id")

        edit_json(self.repo, "photos.json", floating)
        self.assert_rejected("至少要有一个")

    # ------------------------------------------------------------ 实况短视频

    def test_photo_video_https_mp4_is_accepted_and_emitted(self):
        video_url = "https://webpimg.viazure.cc/footprints/demo-live.mp4"

        def add_video(obj):
            obj["photos"][0]["video"] = video_url

        edit_json(self.repo, "photos.json", add_video)
        shards = build_shards(self.load())
        visit_photos = shards["all"]["visits"][0]["photos"]
        self.assertEqual(visit_photos[0].get("video"), video_url)
        year_photos = shards["years"][2024]["places"][0]["photos"]
        self.assertEqual(year_photos[0].get("video"), video_url)

    def test_photo_without_video_omits_video_key_in_shards(self):
        shards = build_shards(self.load())
        visit_photos = shards["all"]["visits"][0]["photos"]
        self.assertNotIn("video", visit_photos[0])

    def test_photo_video_local_sample_mp4_is_accepted(self):
        def local_video(obj):
            obj["photos"][0]["video"] = "/images/footprints/sample-live.mp4"

        edit_json(self.repo, "photos.json", local_video)
        ds = self.load()
        self.assertEqual(ds.photos[0]["video"], "/images/footprints/sample-live.mp4")

    def test_photo_video_rejects_mov_and_pvt(self):
        def mov(obj):
            obj["photos"][0]["video"] = "https://webpimg.viazure.cc/footprints/raw.mov"

        edit_json(self.repo, "photos.json", mov)
        self.assert_rejected("不接受 .mov")

        def pvt(obj):
            obj["photos"][0]["video"] = "https://webpimg.viazure.cc/footprints/raw.pvt"

        edit_json(self.repo, "photos.json", pvt)
        self.assert_rejected("不接受 .pvt")

    def test_photo_video_rejects_foreign_host_and_http(self):
        def foreign(obj):
            obj["photos"][0]["video"] = "https://example.com/a.mp4"

        edit_json(self.repo, "photos.json", foreign)
        self.assert_rejected("不在白名单")

        def insecure(obj):
            obj["photos"][0]["video"] = "http://webpimg.viazure.cc/a.mp4"

        edit_json(self.repo, "photos.json", insecure)
        self.assert_rejected("必须是 https")

    def test_photo_video_rejects_local_private_path(self):
        def local_abs(obj):
            obj["photos"][0]["video"] = "D:\\Videos\\live.mp4"

        edit_json(self.repo, "photos.json", local_abs)
        self.assert_rejected("本地路径")

    # ------------------------------------------------------------ 分片

    def test_shards_put_unknown_year_in_its_own_file(self):
        shards = build_shards(self.load())
        self.assertEqual(shards["index"]["years"], [2024])
        self.assertEqual(shards["index"]["default_year"], 2024)
        self.assertIn("unknown", shards["index"])
        unknown_rows = shards["unknown"]["places"]
        self.assertEqual([row["id"] for row in unknown_rows], ["place_demo_park"])
        self.assertEqual([v["when"]["precision"] for v in unknown_rows[0]["visits"]], ["unknown"])
        # 年份未定的到访不得混进任何 year-YYYY 分片。
        for year, shard in shards["years"].items():
            for row in shard["places"]:
                for visit in row["visits"]:
                    self.assertNotEqual(visit["when"]["precision"], "unknown", year)

    def test_unknown_shard_is_written_even_when_empty(self):
        def drop(obj):
            obj["visits"] = [VISIT_DAY]

        edit_json(self.repo, "visits.json", drop)
        shards = build_shards(self.load())
        self.assertEqual(shards["unknown"]["places"], [])
        self.assertNotIn("unknown", shards["index"])

    def test_same_place_in_one_year_is_one_row(self):
        def second(obj):
            obj["visits"].append(
                {
                    "id": "visit_demo_day_later",
                    "place_id": "place_demo_park",
                    "when": {"precision": "month", "start": "2024-10"},
                }
            )

        edit_json(self.repo, "visits.json", second)
        shard = build_shards(self.load())["years"][2024]
        park_rows = [row for row in shard["places"] if row["id"] == "place_demo_park"]
        self.assertEqual(len(park_rows), 1)
        # 行内到访按最近一次到访倒序。
        self.assertEqual(
            [v["id"] for v in park_rows[0]["visits"]],
            ["visit_demo_day_later", "visit_demo_day"],
        )

    def test_cross_year_visit_appears_in_each_year_with_same_id(self):
        def cross(obj):
            obj["visits"].append(
                {
                    "id": "visit_demo_cross",
                    "place_id": "place_demo_town",
                    "when": {"precision": "month", "start": "2023-11", "end": "2024-02"},
                }
            )

        edit_json(self.repo, "visits.json", cross)
        shards = build_shards(self.load())
        self.assertEqual(shards["index"]["years"], [2024, 2023])
        for year in (2023, 2024):
            ids = [
                visit["id"] for row in shards["years"][year]["places"] for visit in row["visits"]
            ]
            self.assertIn("visit_demo_cross", ids, year)

    def test_lit_collects_admin_codes_per_year(self):
        shards = build_shards(self.load())
        lit = shards["years"][2024]["lit"]
        self.assertEqual([c["code"] for c in lit["countries"]], ["CN"])
        self.assertEqual([(p["code"], p["name"]) for p in lit["provinces"]], [("CN-42", "湖北省")])

    def test_run_writes_shards_and_cleans_stale_years(self):
        out = self.base / "static" / "data" / "footprints"
        out.mkdir(parents=True)
        (out / "year-1999.json").write_text("{}", encoding="utf-8")
        run(self.repo, out)
        names = sorted(p.name for p in out.glob("*.json"))
        self.assertEqual(names, ["all.json", "index.json", "year-2024.json", "year-unknown.json"])

    def test_failed_validation_writes_nothing(self):
        out = self.base / "static" / "data" / "footprints"

        def dup(obj):
            obj["visits"].append(dict(VISIT_DAY))

        edit_json(self.repo, "visits.json", dup)
        with self.assertRaises(FootprintsError):
            run(self.repo, out)
        self.assertFalse(out.exists())

    def test_missing_source_file_is_reported(self):
        (self.repo / "data" / "footprints" / "photos.json").unlink()
        self.assert_rejected("缺少文件")

    def test_missing_entity_array_key_is_reported(self):
        def drop_key(obj):
            obj.pop("visits")

        edit_json(self.repo, "visits.json", drop_key)
        self.assert_rejected("缺字段")

    def test_empty_entity_array_is_allowed(self):
        def clear(obj):
            obj["visits"] = []

        edit_json(self.repo, "visits.json", clear)
        edit_json(self.repo, "photos.json", lambda o: o.update(photos=[]))
        edit_json(self.repo, "article-links.json", lambda o: o.update(links=[]))
        shards = build_shards(self.load())
        self.assertEqual(shards["index"]["years"], [])
        self.assertIsNone(shards["index"]["default_year"])
        self.assertEqual(shards["unknown"]["places"], [])

    # ------------------------------------------------ 页面展示字段（阶段 B）

    def test_visit_label_keeps_real_precision(self):
        # 只到月就写「2024 年 4 月」，不补 -01；精确到时刻才带时间。
        def mutate(obj):
            obj["visits"].append(
                {
                    "id": "visit_demo_month",
                    "place_id": "place_demo_park",
                    "when": {"precision": "month", "start": "2024-04"},
                }
            )
            obj["visits"].append(
                {
                    "id": "visit_demo_minute",
                    "place_id": "place_demo_park",
                    "when": {"precision": "minute", "start": "2024-05-06T07:08"},
                }
            )

        edit_json(self.repo, "visits.json", mutate)
        shard = build_shards(self.load())["years"][2024]
        labels = {}
        for row in shard["places"]:
            for visit in row["visits"]:
                labels[visit["id"]] = visit["label"]
        self.assertEqual(labels["visit_demo_day"], "2024 年 4 月 6 日")
        self.assertEqual(labels["visit_demo_month"], "2024 年 4 月")
        self.assertEqual(labels["visit_demo_minute"], "2024 年 5 月 6 日 07:08")

    def test_unknown_visit_label_is_not_a_guessed_year(self):
        shard = build_shards(self.load())["unknown"]
        label = shard["places"][0]["visits"][0]["label"]
        # 时间不明：不写「年份未定」、也不猜年份；列表末尾用空日期。
        self.assertEqual(label, "")
        all_shard = build_shards(self.load())["all"]
        unknown_rows = [r for r in all_shard["visits"] if r["when"]["precision"] == "unknown"]
        self.assertTrue(unknown_rows)
        self.assertEqual(unknown_rows[0]["date"], "")
        self.assertEqual(all_shard["visits"][-1]["id"], unknown_rows[0]["id"])

    def test_all_shard_is_visit_stream(self):
        shards = build_shards(self.load())
        all_shard = shards["all"]
        ids = [r["id"] for r in all_shard["visits"]]
        self.assertEqual(ids[0], "visit_demo_day")
        self.assertEqual(ids[-1], "visit_demo_unknown")

        # 同一地点两次到访在 all 里是两行；地图 places 仍是一地一钉。
        def second(obj):
            obj["visits"].append(
                {
                    "id": "visit_demo_day_later",
                    "place_id": "place_demo_park",
                    "when": {"precision": "month", "start": "2024-10"},
                }
            )

        edit_json(self.repo, "visits.json", second)
        all2 = build_shards(self.load())["all"]
        park_visits = [r for r in all2["visits"] if r["place_id"] == "place_demo_park"]
        self.assertEqual(len(park_visits), 3)
        park_pins = [p for p in all2["places"] if p["id"] == "place_demo_park"]
        self.assertEqual(len(park_pins), 1)
        self.assertEqual(park_pins[0]["cover_visit_id"], "visit_demo_day")

    def test_cross_day_visit_gets_span(self):
        shard = build_shards(self.load())["years"][2024]
        row = [r for r in shard["places"] if r["id"] == "place_demo_park"][0]
        self.assertEqual(row["visits"][0]["span"], "2024 年 4 月 6 日–8 日")

    def test_row_carries_latest_visit_label(self):
        # 行首「次行」用 visited_at，等于该年最近一次到访的 label。
        shard = build_shards(self.load())["years"][2024]
        for row in shard["places"]:
            self.assertEqual(row["visited_at"], row["visits"][0]["label"], row["id"])

    def test_article_title_is_published_for_rows(self):
        shard = build_shards(self.load())["years"][2024]
        row = [r for r in shard["places"] if r["id"] == "place_demo_park"][0]
        self.assertEqual(row["articles"][0]["title"], "示例文章")

    def test_lit_short_names_drop_admin_suffix(self):
        lit = build_shards(self.load())["years"][2024]["lit"]
        self.assertEqual(lit["short"], ["湖北"])

    def test_index_lists_years_per_place(self):
        shards = build_shards(self.load())
        places = {p["id"]: p for p in shards["index"]["places"]}
        self.assertEqual(places["place_demo_park"]["years"], [2024])
        self.assertTrue(places["place_demo_park"].get("unknown"))
        self.assertNotIn("years", places["place_demo_town"])

    def test_index_year_lit_has_provinces_and_counts(self):
        def second(obj):
            obj["visits"].append(
                {
                    "id": "visit_demo_day_later",
                    "place_id": "place_demo_park",
                    "when": {"precision": "month", "start": "2024-10"},
                }
            )

        edit_json(self.repo, "visits.json", second)
        index = build_shards(self.load())["index"]
        lit = index["year_lit"]["2024"]
        # 省域微亮只认 admin 代码，不给省名短名（页面不排「去过：湖北」这类文字）。
        self.assertEqual([p["code"] for p in lit["provinces"]], ["CN-42"])
        self.assertNotIn("short", lit)
        # 同一地点同年两次到访：到访计数 2，地点计数 1。
        self.assertEqual(lit["visits"], 2)
        self.assertEqual(lit["places"], 1)
        # 只有国家代码的地点也计入地点数，只是没有省级浅底。
        self.assertEqual(index["year_lit"]["2024"]["places"], 1)

    def test_index_year_lit_keys_follow_years(self):
        index = build_shards(self.load())["index"]
        self.assertEqual(sorted(index["year_lit"]), [str(y) for y in index["years"]])

    def test_check_fragments_accepts_handwritten_anchor(self):
        from build_footprints import check_fragments

        public = self.base / "public"
        page = public / "posts" / "life" / "demo" / "index.html"
        page.parent.mkdir(parents=True)
        page.write_text('<h2 id="示例小节">示例小节</h2>', encoding="utf-8")
        self.assertEqual(check_fragments(self.repo, public), [])

    def test_check_fragments_reports_missing_anchor(self):
        from build_footprints import check_fragments

        public = self.base / "public"
        page = public / "posts" / "life" / "demo" / "index.html"
        page.parent.mkdir(parents=True)
        page.write_text('<h2 id="别的小节">别的小节</h2>', encoding="utf-8")
        errors = check_fragments(self.repo, public)
        self.assertEqual(len(errors), 1)
        self.assertIn("示例小节", errors[0])


class RealRepoTest(unittest.TestCase):
    """仓库自带的示例清单必须能生成全部约定分片。"""

    def test_repo_sample_shards(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "footprints"
            shards = run(ROOT, out)
            self.assertTrue((out / "index.json").is_file())
            self.assertTrue((out / "all.json").is_file())
            self.assertGreaterEqual(len(shards["all"]["visits"]), 1)
            for year in shards["index"]["years"]:
                self.assertTrue((out / f"year-{year}.json").is_file(), year)
            unknown = out / "year-unknown.json"
            if unknown.is_file() or "unknown" in shards["index"]:
                self.assertTrue(unknown.is_file())


if __name__ == "__main__":
    # 与 test_lthr_zones.py 一致：直接 python 跑，不引入 pytest。
    unittest.main(verbosity=2)
