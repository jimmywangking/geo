/* 博荣达官网服务：静态文件托管 + GEO 抓取代理（同源，无需 CORS）
   部署需监听 process.env.PORT 并绑定 0.0.0.0。
   /fetch?url=... 仅作 GEO 体检抓取用，带 SSRF 防护与体积/超时限制。 */
'use strict';

const http = require('http');
const https = require('https');
const dns = require('dns');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const MAX_REDIRECT = 4;

/* 品牌体检批量抓取的滥用防护参数 */
const BRAND_MAX_URLS = 10;        // 单次最多 10 个链接（1 个官网 + 9 个证据）
const BRAND_RATE_WINDOW = 60000;  // 1 分钟窗口
const BRAND_RATE_MAX = 12;        // 同 IP 每窗口最多 12 次请求
const rateBuckets = new Map();    // ip -> { start, count }

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}
function rateAllowed(ip) {
  const now = Date.now();
  let b = rateBuckets.get(ip);
  if (!b || now - b.start > BRAND_RATE_WINDOW) {
    b = { start: now, count: 0 };
    rateBuckets.set(ip, b);
  }
  if (b.count >= BRAND_RATE_MAX) return false;
  b.count++;
  if (rateBuckets.size > 2000) {
    for (const [k, v] of rateBuckets) if (now - v.start > BRAND_RATE_WINDOW) rateBuckets.delete(k);
  }
  return true;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.woff': 'font/woff', '.woff2': 'font/woff2'
};

function json(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(obj));
}

function isPrivateIp(ip) {
  if (!ip) return true;
  const s = String(ip).toLowerCase();
  if (s === '::1' || s === '0.0.0.0' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80')) return true;
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return !/^[0-9a-f:.]+$/i.test(s);
  const a = +m[1], b = +m[2];
  if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return true;
  return false;
}

function resolvePublic(hostname) {
  return new Promise(function (resolve, reject) {
    dns.lookup(hostname, { all: true }, function (err, addrs) {
      if (err) return reject(new Error('域名解析失败'));
      if (!addrs || !addrs.length) return reject(new Error('域名无解析结果'));
      if (addrs.some(function (x) { return isPrivateIp(x.address); })) return reject(new Error('目标指向内网地址，已拒绝'));
      resolve(addrs[0].address);
    });
  });
}

/* 单次抓取：strict 为 false 时忽略证书错误（仅用于公开网页的最后兜底） */
function fetchSingle(urlString, redirectsLeft, strict) {
  return new Promise(function (resolve, reject) {
    let u;
    try { u = new URL(urlString); } catch (e) { return reject(new Error('网址格式不合法')); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('仅支持 http / https'));
    resolvePublic(u.hostname).then(function () {
      const lib = u.protocol === 'https:' ? https : http;
      const opts = {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; GEOReadinessAudit/1.0)',
          'Accept': 'text/html,text/plain,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        timeout: TIMEOUT_MS
      };
      if (!strict) opts.rejectUnauthorized = false;
      const req = lib.get(u, opts, function (res) {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          let next;
          try { next = new URL(res.headers.location, u).toString(); } catch (e) { return reject(new Error('跳转地址不合法')); }
          return fetchOnce(next, redirectsLeft - 1).then(resolve, reject);
        }
        const chunks = []; let size = 0;
        res.on('data', function (c) {
          size += c.length;
          if (size > MAX_BYTES) { req.destroy(); return reject(new Error('页面超过 3MB 上限')); }
          chunks.push(c);
        });
        res.on('end', function () {
          resolve({ ok: true, status: code, finalUrl: u.toString(), contentType: res.headers['content-type'] || '', body: Buffer.concat(chunks).toString('utf8'), strict: strict });
        });
        res.on('error', reject);
      });
      req.on('timeout', function () { req.destroy(new Error('抓取超时')); });
      req.on('error', reject);
    }).catch(reject);
  });
}

/* 候选地址：原地址 → www/裸域互换 → http 降级 → 忽略证书（最后兜底）。
   实测案例：sanmarkltd.com 裸域证书过期，www 子域正常。 */
function buildCandidates(raw) {
  let u;
  try { u = new URL(raw); } catch (e) { return [raw]; }
  const list = [];
  function add(s) { if (list.indexOf(s) < 0) list.push(s); }
  add(u.toString());
  const h = u.hostname;
  if (h.indexOf('www.') !== 0) {
    const alt = new URL(u.toString()); alt.hostname = 'www.' + h; add(alt.toString());
  } else {
    const alt = new URL(u.toString()); alt.hostname = h.replace(/^www\./, ''); add(alt.toString());
  }
  if (u.protocol === 'https:') {
    const httpU = new URL(u.toString()); httpU.protocol = 'http:'; add(httpU.toString());
  }
  return list;
}
function fetchOnce(urlString, redirectsLeft) {
  const candidates = buildCandidates(urlString);
  function tryAt(i) {
    if (i >= candidates.length) {
      /* 全部严格模式失败后，用原地址忽略证书再试一次 */
      return fetchSingle(candidates[0], redirectsLeft, false).catch(function (err) {
        throw new Error('所有地址均抓取失败：' + (err && err.message ? err.message : '未知错误'));
      });
    }
    return fetchSingle(candidates[i], redirectsLeft, true).catch(function () { return tryAt(i + 1); });
  }
  return tryAt(0);
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = path.normalize(path.join(ROOT, rel));
  if (target.indexOf(ROOT) !== 0) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(target, function (err, st) {
    if (err || !st.isFile()) {
      /* 单页兜底：未知路径回首页 */
      const fallback = path.join(ROOT, 'index.html');
      return fs.readFile(fallback, function (e2, buf) {
        if (e2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buf);
      });
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
  });
}

const server = http.createServer(function (req, res) {
  let u;
  try { u = new URL(req.url, 'http://localhost'); } catch (e) { res.writeHead(400); return res.end('Bad request'); }
  const pathname = u.pathname;

  if (pathname === '/fetch') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const target = u.searchParams.get('url');
    if (!target) return json(res, 400, { ok: false, error: '缺少 url 参数' });
    return fetchOnce(target, MAX_REDIRECT).then(function (out) {
      json(res, 200, out);
    }).catch(function (err) {
      json(res, 200, { ok: false, error: err && err.message ? err.message : '抓取失败' });
    });
  }
  /* 品牌体检：批量抓取官网 + 用户提供的站外证据链接，服务端做品牌名命中与结构化数据检测 */
  if (pathname === '/brand-fetch') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: '仅支持 POST' });
    if (!rateAllowed(getClientIp(req))) return json(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' });

    let raw = '';
    req.on('data', function (c) {
      raw += c;
      if (raw.length > 20000) req.destroy();
    });
    req.on('end', function () {
      let body;
      try { body = JSON.parse(raw); } catch (e) { return json(res, 400, { ok: false, error: '请求格式错误' }); }
      const brand = String(body.brand || '').trim().slice(0, 60);
      const product = String(body.product || '').trim().slice(0, 60);
      const siteUrl = String(body.siteUrl || '').trim().slice(0, 500);
      const evidence = Array.isArray(body.evidenceUrls)
        ? body.evidenceUrls.filter(function (x) { return typeof x === 'string' && x.trim(); }).slice(0, BRAND_MAX_URLS - 1)
        : [];
      if (!brand) return json(res, 400, { ok: false, error: '缺少品牌名' });
      if (!siteUrl) return json(res, 400, { ok: false, error: '缺少官网地址' });

      /* 品牌别名候选：全称 → 去公司后缀 → 去"牌"等尾缀 → 2-4 字核心词 */
      function brandAliases(b) {
        const out = [];
        function add(x) { x = String(x || '').trim(); if (x.length >= 2 && out.indexOf(x) < 0) out.push(x); }
        add(b);
        let s = b.replace(/(股份有限公司|有限责任公司|有限公司|集团|实业|科技|营养油脂|食品)/gi, '').trim();
        add(s);
        let s2 = s.replace(/牌$/i, '').trim();
        add(s2);
        if (s2.length > 4) add(s2.slice(0, 4));
        if (s2.length > 2) add(s2.slice(0, 2));
        return out;
      }
      const aliases = brandAliases(brand);

      function inspect(out, includeBody, forBrand) {
        const text = out.body.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
        const titleMatch = out.body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : '';
        const low = text.toLowerCase();
        /* 证据链接用用户输入的品牌名；官网用别名候选，取命中次数最多的那个 */
        const names = forBrand ? aliases : [brand];
        let best = { mention: false, mentionCount: 0, matched: '' };
        names.forEach(function (n) {
          const nl = n.toLowerCase();
          const c = low.split(nl).length - 1;
          if (c > best.mentionCount) best = { mention: c > 0, mentionCount: c, matched: n };
        });
        const o = {
          ok: true, url: out.finalUrl, status: out.status, title: title.slice(0, 200),
          mention: best.mention, mentionCount: best.mentionCount, matched: best.matched,
          hasJsonLd: /application\/ld\+json/i.test(out.body),
          hasCanonical: /rel=["']canonical["']/i.test(out.body),
          hasOg: /property=["']og:/i.test(out.body),
          length: out.body.length
        };
        if (!best.mention && forBrand) {
          /* 没命中时从标题猜一个可能的品牌名，供前端提示 */
          const guess = brandAliases(title)[0] || title.slice(0, 12);
          o.suggestion = guess && guess !== brand ? guess : '';
        }
        if (includeBody) o.body = out.body;
        return o;
      }
      function safeFetch(target, includeBody, forBrand) {
        return fetchOnce(target, MAX_REDIRECT).then(function (out) { return inspect(out, includeBody, forBrand); })
          .catch(function (err) { return { ok: false, url: target, error: err && err.message ? err.message : '抓取失败' }; });
      }

      Promise.all([
        safeFetch(siteUrl, true, true),
        Promise.all(evidence.map(function (t) { return safeFetch(t, false); }))
      ]).then(function (r) {
        json(res, 200, { ok: true, brand: brand, product: product, siteUrl: siteUrl, site: r[0], evidence: r[1] });
      });
    });
    return;
  }

  if (pathname === '/health') return json(res, 200, { ok: true, service: 'borongda-site', fetch: true, brandFetch: true });
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('Method not allowed'); }
  serveStatic(req, res, pathname);
});

server.listen(PORT, '0.0.0.0', function () {
  console.log('borongda-site listening on ' + PORT);
});
