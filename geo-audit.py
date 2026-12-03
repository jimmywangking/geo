#!/usr/bin/env python3
"""
GEO 就绪度自检工具
用法: python3 geo-audit.py <URL> [--json]
示例: python3 geo-audit.py https://borongda-ai.app.workbuddy.host/
      python3 geo-audit.py https://borongda-ai.app.workbuddy.host/ --json
"""
import json, re, ssl, sys, time, urllib.request, urllib.parse, urllib.error
import xml.etree.ElementTree as ET
from dataclasses import dataclass, asdict
from typing import Any

# ── 常量 ──
UA = "Mozilla/5.0 (compatible; GEO-Audit/1.0)"
TIMEOUT = 10
MAX_PAGES = 12

# 48 项规则定义
RULES = [
    # ── crawl: 抓取与索引 (13 项, 权重 71) ──
    ("https",         4,  "全站 HTTPS",            "crawl"),
    ("robots",        6,  "robots.txt 存在",        "crawl"),
    ("ai_crawl",     16,  "robots 放开 AI 爬虫",    "crawl"),
    ("llm_decl",      8,  "robots 声明 LLM 内容",   "crawl"),
    ("sm_decl",       4,  "robots 含 Sitemap 指令", "crawl"),
    ("sitemap",       6,  "sitemap.xml 有效",       "crawl"),
    ("media_sm",      5,  "媒体 sitemap",           "crawl"),
    ("tdk",           5,  "TDK 完整",               "crawl"),
    ("cn_bots",       3,  "中国 AI 爬虫白名单",     "crawl"),
    ("ssr",           5,  "服务端渲染 (JSON-LD)",   "crawl"),
    ("page_size",     3,  "页面体积 < 1MB",         "crawl"),
    ("index_conflict",4,  "无 noindex/canonical 冲突","crawl"),
    ("dead_links",    2,  "外链可达性 (抽样)",      "crawl"),

    # ── protocol: 机器可读协议 (8 项, 权重 47) ──
    ("llms",         16,  "llms.txt 合规",          "protocol"),
    ("llms_full",     6,  "llms-full.txt 存在",     "protocol"),
    ("llms_fresh",    3,  "llms.txt 新鲜度标注",    "protocol"),
    ("md_twin",       8,  "Markdown 孪生通道",      "protocol"),
    ("md_sitemap",    3,  "Markdown sitemap",       "protocol"),
    ("agents_md",     4,  "AGENTS.md 智能体指令",   "protocol"),
    ("agent_disc",    4,  "Agent 发现协议",         "protocol"),
    ("content_sig",   3,  "Content-Signal 声明",    "protocol"),

    # ── semantic: 语义与内容 (10 项, 权重 42) ──
    ("semantic",      5,  "语义结构 (单一 H1)",     "semantic"),
    ("faq_block",     5,  "FAQ 内容区块",           "semantic"),
    ("img_alt",       5,  "图片 alt 覆盖",          "semantic"),
    ("q_headings",    4,  "问答式标题",             "semantic"),
    ("answer_capsule",4,  "直接答案胶囊",           "semantic"),
    ("struct_density",3,  "结构化呈现密度",         "semantic"),
    ("internal_links",3,  "内部链接",              "semantic"),
    ("faq_hub",       5,  "FAQ 专题聚合",           "semantic"),
    ("contrast_table",4,  "对比/参数表",            "semantic"),
    ("content_depth", 4,  "正文深度",               "semantic"),

    # ── entity: 实体与图谱 (8 项, 权重 53) ──
    ("jsonld",       10,  "JSON-LD 结构化数据",     "entity"),
    ("geo_schema",   10,  "GEO 相关 Schema",        "entity"),
    ("jsonld_valid",  6,  "JSON-LD 语法有效",       "entity"),
    ("article_ld",    6,  "Article Schema",         "entity"),
    ("person_ld",     4,  "Person 实体 + sameAs",   "entity"),
    ("geo_ext",       5,  "GEO 扩展 Schema",        "entity"),
    ("trust_schema",  4,  "信任类 Schema",          "entity"),
    ("entity_graph",  8,  "实体图谱 (@graph)",      "entity"),

    # ── trust: 证据与可信 (9 项, 权重 41) ──
    ("freshness",     4,  "内容新鲜度",             "trust"),
    ("stat_density",  4,  "数字密度",               "trust"),
    ("cite_density",  4,  "权威引文密度",           "trust"),
    ("quote_density", 4,  "专家引语密度",           "trust"),
    ("readability",   4,  "可读性",                 "trust"),
    ("cn_filing",     6,  "ICP + 公安备案",         "trust"),
    ("author",        5,  "可见作者",               "trust"),
    ("third_party",   5,  "第三方背书",             "trust"),
    ("provenance",    5,  "数据来源标注",           "trust"),
]
TOTAL_WEIGHT = sum(r[1] for r in RULES)  # 254

GROUP_LABELS = {
    "crawl": "抓取与索引", "protocol": "机器可读协议",
    "semantic": "语义与内容", "entity": "实体与图谱", "trust": "证据与可信",
}

# ── HTTP 工具 ──
def http_get(url, timeout=TIMEOUT):
    """GET 并返回 (status, body_bytes, headers_dict)。异常返回 None。"""
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        body = e.read() if e.fp else b""
        return e.code, body, dict(e.headers)
    except Exception:
        return None

def normalize_url(url):
    """确保 URL 有 scheme，补 / 尾部。"""
    url = url.strip()
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    parsed = urllib.parse.urlparse(url)
    if not parsed.path:
        url = url.rstrip("/") + "/"
    return url

# ── 抓取目标站 ──
@dataclass
class FetchResult:
    url: str
    status: int | None
    body: bytes
    headers: dict
    robots_text: str
    sitemap_urls: list[str]
    llms_txt: str
    llms_full_txt: str

def fetch_site(base_url):
    """抓取目标站的核心文件。"""
    base = normalize_url(base_url)
    parsed = urllib.parse.urlparse(base)
    host = parsed.netloc

    # 首页 HTML
    st, body, hdrs = http_get(base)
    html = body.decode("utf-8", errors="replace") if st == 200 else ""

    # robots.txt
    st_r, body_r, _ = http_get(f"{parsed.scheme}://{host}/robots.txt")
    robots = body_r.decode("utf-8", errors="replace") if st_r == 200 else ""

    # sitemap.xml
    sitemap_urls = []
    if re.search(r"sitemap", robots, re.I):
        sm_match = re.search(r"sitemap:\s*(\S+)", robots, re.I)
        sm_url = sm_match.group(1) if sm_match else f"{parsed.scheme}://{host}/sitemap.xml"
    else:
        sm_url = f"{parsed.scheme}://{host}/sitemap.xml"
    st_s, body_s, _ = http_get(sm_url)
    if st_s == 200:
        try:
            root = ET.fromstring(body_s)
            ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
            for u in root.findall(".//sm:url/sm:loc", ns):
                sitemap_urls.append(u.text or "")
            if not sitemap_urls:
                for u in root.findall(".//url/loc"):
                    sitemap_urls.append(u.text or "")
        except ET.ParseError:
            pass

    # llms.txt
    st_l, body_l, _ = http_get(f"{parsed.scheme}://{host}/llms.txt")
    llms_txt = body_l.decode("utf-8", errors="replace") if st_l == 200 else ""

    # llms-full.txt
    st_lf, body_lf, _ = http_get(f"{parsed.scheme}://{host}/llms-full.txt")
    llms_full = body_lf.decode("utf-8", errors="replace") if st_lf == 200 else ""

    return FetchResult(base, st, body, hdrs, robots, sitemap_urls, llms_txt, llms_full)

# ── 各维度检测函数 ──

def check_crawl(f, html):
    r = {}
    parsed = urllib.parse.urlparse(f.url)
    # https
    r["https"] = parsed.scheme == "https"
    # robots
    r["robots"] = bool(f.robots_text.strip())
    # ai_crawl: 检查是否 Disallow 了 AI 爬虫
    ai_bots = ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended"]
    lines = [l for l in f.robots_text.lower().splitlines() if not l.startswith("#")]
    ai_disallowed = any(
        l.startswith("disallow") and len(l) > 8 and
        any(b.lower() in f.robots_text for b in ai_bots)
        and not re.search(rf"user-agent:\s*{b.lower()}\s*\n(?:.+\n)*?allow", f.robots_text, re.I)
        for b in ai_bots
    )
    has_ai_allow = any(
        b.lower() in f.robots_text.lower() and "disallow:" not in
        f.robots_text.lower().split(b.lower())[1:2][0].split("\nuser-agent")[0]
        for b in ai_bots if b.lower() in f.robots_text.lower()
    )
    r["ai_crawl"] = not ai_disallowed and (has_ai_allow or not any(b.lower() in f.robots_text.lower() for b in ai_bots))
    # llm_decl
    r["llm_decl"] = bool(re.search(r"llm-content|llm-full-content|llms", f.robots_text, re.I))
    # sm_decl
    r["sm_decl"] = bool(re.search(r"^sitemap:", f.robots_text, re.I | re.M))
    # sitemap
    r["sitemap"] = len(f.sitemap_urls) > 0
    # media_sm
    media_sm = any("image" in u.lower() or "video" in u.lower() for u in f.sitemap_urls)
    r["media_sm"] = media_sm
    # tdk
    has_title = bool(re.search(r"<title[^>]*>.*?</title>", html, re.S))
    has_desc = bool(re.search(r'<meta[^>]*name=["\']description["\'][^>]*content', html, re.I))
    has_canon = bool(re.search(r'<link[^>]*rel=["\']canonical["\']', html, re.I))
    r["tdk"] = has_title and has_desc and has_canon
    # cn_bots
    r["cn_bots"] = bool(re.search(r"baiduspider|sogou|360", f.robots_text, re.I))
    # ssr
    r["ssr"] = bool(re.search(r'<script[^>]*application/ld\+json', html, re.I))
    # page_size
    r["page_size"] = len(f.body) < 1_000_000
    # index_conflict
    noindex = bool(re.search(r'<meta[^>]*name=["\']robots["\'][^>]*noindex', html, re.I))
    r["index_conflict"] = not noindex
    # dead_links (抽样 5 条)
    external = re.findall(r'href="(https?://(?!' + re.escape(parsed.netloc) + r')[^"]+)"', html)
    alive = 0
    sample = external[:5]
    for u in sample:
        st2, _, _ = http_get(u)
        if st2 is not None and 200 <= st2 < 400:
            alive += 1
    r["dead_links"] = alive >= max(1, len(sample) - 1) if sample else True
    return r

def check_protocol(f):
    r = {}
    parsed = urllib.parse.urlparse(f.url)
    host = parsed.netloc
    # llms.txt
    has_llms = bool(f.llms_txt.strip())
    has_h1 = bool(re.search(r"^# ", f.llms_txt, re.M))
    has_blockquote = bool(re.search(r"^> ", f.llms_txt, re.M))
    r["llms"] = has_llms and has_h1 and has_blockquote
    # llms-full
    r["llms_full"] = bool(f.llms_full_txt.strip())
    # llms_fresh
    r["llms_fresh"] = bool(re.search(r"updated|last.modified|新鲜", f.llms_txt, re.I))
    # md_twin: 检查 .md 孪生
    page_md_urls = [u.replace(".html", ".md") for u in f.sitemap_urls if u.endswith(".html")]
    md_ok = False
    for mu in page_md_urls[:3]:
        st, _, _ = http_get(mu)
        if st == 200:
            md_ok = True
            break
    r["md_twin"] = md_ok
    # md_sitemap
    r["md_sitemap"] = bool(re.search(r"\.md\b", f.llms_txt))
    # AGENTS.md
    st_a, body_a, _ = http_get(f"{parsed.scheme}://{host}/AGENTS.md")
    r["agents_md"] = st_a == 200 and len(body_a) > 10
    # agent_disc
    st_w, _, _ = http_get(f"{parsed.scheme}://{host}/.well-known/agent.json")
    r["agent_disc"] = st_w == 200
    # content_sig
    r["content_sig"] = bool(re.search(r"content-signal", f.robots_text, re.I))
    return r

def check_semantic(html, f):
    r = {}
    # semantic: 单一 H1
    h1_count = len(re.findall(r"<h1[\s>]", html, re.I))
    r["semantic"] = h1_count == 1
    # faq_block
    r["faq_block"] = bool(re.search(r"faq|常见问题|问答|Q&A", html, re.I))
    # img_alt
    imgs = re.findall(r"<img\b[^>]*>", html, re.I)
    imgs_with_alt = [i for i in imgs if re.search(r'alt=["\'][^"\']+["\']', i, re.I)]
    total_imgs = len(imgs)
    r["img_alt"] = (len(imgs_with_alt) / total_imgs >= 0.8) if total_imgs > 0 else False
    # q_headings (heuristic)
    h_tags = re.findall(r"<h[1-6][^>]*>(.*?)</h[1-6]>", html, re.I | re.S)
    h_flat = [re.sub(r"<[^>]+>", "", h).strip() for h in h_tags]
    question_words = ["什么", "如何", "怎么", "为什么", "是否", "能否", "which", "how", "what", "why", "can"]
    q_count = sum(1 for h in h_flat if any(w.lower() in h.lower() for w in question_words))
    r["q_headings"] = q_count >= 2
    # answer_capsule (heuristic)
    r["answer_capsule"] = bool(re.search(r'class=["\'][^"\']*(capsule|answer|summary|abstract)[^"\']*["\']', html, re.I))
    # struct_density (heuristic)
    h_count = len(h_tags)
    li_count = len(re.findall(r"<li[\s>]", html, re.I))
    table_count = len(re.findall(r"<table[\s>]", html, re.I))
    r["struct_density"] = (h_count + li_count // 5 + table_count) >= 10
    # internal_links
    internal = re.findall(r'href=["\'](/[^"\']*|' + re.escape(f.url.split("?")[0].rstrip("/")) + r'[^"\']*)["\']', html)
    r["internal_links"] = len(internal) >= 3
    # faq_hub
    r["faq_hub"] = len(re.findall(r"faq|常见问题", html, re.I)) >= 2 or bool(re.search(r'href=["\'][^"\']*faq', html, re.I))
    # contrast_table
    r["contrast_table"] = bool(re.search(r"对比|比较|comparison|vs\.", html, re.I))
    # content_depth
    text_only = re.sub(r"<script[^>]*>.*?</script>", "", html, flags=re.S | re.I)
    text_only = re.sub(r"<style[^>]*>.*?</style>", "", text_only, flags=re.S | re.I)
    text_only = re.sub(r"<[^>]+>", " ", text_only)
    text_len = len(re.sub(r"\s+", "", text_only))
    r["content_depth"] = text_len >= 500
    return r

def check_entity(html, f):
    r = {}
    # 提取所有 JSON-LD block
    jsonlds = re.findall(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', html, re.I | re.S)
    jsonld_blocks = []
    valid_blocks = []
    for raw in jsonlds:
        try:
            data = json.loads(raw.strip())
            jsonld_blocks.append(data)
            valid_blocks.append(data)
        except json.JSONDecodeError:
            pass

    # jsonld
    r["jsonld"] = len(jsonld_blocks) > 0
    # geo_schema
    all_types = set()
    for b in jsonld_blocks:
        if isinstance(b, dict):
            t = b.get("@type", "")
            if t: all_types.add(t)
            if "@graph" in b:
                for item in b.get("@graph", []):
                    if isinstance(item, dict):
                        t2 = item.get("@type", "")
                        if t2: all_types.add(t2)
        elif isinstance(b, list):
            for item in b:
                if isinstance(item, dict):
                    t = item.get("@type", "")
                    if t: all_types.add(t)
    geo_types = {"FAQPage", "Organization", "BreadcrumbList", "WebSite"}
    r["geo_schema"] = bool(all_types & geo_types)
    # jsonld_valid
    r["jsonld_valid"] = len(valid_blocks) == len(jsonlds) and len(jsonld_blocks) > 0
    # article_ld
    r["article_ld"] = "Article" in all_types or "TechArticle" in all_types
    # person_ld
    has_person = "Person" in all_types
    has_sameas = bool(re.search(r"sameAs", raw_str(jsonld_blocks), re.I))
    r["person_ld"] = has_person and has_sameas
    # geo_ext
    ext_types = {"HowTo", "QAPage", "ClaimReview", "HowToStep"}
    r["geo_ext"] = bool(all_types & ext_types)
    # trust_schema
    trust_types = {"Product", "Offer", "Review", "Rating"}
    r["trust_schema"] = bool(all_types & trust_types)
    # entity_graph
    r["entity_graph"] = bool(re.search(r"@graph", raw_str(jsonld_blocks)))

def raw_str(obj):
    return json.dumps(obj, ensure_ascii=False)

def check_trust(html, f):
    r = {}
    parsed = urllib.parse.urlparse(f.url)
    # freshness
    r["freshness"] = bool(re.search(r'dateModified|modified_time|最后更新|更新日期', html, re.I))
    # stat_density (heuristic)
    text = re.sub(r"<[^>]+>", "", html)
    digits = len(re.findall(r"\d", text))
    text_len = len(re.sub(r"\s", "", text))
    r["stat_density"] = text_len > 0 and (digits / text_len) >= 0.005
    # cite_density (heuristic)
    ext_links = re.findall(r'href="(https?://(?!' + re.escape(parsed.netloc) + r')[^"]+)"', html)
    r["cite_density"] = len(ext_links) >= 2
    # quote_density (heuristic)
    r["quote_density"] = bool(re.search(r"[「「\"“].*?[」」\"”].{10,}", html))
    # readability (heuristic: 平均句长)
    text = re.sub(r"<[^>]+>", " ", html)
    sentences = [s for s in re.split(r"[。！？.!?\n]", text) if len(s.strip()) > 5]
    avg_len = sum(len(s) for s in sentences) / len(sentences) if sentences else 999
    r["readability"] = avg_len < 80
    # cn_filing
    r["cn_filing"] = bool(re.search(r"beian\.miit\.gov\.cn|公安备案|ICP备", html, re.I))
    # author
    has_author = bool(re.search(r'<meta[^>]*name=["\']author["\']|class=["\'][^"\']*author[^"\']*["\']|作者', html, re.I))
    r["author"] = has_author
    # third_party (heuristic)
    r["third_party"] = bool(re.search(r"奖项|认证|报告|背书|award|certif|endorse", html, re.I))
    # provenance (heuristic)
    r["provenance"] = bool(re.search(r"数据来自|来源|source|引用|cite|reference", html, re.I))
    return r

# ── 汇总 ──
def run_audit(url):
    url = normalize_url(url)
    print(f"正在审计 {url} ...", file=sys.stderr)
    f = fetch_site(url)
    html = f.body.decode("utf-8", errors="replace") if f.status == 200 else ""

    checks = {
        "crawl": check_crawl(f, html),
        "protocol": check_protocol(f),
        "semantic": check_semantic(html, f),
        "entity": check_entity(html, f),
        "trust": check_trust(html, f),
    }

    results = []
    counts = {"pass": 0, "partial": 0, "fail": 0, "na": 0}
    for rid, weight, name, group in RULES:
        status = checks[group].get(rid, False)
        # dead_links 和 q_headings 等启发式项算 partial 而非 fail
        if rid in ("dead_links", "q_headings", "stat_density", "cite_density",
                    "quote_density", "readability", "third_party", "provenance",
                    "contrast_table", "content_depth") and not status:
            s = "partial"
        else:
            s = "pass" if status else "fail"
        results.append({
            "id": rid, "name": name, "weight": weight,
            "status": s, "group": group,
            "heuristic": rid in ("dead_links", "q_headings", "answer_capsule",
                                  "stat_density", "cite_density", "quote_density",
                                  "readability", "third_party", "provenance",
                                  "contrast_table", "content_depth", "struct_density"),
        })
        counts[s] += 1

    got = sum(r["weight"] for r in results if r["status"] == "pass") + \
          sum(r["weight"] // 2 for r in results if r["status"] == "partial")
    total_w = sum(r["weight"] for r in results)
    score = int(100 * got / total_w) if total_w else 0

    # 分组小分
    groups = {}
    for g, label in GROUP_LABELS.items():
        gr = [r for r in results if r["group"] == g]
        tw = sum(r["weight"] for r in gr)
        gg = sum(r["weight"] for r in gr if r["status"] == "pass") + \
             sum(r["weight"] // 2 for r in gr if r["status"] == "partial")
        groups[g] = {"label": label, "score": int(100 * gg / tw) if tw else 0, "items": gr}

    return {
        "target": url, "mode": "single", "score": score,
        "counts": counts, "groups": groups, "results": results,
    }

def print_report(data):
    s = data["score"]
    color = "🟢" if s >= 80 else ("🟡" if s >= 50 else "🔴")
    print(f"\n{color} GEO 就绪度: {s}/100  (已优化 {data['counts']['pass']} / 部分 {data['counts']['partial']} / 未 {data['counts']['fail']})\n")
    print("─" * 60)
    for g, info in data["groups"].items():
        bar = "█" * (info["score"] // 5) + "░" * (20 - info["score"] // 5)
        print(f"  {info['label']:<10} {bar} {info['score']}")
        for r in info["items"]:
            mark = "✓" if r["status"] == "pass" else ("◐" if r["status"] == "partial" else "✗")
            h = " [估]" if r.get("heuristic") else ""
            print(f"    {mark} {r['name']}{h}")
    print("─" * 60)
    # 优化建议
    fails = [r for r in data["results"] if r["status"] in ("fail", "partial")]
    if fails:
        print("\n📋 优先改进项:")
        for r in sorted(fails, key=lambda x: -x["weight"])[:10]:
            print(f"  - {r['name']} (权重 {r['weight']})")
    else:
        print("\n✅ 全部通过，GEO 基建完善。")

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法: python3 geo-audit.py <URL> [--json]")
        sys.exit(1)
    target = sys.argv[1]
    as_json = "--json" in sys.argv
    result = run_audit(target)
    if as_json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print_report(result)
