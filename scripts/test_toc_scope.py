"""TOC 作用域契约：默认静态检查；可选 --base-url 做 live HTML 验证。

直接运行：
  python scripts/test_toc_scope.py
  python scripts/test_toc_scope.py --base-url http://127.0.0.1:1399
"""

from __future__ import annotations

import argparse
import re
import sys
import unittest
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

HUGO_TOML = ROOT / "hugo.toml"
TOC_PARTIAL = ROOT / "layouts" / "_partials" / "toc.html"
CONTENT_ZH = ROOT / "content" / "zh"

# live 期望：[h2, h3, h4] 目录锚点命中正文标题的计数
LIVE_CASES = (
    ("/posts/life/2024-journey/", (9, 0, 0)),
    ("/posts/life/2025-journey/", (3, 0, 0)),
    ("/posts/life/monthly-review-202504-202505/", (5, 10, 7)),
    ("/posts/life/monthly-review-202503/", (7, 10, 6)),
)

_BASE_URL: str | None = None


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _front_matter(text: str) -> str:
    if not text.startswith("---"):
        return ""
    end = text.find("\n---", 3)
    if end < 0:
        return ""
    return text[3:end]


class _TocAnchorParser(HTMLParser):
    """从 #TableOfContents 收集 href 锚点；从正文收集 h2/h3/h4 的 id。"""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.toc_ids: list[str] = []
        self.heading_level_by_id: dict[str, int] = {}
        self._in_toc = False
        self._toc_nav_depth = 0
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        ad = {k: (v or "") for k, v in attrs}
        if tag in ("script", "style"):
            self._skip_depth += 1
            return
        if self._skip_depth:
            return

        if tag == "nav" and ad.get("id") == "TableOfContents":
            self._in_toc = True
            self._toc_nav_depth = 1
            return

        if self._in_toc:
            if tag == "nav":
                self._toc_nav_depth += 1
            if tag == "a":
                href = ad.get("href", "")
                if href.startswith("#") and len(href) > 1:
                    self.toc_ids.append(urllib.parse.unquote(href[1:]))
            return

        if tag in ("h2", "h3", "h4"):
            hid = ad.get("id", "").strip()
            if hid:
                # 正文 id 偶发已编码时统一 decode，便于与 TOC href 对齐
                self.heading_level_by_id[urllib.parse.unquote(hid)] = int(tag[1])

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style") and self._skip_depth:
            self._skip_depth -= 1
            return
        if self._skip_depth:
            return
        if self._in_toc and tag == "nav":
            self._toc_nav_depth -= 1
            if self._toc_nav_depth <= 0:
                self._in_toc = False
                self._toc_nav_depth = 0


def parse_toc_level_counts(html: str) -> tuple[int, int, int]:
    parser = _TocAnchorParser()
    parser.feed(html)
    missing = [aid for aid in parser.toc_ids if aid not in parser.heading_level_by_id]
    if missing:
        raise ValueError("目录链接未命中正文标题：" + ", ".join("#" + aid for aid in missing))
    counts = [0, 0, 0]  # h2, h3, h4
    for aid in parser.toc_ids:
        level = parser.heading_level_by_id.get(aid)
        if level in (2, 3, 4):
            counts[level - 2] += 1
    return counts[0], counts[1], counts[2]


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "test_toc_scope/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        charset = resp.headers.get_content_charset() or "utf-8"
        return resp.read().decode(charset, errors="replace")


class TestTocAnchorValidation(unittest.TestCase):
    HTML = (
        '<nav id="TableOfContents"><ul>'
        '<li><a href="#section">Section</a></li>'
        '</ul></nav><h2 id="section">Section</h2>'
    )

    def test_all_links_resolve(self) -> None:
        self.assertEqual(parse_toc_level_counts(self.HTML), (1, 0, 0))

    def test_extra_dangling_link_is_rejected_despite_correct_counts(self) -> None:
        # The valid H2 count stays 1; an extra broken link must still fail.
        html = self.HTML.replace(
            '</ul>', '<li><a href="#missing">Missing</a></li></ul>'
        )
        with self.assertRaisesRegex(ValueError, "#missing"):
            parse_toc_level_counts(html)


class TestTocScopeStatic(unittest.TestCase):
    def test_global_end_level_is_4(self) -> None:
        text = _read(HUGO_TOML)
        m = re.search(
            r"\[markup\.tableOfContents\][^\[]*?endLevel\s*=\s*(\d+)",
            text,
            re.S,
        )
        self.assertIsNotNone(m, "hugo.toml 缺少 markup.tableOfContents.endLevel")
        assert m is not None
        self.assertEqual(int(m.group(1)), 4)

    def test_only_two_posts_set_toc_end_level_2(self) -> None:
        hits: list[Path] = []
        for path in CONTENT_ZH.rglob("*.md"):
            fm = _front_matter(_read(path))
            if re.search(r"(?m)^tocEndLevel:\s*2\s*$", fm):
                hits.append(path.relative_to(ROOT))
        self.assertEqual(
            sorted(p.as_posix() for p in hits),
            [
                "content/zh/posts/life/2024-journey.md",
                "content/zh/posts/life/2025-journey.md",
            ],
        )

    def test_toc_partial_branches_on_toc_end_level_and_uses_tohtml(self) -> None:
        text = _read(TOC_PARTIAL)
        self.assertIn("tocEndLevel", text)
        self.assertRegex(
            text,
            r"eq\s+\(\.Params\.tocEndLevel\s*\|\s*default\s+0\)\s+2",
        )
        # 官方方法：Fragments.ToHTML start=2 end=2 ordered=false
        self.assertRegex(
            text,
            r"\.Fragments\.ToHTML\s+2\s+2\s+false",
        )
        self.assertIn(".TableOfContents", text)
        # 禁止再手写 Headings 顶层过滤（曾导致游记 0 链接）
        self.assertNotIn(".Fragments.Headings", text)


class TestTocScopeLive(unittest.TestCase):
    def test_live_toc_anchor_levels(self) -> None:
        base = (_BASE_URL or "").rstrip("/")
        self.assertTrue(base, "live 模式需要 --base-url")
        for path, expected in LIVE_CASES:
            url = base + path
            with self.subTest(url=url, expected=expected):
                try:
                    html = fetch(url)
                except urllib.error.URLError as exc:
                    self.fail(f"无法抓取 {url}: {exc}")
                got = parse_toc_level_counts(html)
                self.assertEqual(
                    got,
                    expected,
                    f"{url} 目录锚点→正文 h2/h3/h4 计数不符：got={got} expected={expected}",
                )


def load_tests(
    loader: unittest.TestLoader,
    tests: unittest.TestSuite,
    pattern: str | None,
) -> unittest.TestSuite:
    suite = unittest.TestSuite()
    suite.addTests(loader.loadTestsFromTestCase(TestTocAnchorValidation))
    suite.addTests(loader.loadTestsFromTestCase(TestTocScopeStatic))
    if _BASE_URL:
        suite.addTests(loader.loadTestsFromTestCase(TestTocScopeLive))
    return suite


def main(argv: list[str] | None = None) -> bool:
    global _BASE_URL
    parser = argparse.ArgumentParser(description="TOC 作用域静态/live 契约测试")
    parser.add_argument(
        "--base-url",
        default=None,
        help="若给定（如 http://127.0.0.1:1399），额外抓四篇页做 live 计数校验",
    )
    args, unknown = parser.parse_known_args(argv)
    _BASE_URL = args.base_url
    result = unittest.main(argv=[sys.argv[0], *unknown], exit=False).result
    return bool(result and result.wasSuccessful())


if __name__ == "__main__":
    sys.exit(0 if main() else 1)
