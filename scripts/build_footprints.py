#!/usr/bin/env python3
"""校验 data/footprints/ 的公开足迹清单，并生成 static/data/footprints/ 分片。

清单是手维护的真源，不走 life-data。脚本只检查字段、外键、URL 形态与仓库内
HEIC，不下载图片、不解析 EXIF、不做定位；契约见 docs/footprints.md。
"""

from __future__ import annotations

import json
import os
import re
import sys
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

SCHEMA = 1
CRS = "WGS84"
PRECISIONS = ("year", "month", "day", "minute", "unknown")

# 公开图片：R2 域名白名单，或站点根相对路径 /images/footprints/…；HEIC/HEIF 一律不上。
IMAGE_HOSTS = {"webpimg.viazure.cc"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".avif"}
IMAGE_EXTS_LOCAL = {".jpg", ".jpeg", ".png", ".webp"}
IMAGE_EXTS_REJECTED = {".heic", ".heif"}
IMAGE_LOCAL_PREFIX = "/images/footprints/"

# 公开实况短视频：同源/同 CDN（viazure.cc 及子域）或 /images/footprints/ 本地样例；
# 只接受拆好的 MP4（建议 H.264、静音轨），拒绝 HEIC/HEIF/MOV/PVT 原件。
VIDEO_HOSTS = {"webpimg.viazure.cc", "viazure.cc"}
VIDEO_DOMAIN_SUFFIX = ".viazure.cc"
VIDEO_EXTS = {".mp4"}
VIDEO_EXTS_REJECTED = {".heic", ".heif", ".mov", ".pvt"}

ID_PATTERNS = {
    "place": re.compile(r"^place_[a-z0-9_]+$"),
    "visit": re.compile(r"^visit_[a-z0-9_]+$"),
    "photo": re.compile(r"^photo_[a-z0-9_]+$"),
}
COUNTRY_RE = re.compile(r"^[A-Z]{2}$")
PROVINCE_RE = re.compile(r"^[A-Z]{2}-[A-Z0-9]{1,3}$")
# 内容路径：无前导斜杠、无 content/zh/、无 .md；至少两段。
ARTICLE_REF_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*(?:/[a-z0-9][a-z0-9_-]*)+$")
TZ_RE = re.compile(r"^(?:[A-Za-z][A-Za-z0-9_+-]*(?:/[A-Za-z0-9_+-]+)*|[+-]\d{2}:\d{2})$")
FRAGMENT_FORBIDDEN = set(" \t\r\n#?%<>\"'\\")

WHEN_PATTERNS = {
    "year": re.compile(r"^\d{4}$"),
    "month": re.compile(r"^\d{4}-(?:0[1-9]|1[0-2])$"),
    "day": re.compile(r"^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$"),
    "minute": re.compile(
        r"^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d$"
    ),
}

# 泄露扫描：只拦 EXIF/GPS 原结构与私有路径。public_location 的 lat/lng 是白名单字段。
BANNED_KEYS = {
    "exif",
    "exifdata",
    "exif_checked",
    "gps",
    "gpslatitude",
    "gpslongitude",
    "gpsposition",
    "location_raw",
    "rawpath",
    "localpath",
    "sourcepath",
    "workingdir",
}
COORD_KEYS = {"lat", "lng", "latitude", "longitude"}
COORD_PARENT = "public_location"
PRIVATE_PATH_RE = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\|/Users/|/home/|~/)")
FRONT_MATTER_COORD_RE = re.compile(
    r"^\s*(?:lat|lng|latitude|longitude|geo|gps|coordinates?)\s*:", re.IGNORECASE
)
SKIP_DIRS = {".git", "public", "resources", "node_modules", ".venv", "venv", "life-data", "_tmp"}

# 年份分片里一条地点行的字段顺序（供前端对照，见 docs/ssr-js-fields.md）。
ROW_KEYS = ("id", "name", "region", "admin", "public_location", "visits", "photos", "articles")


class FootprintsError(Exception):
    """清单有一处或多处不合契约；消息逐条给出，便于一次改完。"""

    def __init__(self, errors: list[str]):
        super().__init__("\n".join(errors))
        self.errors = list(errors)


@dataclass
class Dataset:
    meta: dict = field(default_factory=dict)
    places: list = field(default_factory=list)
    visits: list = field(default_factory=list)
    photos: list = field(default_factory=list)
    links: list = field(default_factory=list)
    countries: dict = field(default_factory=dict)  # 代码 -> 中文名
    provinces: dict = field(default_factory=dict)  # 代码 -> {name, country}
    place_by_id: dict = field(default_factory=dict)
    visit_by_id: dict = field(default_factory=dict)
    photo_by_id: dict = field(default_factory=dict)
    # 各实体的数组是否成功读到：读坏了就不再拿空集合去判外键，免得把「缺字段」
    # 误报成「引用不存在」，也免得 KeyError。
    places_loaded: bool = False
    visits_loaded: bool = False
    photos_loaded: bool = False
    photo_place: dict = field(default_factory=dict)  # photo_id -> place_id
    visit_years: dict = field(default_factory=dict)  # visit_id -> frozenset[int]
    visit_keys: dict = field(default_factory=dict)  # visit_id -> 排序键（无年份时缺省）
    article_titles: dict = field(default_factory=dict)  # article_ref -> 文章标题

    @property
    def updated(self) -> str:
        return str(self.meta.get("updated") or "")


# ---------------------------------------------------------------- 读取与校验


def _load_json(path: Path, errors: list[str]) -> dict:
    if not path.is_file():
        errors.append(f"缺少文件：{path}")
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        errors.append(f"{path.name}：JSON 解析失败（{exc}）")
        return {}
    if not isinstance(value, dict):
        errors.append(f"{path.name}：顶层必须是对象")
        return {}
    return value


def _check_schema(obj: dict, name: str, errors: list[str]) -> None:
    schema = obj.get("schema")
    if schema != SCHEMA:
        errors.append(f"{name}：schema 必须是 {SCHEMA}，实际 {schema!r}")


def _require_list(obj: dict, key: str, name: str, errors: list[str]) -> list:
    """实体数组：缺键或类型不对都算契约被改坏，不能静默当空。空数组是合法的。

    返回的列表永远安全可迭代；调用方另用 `has_list` 判断该实体表是否可拿来判外键。
    """
    if not obj:
        return []
    if key not in obj:
        errors.append(f"{name}.{key}：缺字段（没有条目也要写 []）")
        return []
    value = obj[key]
    if not isinstance(value, list):
        errors.append(f"{name}.{key}：必须是数组")
        return []
    return value


def has_list(obj: dict, key: str) -> bool:
    """该文件的这个数组是否读好了——读坏了就不拿空集合去报外键缺失。"""
    return isinstance(obj.get(key), list)


def _text(value, ctx: str, errors: list[str], *, required: bool = True) -> str:
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            errors.append(f"{ctx}：必填")
        return ""
    if not isinstance(value, str):
        errors.append(f"{ctx}：必须是非空字符串")
        return ""
    return value.strip()


def _load_admin_codes(data_dir: Path, errors: list[str]) -> tuple[dict, dict]:
    obj = _load_json(data_dir / "admin-codes.json", errors)
    if not obj:
        return {}, {}
    _check_schema(obj, "admin-codes.json", errors)
    countries: dict[str, str] = {}
    raw_countries = obj.get("countries")
    if not isinstance(raw_countries, list) or not raw_countries:
        errors.append("admin-codes.json：countries 必须是非空数组")
        raw_countries = []
    for index, item in enumerate(raw_countries):
        ctx = f"admin-codes.json countries[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{ctx}：必须是对象")
            continue
        code = _text(item.get("code"), f"{ctx}.code", errors)
        name = _text(item.get("name"), f"{ctx}.name", errors)
        if code and not COUNTRY_RE.match(code):
            errors.append(f"{ctx}.code：必须是 ISO 3166-1 alpha-2（如 CN），实际 {code!r}")
        if code in countries:
            errors.append(f"{ctx}.code：{code} 重复")
        if code and name:
            countries[code] = name
    provinces: dict[str, dict] = {}
    raw_provinces = obj.get("provinces", [])
    if not isinstance(raw_provinces, list):
        errors.append("admin-codes.json：provinces 必须是数组")
        raw_provinces = []
    for index, item in enumerate(raw_provinces):
        ctx = f"admin-codes.json provinces[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{ctx}：必须是对象")
            continue
        code = _text(item.get("code"), f"{ctx}.code", errors)
        name = _text(item.get("name"), f"{ctx}.name", errors)
        country = _text(item.get("country"), f"{ctx}.country", errors)
        if code and not PROVINCE_RE.match(code):
            errors.append(f"{ctx}.code：必须形如 CN-42，实际 {code!r}")
        if code and country and not code.startswith(country + "-"):
            errors.append(f"{ctx}.code：前缀必须与 country={country} 一致")
        if country and countries and country not in countries:
            errors.append(f"{ctx}.country：{country} 不在 countries 表内")
        if code in provinces:
            errors.append(f"{ctx}.code：{code} 重复")
        if code and name and country:
            provinces[code] = {"name": name, "country": country}
    return countries, provinces


def _check_admin(admin, ctx: str, countries: dict, provinces: dict, errors: list[str]) -> None:
    if not isinstance(admin, dict):
        errors.append(f"{ctx}：必须是对象 {{country, province?}}")
        return
    country = _text(admin.get("country"), f"{ctx}.country", errors)
    if country and not COUNTRY_RE.match(country):
        errors.append(f"{ctx}.country：必须是 ISO 3166-1 alpha-2，实际 {country!r}")
    elif country and countries and country not in countries:
        errors.append(f"{ctx}.country：{country} 不在 admin-codes.json 内")
    province = admin.get("province")
    # province 可选：纯国家地点不得因为缺省级代码而失败。
    if province is None:
        return
    province = _text(province, f"{ctx}.province", errors)
    if not province:
        return
    if not PROVINCE_RE.match(province):
        errors.append(f"{ctx}.province：必须形如 CN-42，实际 {province!r}")
        return
    known = provinces.get(province)
    if provinces and known is None:
        errors.append(f"{ctx}.province：{province} 不在 admin-codes.json 内")
    elif known is not None and country and known["country"] != country:
        errors.append(f"{ctx}.province：{province} 不属于 {country}")


def _check_public_location(loc, ctx: str, errors: list[str]) -> None:
    if loc is None:
        return
    if not isinstance(loc, dict):
        errors.append(f"{ctx}：必须是对象或 null")
        return
    crs = loc.get("crs")
    if not crs:
        errors.append(f"{ctx}.crs：必须显式声明，缺省视为未知制式，拒绝上图")
    elif crs != CRS:
        errors.append(f"{ctx}.crs：只接受 {CRS}，实际 {crs!r}")
    for key, low, high in (("lat", -90, 90), ("lng", -180, 180)):
        value = loc.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            errors.append(f"{ctx}.{key}：必须是数字")
        elif not low <= float(value) <= high:
            errors.append(f"{ctx}.{key}：超出 {low}..{high}，实际 {value!r}")
    _text(loc.get("granularity"), f"{ctx}.granularity", errors)


def _parse_point(precision: str, value: str) -> tuple[int, int, int, int, int]:
    """把一个 when 端点解析成 (年, 月, 日, 时, 分)；格式不对抛 ValueError。"""
    pattern = WHEN_PATTERNS[precision]
    if not pattern.match(value):
        raise ValueError(f"取值 {value!r} 与 precision={precision} 的格式不符")
    year = int(value[0:4])
    month = int(value[5:7]) if precision != "year" else 1
    day = int(value[8:10]) if precision in ("day", "minute") else 1
    hour = int(value[11:13]) if precision == "minute" else 0
    minute = int(value[14:16]) if precision == "minute" else 0
    try:
        date(year, month, day)  # 日历合法性（2 月 31 日这类要拦）
    except ValueError:
        raise ValueError(f"取值 {value!r} 不是合法日期") from None
    return (year, month, day, hour, minute)


def _month_index(point: tuple[int, int, int, int, int]) -> int:
    return point[0] * 12 + (point[1] - 1)


def _parse_when(when, ctx: str, errors: list[str]) -> tuple[frozenset[int], tuple | None]:
    """返回 (覆盖的年份集合, 排序键)；unknown 精度返回 (空集, None)。"""
    if not isinstance(when, dict):
        errors.append(f"{ctx}：必须是对象 {{precision, start, end?, tz?}}")
        return frozenset(), None
    precision = when.get("precision")
    if precision not in PRECISIONS:
        errors.append(f"{ctx}.precision：必须是 {'/'.join(PRECISIONS)} 之一，实际 {precision!r}")
        return frozenset(), None
    tz = when.get("tz")
    if tz is not None:
        tz = _text(tz, f"{ctx}.tz", errors)
        if tz and not TZ_RE.match(tz):
            errors.append(f"{ctx}.tz：必须是 IANA 名称或 +08:00 形式的偏移，实际 {tz!r}")
    if precision == "unknown":
        # 年份未定是合法状态：不猜年份，进独立分片。
        for key in ("start", "end"):
            if when.get(key):
                errors.append(f"{ctx}.{key}：precision=unknown 时不得填写日期")
        return frozenset(), None
    start_raw = _text(when.get("start"), f"{ctx}.start", errors)
    if not start_raw:
        return frozenset(), None
    try:
        start = _parse_point(precision, start_raw)
    except ValueError as exc:
        errors.append(f"{ctx}.start：{exc}")
        return frozenset(), None
    end = start
    end_raw = when.get("end")
    if end_raw:
        end_raw = _text(end_raw, f"{ctx}.end", errors)
        if end_raw:
            try:
                end = _parse_point(precision, end_raw)
            except ValueError as exc:
                errors.append(f"{ctx}.end：{exc}")
                return frozenset(), None
    if end < start:
        errors.append(f"{ctx}.end：不得早于 start")
        return frozenset(), None
    first = _month_index(start) // 12
    last = _month_index(end) // 12
    # 排序键用结束时间（无 end 则等于 start），列表「从新到旧」按此倒序。
    return frozenset(range(first, last + 1)), end


def _check_asset(value, ctx: str, errors: list[str]) -> None:
    url = _text(value, ctx, errors)
    if not url:
        return
    # 站点根相对路径：必须 /images/footprints/ 开头，禁止 // 与 ..。
    if url.startswith("/"):
        if url.startswith("//") or ".." in url:
            errors.append(f"{ctx}：相对路径不得以 // 开头或含 ..，实际 {url!r}")
            return
        if not url.startswith(IMAGE_LOCAL_PREFIX):
            errors.append(f"{ctx}：相对路径必须以 {IMAGE_LOCAL_PREFIX} 开头，实际 {url!r}")
            return
        suffix = Path(url.split("?")[0]).suffix.lower()
        if suffix in IMAGE_EXTS_REJECTED:
            errors.append(f"{ctx}：不接受 {suffix}，请先转 WebP 再公开")
        elif suffix not in IMAGE_EXTS_LOCAL:
            errors.append(
                f"{ctx}：相对路径扩展名必须 ∈ {sorted(IMAGE_EXTS_LOCAL)}，实际 {suffix or '无'}"
            )
        return
    if not url.startswith("https://"):
        errors.append(f"{ctx}：必须是 https 地址或 /images/footprints/ 相对路径，实际 {url!r}")
        return
    rest = url[len("https://") :]
    host, _, path = rest.partition("/")
    host = host.split("@")[-1].split(":")[0].lower()
    if host not in IMAGE_HOSTS:
        errors.append(f"{ctx}：域名 {host!r} 不在白名单 {sorted(IMAGE_HOSTS)}")
    suffix = Path(path.split("?")[0]).suffix.lower()
    if suffix in IMAGE_EXTS_REJECTED:
        errors.append(f"{ctx}：不接受 {suffix}，请先转 WebP 再公开")
    elif suffix not in IMAGE_EXTS:
        errors.append(f"{ctx}：扩展名必须 ∈ {sorted(IMAGE_EXTS)}，实际 {suffix or '无'}")


def _check_video(value, ctx: str, errors: list[str]) -> None:
    """校验可选实况配对短视频：只放行白名单 https 或 /images/footprints/ 下的 .mp4。"""
    url = _text(value, ctx, errors, required=False)
    if not url:
        return
    if url.startswith("/"):
        if url.startswith("//") or ".." in url:
            errors.append(f"{ctx}：相对路径不得以 // 开头或含 ..，实际 {url!r}")
            return
        if not url.startswith(IMAGE_LOCAL_PREFIX):
            errors.append(
                f"{ctx}：相对路径必须以 {IMAGE_LOCAL_PREFIX} 开头，实际 {url!r}"
            )
            return
        suffix = Path(url.split("?")[0].split("#")[0]).suffix.lower()
        if suffix in VIDEO_EXTS_REJECTED:
            errors.append(f"{ctx}：不接受 {suffix}，请在私有管线拆出封面静图 + H.264 MP4")
        elif suffix not in VIDEO_EXTS:
            errors.append(
                f"{ctx}：视频扩展名必须 ∈ {sorted(VIDEO_EXTS)}，实际 {suffix or '无'}"
            )
        return
    if not url.startswith("https://"):
        errors.append(f"{ctx}：必须是 https 地址或 {IMAGE_LOCAL_PREFIX} 相对路径，实际 {url!r}")
        return
    rest = url[len("https://") :]
    host, _, path = rest.partition("/")
    host = host.split("@")[-1].split(":")[0].lower()
    if host not in VIDEO_HOSTS and not host.endswith(VIDEO_DOMAIN_SUFFIX):
        errors.append(f"{ctx}：域名 {host!r} 不在白名单（viazure.cc 及子域）")
    suffix = Path(path.split("?")[0].split("#")[0]).suffix.lower()
    if suffix in VIDEO_EXTS_REJECTED:
        errors.append(f"{ctx}：不接受 {suffix}，请在私有管线拆出封面静图 + H.264 MP4")
    elif suffix not in VIDEO_EXTS:
        errors.append(f"{ctx}：视频扩展名必须 ∈ {sorted(VIDEO_EXTS)}，实际 {suffix or '无'}")


def _scan_leaks(node, path: tuple[str, ...], errors: list[str], where: str) -> None:
    """拦 EXIF/GPS 原结构、私有路径；public_location 的 lat/lng 放行。"""
    if isinstance(node, dict):
        for key, value in node.items():
            lower = str(key).lower()
            at = ".".join(path + (str(key),))
            if lower in BANNED_KEYS:
                errors.append(f"{where}：{at} 不得出现在公开清单（EXIF/本地路径属私有管线）")
            if lower in COORD_KEYS and COORD_PARENT not in path:
                errors.append(f"{where}：{at} 只能在 public_location 里出现，其余位置视为私密坐标")
            _scan_leaks(value, path + (str(key),), errors, where)
    elif isinstance(node, list):
        for index, item in enumerate(node):
            _scan_leaks(item, path + (str(index),), errors, where)
    elif isinstance(node, str):
        if PRIVATE_PATH_RE.match(node.strip()):
            errors.append(f"{where}：{'.'.join(path)} 含本地路径 {node!r}")


def _scan_front_matter(content_dir: Path, errors: list[str]) -> None:
    if not content_dir.is_dir():
        return
    for path in sorted(content_dir.rglob("*.md")):
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except OSError as exc:  # 读不到就当检查失败，不要静默放过
            errors.append(f"{path}：读取失败（{exc}）")
            continue
        if not lines or lines[0].strip() != "---":
            continue
        for line in lines[1:]:
            if line.strip() == "---":
                break
            if FRONT_MATTER_COORD_RE.match(line):
                errors.append(f"{path.name}：front matter 不得写坐标（{line.strip()}）")


def _scan_repo_heic(repo_root: Path, errors: list[str]) -> None:
    for dirpath, dirnames, filenames in os.walk(repo_root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in filenames:
            if Path(name).suffix.lower() in IMAGE_EXTS_REJECTED:
                rel = (Path(dirpath) / name).relative_to(repo_root)
                errors.append(f"{rel}：仓库里不得出现 HEIC/HEIF，请走私有管线转 WebP")


def load_dataset(repo_root: Path) -> Dataset:
    """读入并校验全部公开清单；任一处不合契约抛 FootprintsError。"""
    errors: list[str] = []
    data_dir = repo_root / "data" / "footprints"
    content_dir = repo_root / "content" / "zh"

    countries, provinces = _load_admin_codes(data_dir, errors)

    meta = _load_json(data_dir / "meta.json", errors)
    if meta:
        _check_schema(meta, "meta.json", errors)
        if meta.get("crs") != CRS:
            errors.append(f"meta.json.crs：必须是 {CRS}，实际 {meta.get('crs')!r}")
        updated = str(meta.get("updated") or "")
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", updated):
            errors.append(f"meta.json.updated：必须是 YYYY-MM-DD，实际 {updated!r}")
        if meta.get("crs_note") is not None:
            _text(meta.get("crs_note"), "meta.json.crs_note", errors, required=False)

    places_obj = _load_json(data_dir / "places.json", errors)
    visits_obj = _load_json(data_dir / "visits.json", errors)
    photos_obj = _load_json(data_dir / "photos.json", errors)
    links_obj = _load_json(data_dir / "article-links.json", errors)
    for name, obj in (
        ("places.json", places_obj),
        ("visits.json", visits_obj),
        ("photos.json", photos_obj),
        ("article-links.json", links_obj),
    ):
        if obj:
            _check_schema(obj, name, errors)
    if places_obj:
        if places_obj.get("crs") != CRS:
            errors.append(f"places.json.crs：必须是 {CRS}，实际 {places_obj.get('crs')!r}")

    ds = Dataset(meta=meta, countries=countries, provinces=provinces)
    ds.places_loaded = has_list(places_obj, "places")
    ds.visits_loaded = has_list(visits_obj, "visits")
    ds.photos_loaded = has_list(photos_obj, "photos")
    seen_ids: dict[str, str] = {}

    def _claim_id(raw, kind: str, ctx: str) -> str:
        value = _text(raw, ctx, errors)
        if not value:
            return ""
        if not ID_PATTERNS[kind].match(value):
            errors.append(f"{ctx}：必须形如 {kind}_lower_snake，实际 {value!r}")
            return ""
        if value in seen_ids:
            errors.append(f"{ctx}：id {value!r} 与 {seen_ids[value]} 重复，ID 全局唯一")
            return ""
        seen_ids[value] = ctx
        return value

    # ---- places
    raw_places = _require_list(places_obj, "places", "places.json", errors)
    for index, item in enumerate(raw_places):
        ctx = f"places.json places[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{ctx}：必须是对象")
            continue
        place_id = _claim_id(item.get("id"), "place", f"{ctx}.id")
        _text(item.get("name"), f"{ctx}.name", errors)
        if item.get("region") is not None:
            _text(item.get("region"), f"{ctx}.region", errors, required=False)
        if item.get("admin") is not None:
            _check_admin(item["admin"], f"{ctx}.admin", countries, provinces, errors)
        _check_public_location(item.get("public_location"), f"{ctx}.public_location", errors)
        ds.places.append(item)
        if place_id:
            ds.place_by_id[place_id] = item

    # ---- visits
    raw_visits = _require_list(visits_obj, "visits", "visits.json", errors)
    for index, item in enumerate(raw_visits):
        ctx = f"visits.json visits[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{ctx}：必须是对象")
            continue
        visit_id = _claim_id(item.get("id"), "visit", f"{ctx}.id")
        place_id = _text(item.get("place_id"), f"{ctx}.place_id", errors)
        if place_id and ds.places_loaded and place_id not in ds.place_by_id:
            errors.append(f"{ctx}.place_id：{place_id!r} 没有对应地点")
        if item.get("note") is not None:
            _text(item.get("note"), f"{ctx}.note", errors, required=False)
        years, key = _parse_when(item.get("when"), f"{ctx}.when", errors)
        ds.visits.append(item)
        if visit_id:
            ds.visit_by_id[visit_id] = item
            ds.visit_years[visit_id] = years
            if key is not None:
                ds.visit_keys[visit_id] = key

    # ---- photos
    raw_photos = _require_list(photos_obj, "photos", "photos.json", errors)
    for index, item in enumerate(raw_photos):
        ctx = f"photos.json photos[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{ctx}：必须是对象")
            continue
        photo_id = _claim_id(item.get("id"), "photo", f"{ctx}.id")
        _check_asset(item.get("asset"), f"{ctx}.asset", errors)
        if item.get("video") is not None:
            _check_video(item.get("video"), f"{ctx}.video", errors)
        if item.get("caption") is not None:
            _text(item.get("caption"), f"{ctx}.caption", errors, required=False)
        # 照片可选公开坐标：地图放大后按 GPS 散开；与地点同形，CRS 必须显式。
        if "public_location" in item:
            _check_public_location(item.get("public_location"), f"{ctx}.public_location", errors)
        visit_id = item.get("visit_id")
        place_id = item.get("place_id")
        if not visit_id and not place_id:
            errors.append(f"{ctx}：visit_id 与 place_id 至少要有一个")
        visit_place = None
        if visit_id:
            visit_id = _text(visit_id, f"{ctx}.visit_id", errors)
            if visit_id and ds.visits_loaded and visit_id not in ds.visit_by_id:
                errors.append(f"{ctx}.visit_id：{visit_id!r} 没有对应到访")
                visit_id = ""
            elif visit_id and ds.visits_loaded:
                visit_place = ds.visit_by_id[visit_id].get("place_id")
        if place_id:
            place_id = _text(place_id, f"{ctx}.place_id", errors)
            if place_id and ds.places_loaded and place_id not in ds.place_by_id:
                errors.append(f"{ctx}.place_id：{place_id!r} 没有对应地点")
                place_id = ""
            if place_id and visit_place and visit_place != place_id:
                errors.append(f"{ctx}.place_id：与 visit_id 所属地点 {visit_place!r} 不一致")
        ds.photos.append(item)
        if photo_id:
            ds.photo_by_id[photo_id] = item
            resolved = place_id or visit_place
            if resolved:
                ds.photo_place[photo_id] = resolved

    # ---- article-links
    raw_links = _require_list(links_obj, "links", "article-links.json", errors)
    pairs: dict[tuple[str, str], int] = {}
    for index, item in enumerate(raw_links):
        ctx = f"article-links.json links[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{ctx}：必须是对象")
            continue
        ref = _text(item.get("article_ref"), f"{ctx}.article_ref", errors)
        if ref:
            if ref.startswith("content/"):
                errors.append(
                    f"{ctx}.article_ref：不要写 content/zh/ 前缀，直接用内容路径"
                    f"（如 posts/life/2024-journey），实际 {ref!r}"
                )
            elif not ARTICLE_REF_RE.match(ref):
                errors.append(
                    f"{ctx}.article_ref：必须是内容路径（无前导斜杠、无 content/zh/、无 .md），"
                    f"实际 {ref!r}"
                )
            elif not (content_dir / f"{ref}.md").is_file():
                errors.append(f"{ctx}.article_ref：找不到 content/zh/{ref}.md")
        fragment = item.get("fragment")
        if fragment is None:
            errors.append(f"{ctx}.fragment：必填（手写片段，不自动由标题生成）")
        else:
            fragment = _text(fragment, f"{ctx}.fragment", errors)
            if fragment and FRAGMENT_FORBIDDEN.intersection(fragment):
                errors.append(f"{ctx}.fragment：含空白或需转义字符，实际 {fragment!r}")
        place_ids = item.get("place_ids", [])
        if not isinstance(place_ids, list) or not place_ids:
            errors.append(f"{ctx}.place_ids：必须是非空数组（一地一条）")
            place_ids = []
        for place_id in place_ids:
            place_id = _text(place_id, f"{ctx}.place_ids[]", errors)
            if place_id and ds.places_loaded and place_id not in ds.place_by_id:
                errors.append(f"{ctx}.place_ids：{place_id!r} 没有对应地点")
            if ref and place_id:
                # 一地一条：同一篇文章里同一地点只登记一次。
                pair = (ref, place_id)
                if pair in pairs:
                    errors.append(f"{ctx}：{ref} 的 {place_id} 已在 links[{pairs[pair]}] 登记过")
                else:
                    pairs[pair] = index
        for key in ("visit_ids", "photo_ids"):
            ids = item.get(key, [])
            if not isinstance(ids, list):
                errors.append(f"{ctx}.{key}：必须是数组")
                continue
            loaded = ds.visits_loaded if key == "visit_ids" else ds.photos_loaded
            known = ds.visit_by_id if key == "visit_ids" else ds.photo_by_id
            for value in ids:
                value = _text(value, f"{ctx}.{key}[]", errors)
                if not value:
                    continue
                if not loaded:
                    continue
                if value not in known:
                    errors.append(f"{ctx}.{key}：{value!r} 不存在")
                    continue
                if key == "visit_ids" and place_ids:
                    owner = ds.visit_by_id[value].get("place_id")
                    if owner not in place_ids:
                        errors.append(f"{ctx}.{key}：{value!r} 属于 {owner!r}，不在 place_ids 内")
                if key == "photo_ids" and place_ids:
                    owner = ds.photo_place.get(value)
                    if owner and owner not in place_ids:
                        errors.append(f"{ctx}.{key}：{value!r} 属于 {owner!r}，不在 place_ids 内")
        ds.links.append(item)
        if ref:
            ds.article_titles[ref] = _front_matter_title(content_dir / f"{ref}.md")

    # ---- 泄露与仓库检查
    for name in ("meta.json", "places.json", "visits.json", "photos.json", "article-links.json"):
        obj = {
            "meta.json": meta,
            "places.json": places_obj,
            "visits.json": visits_obj,
            "photos.json": photos_obj,
            "article-links.json": links_obj,
        }[name]
        if obj:
            _scan_leaks(obj, (), errors, name)
    _scan_front_matter(content_dir, errors)
    _scan_repo_heic(repo_root, errors)

    if errors:
        raise FootprintsError(errors)
    return ds


# ---------------------------------------------------------------- 分片生成


# 名单行用的短名：去掉行政区后缀，得到「湖北」「广西」「香港」这类读起来不臃肿的名字。
# 顺序要紧：先长后缀（维吾尔自治区）再短后缀（自治区），否则会切错。
SHORT_SUFFIXES = ("维吾尔自治区", "回族自治区", "壮族自治区", "特别行政区", "自治区", "省", "市")


def _short_name(name: str) -> str:
    for suffix in SHORT_SUFFIXES:
        if name.endswith(suffix) and len(name) > len(suffix):
            return name[: -len(suffix)]
    return name


def _when_label(when: dict) -> str:
    """到访日期标签，保留真实精度：只到月就写「2024 年 4 月」，不补 1 日。数字与中文之间留空格。

    与 SSR 模板、前端 renderRow 共用同一套文字，三处不要各写一份。
    precision=unknown 时返回空串：列表末尾不写「年份未定」。
    """
    precision = when.get("precision")
    start = when.get("start")
    if precision == "unknown" or not start:
        return ""
    if precision == "year":
        return f"{start} 年"
    if precision == "month":
        return f"{start[0:4]} 年 {int(start[5:7])} 月"
    if precision == "day":
        return f"{start[0:4]} 年 {int(start[5:7])} 月 {int(start[8:10])} 日"
    return f"{start[0:4]} 年 {int(start[5:7])} 月 {int(start[8:10])} 日 {start[11:16]}"


def _when_span(when: dict) -> str:
    """跨日/跨月的到访给出区间文字；没有 end 或与 start 相同则返回空串。"""
    precision = when.get("precision")
    start = when.get("start")
    end = when.get("end")
    if not start or not end or end == start:
        return ""
    start_label = _when_label(when)
    if precision == "day" and start[:7] == end[:7]:
        return f"{start_label}–{int(end[8:10])} 日"
    if precision == "month" and start[:4] == end[:4]:
        return f"{start_label}–{int(end[5:7])} 月"
    return f"{start_label}–{_when_label({**when, 'start': end})}"


def _front_matter_title(path: Path) -> str:
    """取文章标题用于文末轻链/行内文章链，避免列表里泛称「文章」。"""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return ""
    if not text.startswith("---"):
        return ""
    end = text.find("\n---", 3)
    block = text[3:end] if end > 0 else ""
    for line in block.splitlines():
        if line.startswith("title:"):
            return line[len("title:") :].strip().strip('"').strip("'")
    return ""


def _photo_in_year(ds: Dataset, photo: dict, year: int | None) -> bool:
    visit_id = photo.get("visit_id")
    if not visit_id:
        # 地点级照片：该地点在该年出现就带上。
        return True
    years = ds.visit_years.get(visit_id, frozenset())
    if year is None:
        return not years
    return year in years


def _visit_entry(ds: Dataset, visit_id: str) -> dict:
    visit = ds.visit_by_id[visit_id]
    when = visit["when"]
    entry = {"id": visit_id, "when": when, "label": _when_label(when)}
    span = _when_span(when)
    if span:
        entry["span"] = span
    if visit.get("note"):
        entry["note"] = visit["note"]
    return entry


def _photo_entry(photo: dict) -> dict:
    entry = {"id": photo["id"], "asset": photo["asset"]}
    video = photo.get("video")
    if isinstance(video, str) and video.strip():
        entry["video"] = video.strip()
    if photo.get("caption"):
        entry["caption"] = photo["caption"]
    if photo.get("visit_id"):
        entry["visit_id"] = photo["visit_id"]
    if photo.get("place_id"):
        entry["place_id"] = photo["place_id"]
    loc = photo.get("public_location")
    if isinstance(loc, dict) and loc.get("crs") == CRS:
        entry["public_location"] = {
            "lat": loc["lat"],
            "lng": loc["lng"],
            "crs": loc["crs"],
            "granularity": loc.get("granularity") or "approx",
        }
    return entry


def _articles_for_place(ds: Dataset, place_id: str, visit_id: str | None = None) -> list[dict]:
    articles = []
    for link in ds.links:
        if place_id not in (link.get("place_ids") or []):
            continue
        link_visits = link.get("visit_ids") or []
        # 到访行：若链接限定了 visit_ids，则只出现在匹配行；未限定则该地每次到访都带上。
        if visit_id is not None and link_visits and visit_id not in link_visits:
            continue
        entry = {"article_ref": link["article_ref"], "fragment": link["fragment"]}
        title = ds.article_titles.get(link["article_ref"], "")
        if title:
            entry["title"] = title
        articles.append(entry)
    return sorted(articles, key=lambda a: (a["article_ref"], a["fragment"]))


def _photos_by_visit(ds: Dataset) -> dict[str, list[dict]]:
    """visit_id → 该条到访的照片；地点级（无 visit_id）挂到该地最近一次有日期的到访。"""
    by_visit: dict[str, list[dict]] = {}
    place_orphans: dict[str, list[dict]] = {}
    for photo in ds.photos:
        visit_id = photo.get("visit_id")
        if visit_id:
            by_visit.setdefault(visit_id, []).append(_photo_entry(photo))
            continue
        place_id = ds.photo_place.get(photo["id"]) or photo.get("place_id")
        if place_id:
            place_orphans.setdefault(place_id, []).append(_photo_entry(photo))
    # 地点级照片：挂到该地「有日期的最近一次到访」；全是 unknown 则挂最近一条。
    visits_by_place: dict[str, list[str]] = {}
    for visit in ds.visits:
        visits_by_place.setdefault(visit["place_id"], []).append(visit["id"])
    for place_id, photos in place_orphans.items():
        candidates = visits_by_place.get(place_id) or []
        if not candidates:
            continue
        dated = [vid for vid in candidates if vid in ds.visit_keys]
        dated.sort(key=lambda vid: (ds.visit_keys[vid], vid), reverse=True)
        target = dated[0] if dated else candidates[0]
        by_visit.setdefault(target, []).extend(photos)
    return by_visit


def _visit_row(ds: Dataset, visit_id: str, photos_by_visit: dict[str, list[dict]]) -> dict:
    """一条到访 = 列表一行（跨年时间流）。"""
    visit = ds.visit_by_id[visit_id]
    place_id = visit["place_id"]
    place = ds.place_by_id[place_id]
    when = visit["when"]
    label = _when_label(when)
    span = _when_span(when)
    row = {
        "id": visit_id,
        "place_id": place_id,
        "name": place["name"],
        "public_location": place.get("public_location"),
        "when": when,
        "label": label,
        "date": span or label,
        "photos": list(photos_by_visit.get(visit_id) or []),
        "articles": _articles_for_place(ds, place_id, visit_id),
    }
    if place.get("region"):
        row["region"] = place["region"]
    if place.get("admin"):
        row["admin"] = place["admin"]
    if span:
        row["span"] = span
    if visit.get("note"):
        row["note"] = visit["note"]
    return row


def _place_pin_row(
    ds: Dataset, place_id: str, visit_ids: list[str], photos_by_visit: dict[str, list[dict]]
) -> dict:
    """地图钉子用：一地一钉；封面 = 有照片的最近到访的第一张。"""
    place = ds.place_by_id[place_id]
    ordered = sorted(
        visit_ids, key=lambda vid: (ds.visit_keys.get(vid, (0, 0, 0, 0, 0)), vid), reverse=True
    )
    cover_visit_id = ""
    cover_photos: list[dict] = []
    for vid in ordered:
        photos = photos_by_visit.get(vid) or []
        if photos:
            cover_visit_id = vid
            cover_photos = photos
            break
    latest_visit_id = ordered[0] if ordered else ""
    row = {
        "id": place_id,
        "name": place["name"],
        "public_location": place.get("public_location"),
        "photos": cover_photos,
        "cover_visit_id": cover_visit_id,
        "latest_visit_id": latest_visit_id,
        "visits": [_visit_entry(ds, vid) for vid in ordered],
    }
    if place.get("region"):
        row["region"] = place["region"]
    if place.get("admin"):
        row["admin"] = place["admin"]
    return row


def _all_shard(ds: Dataset) -> dict:
    """浏览用总表：visits 为时间流，places 供地图一地一钉。"""
    photos_by_visit = _photos_by_visit(ds)
    dated: list[str] = []
    unknown: list[str] = []
    for visit in ds.visits:
        vid = visit["id"]
        if vid in ds.visit_keys:
            dated.append(vid)
        else:
            unknown.append(vid)
    dated.sort(key=lambda vid: (ds.visit_keys[vid], vid), reverse=True)
    # 时间不明的排在末尾，组内按 id 稳定排序。
    unknown.sort()
    visit_rows = [_visit_row(ds, vid, photos_by_visit) for vid in dated + unknown]

    place_visits: dict[str, list[str]] = {}
    for visit in ds.visits:
        place_visits.setdefault(visit["place_id"], []).append(visit["id"])
    place_rows = [
        _place_pin_row(ds, place_id, visit_ids, photos_by_visit)
        for place_id, visit_ids in place_visits.items()
    ]
    place_rows.sort(
        key=lambda r: (
            ds.visit_keys.get(r["latest_visit_id"], (0, 0, 0, 0, 0)),
            r["id"],
        ),
        reverse=True,
    )
    return {
        "schema": SCHEMA,
        "crs": CRS,
        "updated": ds.updated,
        "visits": visit_rows,
        "places": place_rows,
        "lit": _lit(ds, place_rows),
    }


def _row(ds: Dataset, place_id: str, visit_ids: list[str], year: int | None) -> dict:
    place = ds.place_by_id[place_id]
    ordered = sorted(
        visit_ids, key=lambda vid: (ds.visit_keys.get(vid, (0, 0, 0, 0, 0)), vid), reverse=True
    )
    row = {"id": place_id, "name": place["name"]}
    if place.get("region"):
        row["region"] = place["region"]
    if place.get("admin"):
        row["admin"] = place["admin"]
    row["public_location"] = place.get("public_location")
    row["visits"] = [_visit_entry(ds, vid) for vid in ordered]
    # 该地点在这一年最近一次到访的日期标签；行首「次行」直接用它，不另算。
    row["visited_at"] = row["visits"][0]["label"] if row["visits"] else ""
    row["photos"] = []
    for photo in ds.photos:
        if ds.photo_place.get(photo["id"]) != place_id:
            continue
        if not _photo_in_year(ds, photo, year):
            continue
        row["photos"].append(_photo_entry(photo))
    row["articles"] = _articles_for_place(ds, place_id)
    return row


def _lit(ds: Dataset, rows: list[dict]) -> dict:
    codes = {"country": set(), "province": set()}
    for row in rows:
        admin = row.get("admin") or {}
        country = admin.get("country")
        if country:
            codes["country"].add(country)
        province = admin.get("province")
        if province:
            codes["province"].add(province)
    countries = [
        {"code": code, "name": ds.countries.get(code, code)} for code in sorted(codes["country"])
    ]
    provinces = [
        {"code": code, "name": (ds.provinces.get(code) or {}).get("name", code)}
        for code in sorted(codes["province"])
    ]
    # 名单行「本年去过：湖北、四川」：有省级就用省名，只有国家才退回国名，不混排。
    short = [_short_name(item["name"]) for item in (provinces or countries)]
    return {"countries": countries, "provinces": provinces, "short": short}


def _shard(ds: Dataset, year: int | None, place_visits: dict[str, list[str]]) -> dict:
    rows = [_row(ds, place_id, visit_ids, year) for place_id, visit_ids in place_visits.items()]
    rows.sort(
        key=lambda r: (ds.visit_keys.get(r["visits"][0]["id"], (0, 0, 0, 0, 0)), r["id"]),
        reverse=True,
    )
    return {"schema": SCHEMA, "year": year, "places": rows, "lit": _lit(ds, rows)}


def _year_lit(shard: dict) -> dict:
    """该年的图例数据：省域微亮用的 provinces，以及面板头的到访/地点计数。

    直接复用年份分片的行与 lit，不重算一遍 `_row`。只给地图浅底层与计数用，
    页面不渲染省名文字名单（`short` 仍留在年份分片的 lit 里，供旧调用方与测试使用）。
    """
    rows = shard["places"]
    return {
        "provinces": shard["lit"]["provinces"],
        "visits": sum(len(row["visits"]) for row in rows),
        "places": len(rows),
    }


def build_shards(ds: Dataset) -> dict:
    """按年聚合分片：同年同地一行，行内到访倒序。"""
    per_year: dict[int, dict[str, list[str]]] = {}
    unknown: dict[str, list[str]] = {}
    for visit in ds.visits:
        visit_id = visit["id"]
        place_id = visit["place_id"]
        years = ds.visit_years.get(visit_id, frozenset())
        if not years:
            unknown.setdefault(place_id, []).append(visit_id)
            continue
        for year in sorted(years):
            per_year.setdefault(year, {}).setdefault(place_id, []).append(visit_id)

    index = {
        "schema": SCHEMA,
        "crs": CRS,
        "updated": ds.updated,
        "years": sorted(per_year, reverse=True),
        "default_year": max(per_year) if per_year else None,
        "places": [],
    }
    # 每个地点出现过的年份（倒序），用于「只有地点没有年份」的深链：给年份清单，不猜最近一年。
    place_years: dict[str, list[int]] = {}
    for year, place_visits in per_year.items():
        for place_id in place_visits:
            place_years.setdefault(place_id, []).append(year)
    unknown_places = set(unknown)
    for place in ds.places:
        entry = {"id": place["id"], "name": place["name"]}
        if place.get("region"):
            entry["region"] = place["region"]
        if place.get("admin"):
            entry["admin"] = place["admin"]
        years = sorted(place_years.get(place["id"], []), reverse=True)
        if years:
            entry["years"] = years
        if place["id"] in unknown_places:
            entry["unknown"] = True
        index["places"].append(entry)
    unknown_visits = sum(len(ids) for ids in unknown.values())
    if unknown_visits:
        index["unknown"] = {"count": unknown_visits}

    years = {year: _shard(ds, year, place_visits) for year, place_visits in per_year.items()}
    # 年份图例：切年时给浅底层 provinces 与面板头计数，页面不再排省名文字。
    index["year_lit"] = {str(year): _year_lit(years[year]) for year in index["years"]}
    # 年份未定分片总是生成：没有到访时 places 为空，CI 的产物检查才稳定。
    unknown_shard = _shard(ds, None, unknown)
    return {
        "index": index,
        "years": years,
        "unknown": unknown_shard,
        "all": _all_shard(ds),
    }


def _dump(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )


def write_shards(shards: dict, out_dir: Path) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("year-*.json"):
        old.unlink()
    written = [
        _dump(out_dir / "index.json", shards["index"]),
        _dump(out_dir / "all.json", shards["all"]),
    ]
    for year in sorted(shards["years"], reverse=True):
        written.append(_dump(out_dir / f"year-{year}.json", shards["years"][year]))
    written.append(_dump(out_dir / "year-unknown.json", shards["unknown"]))
    return written


def check_fragments(repo_root: Path, public_dir: Path) -> list[str]:
    """在 hugo 之后核对 article-links 的手写锚点。

    只认清单里写的片段：Hugo 会把标点与 emoji 去掉（`### 龙泉山🚶` → `龙泉山`），
    重实现那套 slug 必然跑偏，所以直接读构建产物里的 id。
    """
    errors: list[str] = []
    links_path = repo_root / "data" / "footprints" / "article-links.json"
    if not links_path.is_file():
        return errors
    try:
        links = json.loads(links_path.read_text(encoding="utf-8")).get("links") or []
    except json.JSONDecodeError as exc:
        return [f"article-links.json：JSON 解析失败（{exc}）"]
    checked: dict[str, str | None] = {}
    for link in links:
        ref = link.get("article_ref")
        fragment = link.get("fragment")
        if not ref or not fragment:
            continue
        if ref not in checked:
            page = public_dir / ref / "index.html"
            checked[ref] = page.read_text(encoding="utf-8") if page.is_file() else None
        html = checked[ref]
        if html is None:
            errors.append(f"{ref}：hugo 产物里没有 public/{ref}/index.html")
            continue
        if f'id="{fragment}"' not in html:
            errors.append(
                f"{ref}：正文里找不到锚点 #{fragment}（片段要手写，且与 Hugo 生成的 id 一致）"
            )
    return errors


def run(repo_root: Path = ROOT, out_dir: Path | None = None) -> dict:
    """校验 + 写分片。校验不过抛 FootprintsError，不写半成品。"""
    ds = load_dataset(repo_root)
    shards = build_shards(ds)
    target = out_dir or (repo_root / "static" / "data" / "footprints")
    write_shards(shards, target)
    return shards


def main() -> None:
    args = sys.argv[1:]
    if args and args[0] == "--check-fragments":
        # 放在 hugo 之后：对 public/ 核锚点，不在未构建的 lint 里重实现 slug。
        public_dir = Path(args[1]) if len(args) > 1 else ROOT / "public"
        try:
            errors = check_fragments(ROOT, public_dir)
        except OSError as exc:
            print(f"读取 hugo 产物失败：{exc}", file=sys.stderr)
            raise SystemExit(1) from None
        if errors:
            for message in errors:
                print(message, file=sys.stderr)
            raise SystemExit(1)
        print(f"footprints fragments: 锚点全部存在（{public_dir}）")
        return
    try:
        shards = run()
    except FootprintsError as exc:
        for message in exc.errors:
            print(message, file=sys.stderr)
        raise SystemExit(1) from None
    index = shards["index"]
    unknown = shards["unknown"]["places"]
    print(
        "footprints shards: %d 年（默认 %s），年份未定 %d 地 -> %s"
        % (
            len(index["years"]),
            index["default_year"],
            len(unknown),
            ROOT / "static" / "data" / "footprints",
        )
    )


if __name__ == "__main__":
    main()
