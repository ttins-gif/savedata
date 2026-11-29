const express = require('express');
const compression = require('compression');
const cheerio = require('cheerio');
const sharp = require('sharp');
const path = require('path');
const dns = require('dns').promises;
const net = require('net');
const { createYouTubeRouter } = require('./youtube');

const app = express();
const PORT = Number(process.env.PORT) || 3456;
const ACCESS_PIN = (process.env.ACCESS_PIN || '').trim();
const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';

// In-memory stats
const stats = {
  originalBytes: 0,
  compressedBytes: 0,
  pagesLoaded: 0,
  imagesCompressed: 0,
  adsBlocked: 0,
  startedAt: Date.now(),
};

// Simple bounded in-memory image cache (max 80 images)
const imgCache = new Map();
const MAX_IMG_CACHE = 80;

function setImgCache(key, value) {
  if (imgCache.size >= MAX_IMG_CACHE) {
    const firstKey = imgCache.keys().next().value;
    imgCache.delete(firstKey);
  }
  imgCache.set(key, value);
}

// Common ad & tracker domains to block before downloading
const AD_DOMAINS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  'adservice.google.com',
  'facebook.net',
  'connect.facebook.net',
  'taboola.com',
  'outbrain.com',
  'criteo.com',
  'criteo.net',
  'adnxs.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'amazon-adsystem.com',
  'mgid.com',
  'adsrvr.org',
  'scorecardresearch.com',
  'quantserve.com',
  'hotjar.com',
  'clarity.ms',
  'tiktok.com/i18n/pixel',
  'analytics.',
  'admicro.vn',
  'adtima.vn',
  'eclick.vn',
  'ants.vn',
  'novanet.vn',
  'polyad.net',
];

function isBlockedUrl(urlStr) {
  if (!urlStr) return false;
  const lower = urlStr.toLowerCase();
  return AD_DOMAINS.some((domain) => lower.includes(domain));
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 0) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
  }
  return false;
}

async function validatePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL không hợp lệ');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Chỉ hỗ trợ giao thức HTTP và HTTPS');
  }
  const hostname = parsed.hostname;
  if (hostname === 'localhost' || hostname.endsWith('.local')) {
    throw new Error('Không cho phép truy cập địa chỉ nội bộ');
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error('Không cho phép truy cập IP nội bộ');
    }
    return parsed.toString();
  }
  try {
    const lookup = await dns.lookup(hostname);
    if (isPrivateIp(lookup.address)) {
      throw new Error('Không cho phép truy cập IP nội bộ');
    }
  } catch (err) {
    if (err.message.includes('Không cho phép')) throw err;
    // Allow fetch to surface DNS error cleanly
  }
  return parsed.toString();
}

function resolveUrl(base, relative) {
  if (!relative) return null;
  const trimmed = relative.trim();
  if (
    !trimmed ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('#')
  ) {
    return null;
  }
  try {
    return new URL(trimmed, base).toString();
  } catch {
    return null;
  }
}

function buildQueryParams(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      sp.set(k, String(v));
    }
  }
  return sp.toString();
}

// Enable Brotli/Gzip compression on all responses
app.use(compression({ level: 6 }));
app.use(express.json());

// Optional PIN middleware for API routes
app.use('/api', (req, res, next) => {
  if (!ACCESS_PIN || req.path === '/auth-check') return next();
  const pin = req.headers['x-access-pin'] || req.query.pin;
  if (pin !== ACCESS_PIN) {
    return res.status(401).json({ error: 'Cần nhập mã PIN để sử dụng Home Proxy' });
  }
  next();
});

// Serve static PWA frontend
app.use(express.static(path.join(__dirname, 'public')));

// Dedicated YouTube Ultra-Saver API
app.use('/api/yt', createYouTubeRouter(stats));

app.get('/api/auth-check', (req, res) => {
  const pin = req.headers['x-access-pin'] || req.query.pin || '';
  res.json({
    pinRequired: Boolean(ACCESS_PIN),
    authenticated: !ACCESS_PIN || pin === ACCESS_PIN,
  });
});

app.get('/api/stats', (req, res) => {
  const savedBytes = Math.max(0, stats.originalBytes - stats.compressedBytes);
  const savedPercent =
    stats.originalBytes > 0 ? Math.round((savedBytes / stats.originalBytes) * 1000) / 10 : 0;
  res.json({
    ...stats,
    savedBytes,
    savedPercent,
  });
});

app.post('/api/stats/reset', (req, res) => {
  stats.originalBytes = 0;
  stats.compressedBytes = 0;
  stats.pagesLoaded = 0;
  stats.imagesCompressed = 0;
  stats.adsBlocked = 0;
  stats.startedAt = Date.now();
  res.json({ ok: true });
});

// Image Compression Endpoint (Home Server -> Sharp -> WebP -> Phone)
app.get('/api/img', async (req, res) => {
  const rawUrl = req.query.url;
  const maxWidth = Math.min(1200, Math.max(120, Number(req.query.w) || 720));
  const quality = Math.min(85, Math.max(15, Number(req.query.q) || 45));
  const grayscale = req.query.gray === '1';

  if (!rawUrl || isBlockedUrl(rawUrl)) {
    stats.adsBlocked += 1;
    return res.status(204).end();
  }

  let targetUrl;
  try {
    targetUrl = await validatePublicUrl(rawUrl);
  } catch (err) {
    return res.status(400).send(err.message);
  }

  const cacheKey = `${targetUrl}|${maxWidth}|${quality}|${grayscale ? 1 : 0}`;
  if (imgCache.has(cacheKey)) {
    const cached = imgCache.get(cacheKey);
    res.set('Content-Type', cached.contentType);
    res.set('Cache-Control', 'public, max-age=3600');
    res.set('X-WiFiRemote-Cache', 'HIT');
    return res.send(cached.buffer);
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const response = await fetch(targetUrl, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!response.ok) {
      return res.status(response.status).end();
    }

    const contentType = response.headers.get('content-type') || '';
    const originalBuf = Buffer.from(await response.arrayBuffer());
    const originalSize = originalBuf.length;

    // SVG: pass through (gzipped by express compression)
    if (contentType.includes('svg')) {
      stats.originalBytes += originalSize;
      stats.compressedBytes += Math.round(originalSize * 0.5);
      res.set('Content-Type', 'image/svg+xml');
      res.set('Cache-Control', 'public, max-age=3600');
      return res.send(originalBuf);
    }

    let pipeline = sharp(originalBuf, { animated: false })
      .rotate()
      .resize({ width: maxWidth, withoutEnlargement: true });

    if (grayscale) {
      pipeline = pipeline.grayscale();
    }

    const compressedBuf = await pipeline.webp({ quality, effort: 2 }).toBuffer();
    const finalBuf = compressedBuf.length < originalSize ? compressedBuf : originalBuf;
    const finalType = compressedBuf.length < originalSize ? 'image/webp' : contentType || 'image/jpeg';

    stats.originalBytes += originalSize;
    stats.compressedBytes += finalBuf.length;
    stats.imagesCompressed += 1;

    setImgCache(cacheKey, { buffer: finalBuf, contentType: finalType });

    res.set('Content-Type', finalType);
    res.set('Cache-Control', 'public, max-age=3600');
    res.set('X-Original-Bytes', String(originalSize));
    res.set('X-Compressed-Bytes', String(finalBuf.length));
    res.send(finalBuf);
  } catch {
    res.status(502).end();
  }
});

// CSS Proxy & Minifier Endpoint
app.get('/api/css', async (req, res) => {
  const rawUrl = req.query.url;
  const mode = req.query.mode || 'balanced';
  const maxWidth = Math.min(1200, Math.max(120, Number(req.query.w) || 720));
  const quality = Math.min(85, Math.max(15, Number(req.query.q) || 45));
  const grayscale = req.query.gray === '1' ? '1' : '0';
  const pin = req.query.pin || '';

  if (!rawUrl || isBlockedUrl(rawUrl)) {
    stats.adsBlocked += 1;
    res.set('Content-Type', 'text/css; charset=utf-8');
    return res.send('');
  }

  let targetUrl;
  try {
    targetUrl = await validatePublicUrl(rawUrl);
  } catch {
    return res.status(400).send('');
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const response = await fetch(targetUrl, {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!response.ok) {
      return res.status(response.status).send('');
    }

    let css = await response.text();
    const originalSize = Buffer.byteLength(css, 'utf8');

    // Strip comments
    css = css.replace(/\/\*[\s\S]*?\*\//g, '');
    // Strip heavy web fonts in extreme mode
    if (mode === 'extreme') {
      css = css.replace(/@font-face\s*\{[^}]*\}/gi, '');
    }
    // Rewrite url(...) for background images
    css = css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, quote, assetPath) => {
      if (assetPath.startsWith('data:')) return match;
      const abs = resolveUrl(targetUrl, assetPath);
      if (!abs) return match;
      if (/\.(woff2?|ttf|eot|otf)(\?|$)/i.test(abs)) {
        return mode === 'extreme' ? 'none' : match;
      }
      if (/\.(png|jpe?g|gif|webp|bmp|avif)(\?|$)/i.test(abs)) {
        const qs = buildQueryParams({ url: abs, w: maxWidth, q: quality, gray: grayscale, pin });
        return `url("/api/img?${qs}")`;
      }
      return match;
    });
    // Basic whitespace minification
    css = css.replace(/\s{2,}/g, ' ').trim();

    const compressedSize = Buffer.byteLength(css, 'utf8');
    stats.originalBytes += originalSize;
    // Estimate ~35% transfer size after Brotli/Gzip
    stats.compressedBytes += Math.round(compressedSize * 0.35);

    res.set('Content-Type', 'text/css; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=1800');
    res.send(css);
  } catch {
    res.set('Content-Type', 'text/css; charset=utf-8');
    res.send('');
  }
});

// Main HTML Compression Proxy Endpoint
app.get('/api/proxy', async (req, res) => {
  const rawUrl = req.query.url;
  const mode = ['balanced', 'extreme', 'text'].includes(req.query.mode) ? req.query.mode : 'balanced';
  const quality = Math.min(85, Math.max(15, Number(req.query.q) || (mode === 'extreme' ? 28 : 45)));
  const maxWidth = Math.min(1200, Math.max(160, Number(req.query.w) || (mode === 'extreme' ? 480 : 720)));
  const grayscale = req.query.gray === '1' ? '1' : '0';
  const pin = req.query.pin || '';

  if (!rawUrl) {
    return res.status(400).send('Thiếu tham số url');
  }

  let targetUrl;
  try {
    targetUrl = await validatePublicUrl(rawUrl);
  } catch (err) {
    return res.status(400).send(renderErrorPage(rawUrl, err.message));
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const response = await fetch(targetUrl, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(timer);

    const finalUrl = response.url || targetUrl;
    const contentType = response.headers.get('content-type') || 'text/html';

    // If the URL points directly to an image, redirect to /api/img
    if (contentType.startsWith('image/')) {
      const qs = buildQueryParams({ url: finalUrl, w: maxWidth, q: quality, gray: grayscale, pin });
      return res.redirect(`/api/img?${qs}`);
    }

    const html = await response.text();
    const originalSize = Buffer.byteLength(html, 'utf8');
    const $ = cheerio.load(html);

    // Always remove ad/tracker elements
    $('script, iframe, ins, noscript').each((_, el) => {
      const $el = $(el);
      const src = $el.attr('src') || $el.attr('data-src') || '';
      const cls = ($el.attr('class') || '').toLowerCase();
      const id = ($el.attr('id') || '').toLowerCase();

      if (
        isBlockedUrl(src) ||
        cls.includes('adsbygoogle') ||
        cls.includes('ad-banner') ||
        id.includes('google_ads')
      ) {
        $el.remove();
        stats.adsBlocked += 1;
      }
    });

    // Remove CSP meta tags so our rewritten assets & bridge script work cleanly
    $('meta[http-equiv="Content-Security-Policy"]').remove();

    let outputHtml;

    if (mode === 'text') {
      // TEXT-ONLY MODE: Ultra-light reader view (~85-95% data saved)
      const title = $('title').first().text().trim() || finalUrl;
      $('script, style, nav, footer, aside, iframe, video, audio, svg, canvas, form, img, picture, figure').remove();

      const mainContainer = $('article').first().length
        ? $('article').first()
        : $('main').first().length
        ? $('main').first()
        : $('body');

      // Rewrite links inside text mode
      mainContainer.find('a[href]').each((_, el) => {
        const abs = resolveUrl(finalUrl, $(el).attr('href'));
        if (abs) {
          $(el).attr('href', abs);
          $(el).attr('data-wr-link', abs);
        }
      });

      const cleanBody = mainContainer.html() || '<p>Không trích xuất được nội dung văn bản.</p>';
      outputHtml = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; line-height: 1.65; max-width: 720px; margin: 0 auto; padding: 16px; background: #111827; color: #e5e7eb; font-size: 16px; }
    h1, h2, h3 { color: #f9fafb; line-height: 1.3; }
    a { color: #60a5fa; text-decoration: underline; word-break: break-word; }
    p { margin: 0.8em 0; }
    .wr-badge { font-size: 12px; color: #34d399; background: #064e3b; padding: 6px 10px; border-radius: 8px; margin-bottom: 16px; display: inline-block; }
  </style>
</head>
<body>
  <div class="wr-badge">Chế độ Chỉ đọc chữ • Siêu tiết kiệm 4G</div>
  <h1>${escapeHtml(title)}</h1>
  ${cleanBody}
  ${getBridgeScript(finalUrl)}
</body>
</html>`;
    } else {
      // BALANCED or EXTREME mode
      if (mode === 'extreme') {
        $('script, video, audio, iframe, object, embed, source[type^="video"]').remove();
      } else {
        // In balanced mode, strip heavy inline/external tracking scripts & preload hints
        $('link[rel="preload"], link[rel="prefetch"], link[rel="dns-prefetch"]').remove();
        $('script[src]').each((_, el) => {
          const src = $(el).attr('src') || '';
          const abs = resolveUrl(finalUrl, src);
          if (!abs || isBlockedUrl(abs)) {
            $(el).remove();
            stats.adsBlocked += 1;
          } else {
            $(el).attr('src', abs);
          }
        });
      }

      // Rewrite CSS links through /api/css
      $('link[rel="stylesheet"]').each((_, el) => {
        const href = $(el).attr('href');
        const abs = resolveUrl(finalUrl, href);
        if (!abs || isBlockedUrl(abs)) {
          $(el).remove();
          return;
        }
        const qs = buildQueryParams({ url: abs, mode, w: maxWidth, q: quality, gray: grayscale, pin });
        $(el).attr('href', `/api/css?${qs}`);
      });

      // Rewrite images through /api/img
      $('img').each((_, el) => {
        const $el = $(el);
        const rawSrc =
          $el.attr('data-src') ||
          $el.attr('data-original') ||
          $el.attr('data-lazy-src') ||
          $el.attr('src');

        // Remove srcset so browser doesn't bypass our compressor
        $el.removeAttr('srcset');
        $el.removeAttr('data-srcset');
        $el.attr('loading', 'lazy');

        const abs = resolveUrl(finalUrl, rawSrc);
        if (!abs || isBlockedUrl(abs)) {
          $el.remove();
          stats.adsBlocked += 1;
          return;
        }
        const qs = buildQueryParams({ url: abs, w: maxWidth, q: quality, gray: grayscale, pin });
        $el.attr('src', `/api/img?${qs}`);
      });

      // Remove <picture><source> srcset so <img> compressed version is used
      $('picture source').remove();

      // Rewrite links so clicking navigates through WiFiRemote
      $('a[href]').each((_, el) => {
        const abs = resolveUrl(finalUrl, $(el).attr('href'));
        if (abs) {
          $(el).attr('href', abs);
          $(el).attr('data-wr-link', abs);
        }
      });

      // Inject base mobile viewport & navigation bridge
      if (!$('meta[name="viewport"]').length) {
        $('head').prepend('<meta name="viewport" content="width=device-width, initial-scale=1.0" />');
      }
      $('head').append('<style>img { max-width: 100% !important; height: auto !important; }</style>');
      $('body').append(getBridgeScript(finalUrl));

      outputHtml = $.html();
    }

    const processedSize = Buffer.byteLength(outputHtml, 'utf8');
    stats.originalBytes += originalSize;
    // Estimate transferred bytes after Brotli/Gzip (~30% of HTML text)
    stats.compressedBytes += Math.round(processedSize * 0.3);
    stats.pagesLoaded += 1;

    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('X-Final-Url', finalUrl);
    res.send(outputHtml);
  } catch (err) {
    res.status(502).send(renderErrorPage(targetUrl, err.message || 'Không thể tải trang web này'));
  }
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderErrorPage(url, message) {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 90vh; margin: 0; padding: 20px; text-align: center; }
    .card { background: #1e293b; padding: 24px; border-radius: 16px; max-width: 420px; width: 100%; }
    h2 { margin-top: 0; color: #f87171; }
    p { color: #cbd5e1; word-break: break-word; }
  </style>
</head>
<body>
  <div class="card">
    <h2>Không tải được trang</h2>
    <p>${escapeHtml(message)}</p>
    <p style="font-size:13px;color:#94a3b8;">${escapeHtml(url)}</p>
  </div>
</body>
</html>`;
}

function getBridgeScript(currentUrl) {
  return `<script>
(function() {
  try {
    window.parent.postMessage({ type: 'wifiremote:loaded', url: ${JSON.stringify(currentUrl)}, title: document.title || '' }, '*');
    document.addEventListener('click', function(e) {
      var a = e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('data-wr-link') || a.href;
      if (!href || href.startsWith('javascript:') || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
      e.preventDefault();
      window.parent.postMessage({ type: 'wifiremote:navigate', url: href }, '*');
    }, true);
  } catch (err) {}
})();
</script>`;
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🚀 WiFiRemote Home Compression Proxy đang chạy tại:`);
  console.log(`   - Local:   http://localhost:${PORT}`);
  if (ACCESS_PIN) {
    console.log(`   - Bảo mật: Đã bật mã PIN`);
  }
  console.log(`   - Sẵn sàng nén dữ liệu tiết kiệm 4G!\n`);
});
