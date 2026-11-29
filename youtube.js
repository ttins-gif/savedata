const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const LOCAL_YTDLP = path.join(__dirname, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const YTDLP_BIN = fs.existsSync(LOCAL_YTDLP) ? LOCAL_YTDLP : 'yt-dlp';
const FFMPEG_BIN = 'ffmpeg';

// Cache resolved direct URLs for 20 minutes
const streamUrlCache = new Map();
const CACHE_TTL_MS = 20 * 60 * 1000;

function extractVideoId(input) {
  if (!input) return null;
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.replace(/^\//, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (u.searchParams.get('v')) {
      const id = u.searchParams.get('v');
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    const shorts = u.pathname.match(/\/(?:shorts|embed|live)\/([a-zA-Z0-9_-]{11})/);
    if (shorts) return shorts[1];
  } catch {
    return null;
  }
  return null;
}

function formatDuration(sec) {
  if (!sec || !Number.isFinite(sec)) return '';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function runYtDlp(args, timeoutMs = 25000) {
  const bin = fs.existsSync(LOCAL_YTDLP) ? LOCAL_YTDLP : YTDLP_BIN;
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(stderr?.trim() || err.message || 'yt-dlp lỗi'));
        }
        resolve(stdout);
      }
    );
  });
}

async function searchYouTube(query, limit = 12) {
  const out = await runYtDlp([
    '--flat-playlist',
    '--dump-single-json',
    '--no-warnings',
    `ytsearch${limit}:${query}`,
  ]);
  const parsed = JSON.parse(out);
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return entries
    .filter((e) => e && e.id)
    .map((e) => {
      const thumb = `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`;
      return {
        id: e.id,
        title: e.title || 'Không có tiêu đề',
        channel: e.channel || e.uploader || '',
        duration: e.duration || 0,
        durationText: formatDuration(e.duration),
        views: e.view_count || 0,
        thumbUrl: `/api/img?url=${encodeURIComponent(thumb)}&w=320&q=35`,
      };
    });
}

async function getVideoInfo(videoId) {
  const out = await runYtDlp([
    '--dump-single-json',
    '--no-warnings',
    '--no-playlist',
    `https://www.youtube.com/watch?v=${videoId}`,
  ]);
  const data = JSON.parse(out);
  const duration = data.duration || 0;
  const thumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  return {
    id: videoId,
    title: data.title || 'YouTube Video',
    channel: data.channel || data.uploader || '',
    duration,
    durationText: formatDuration(duration),
    views: data.view_count || 0,
    thumbUrl: `/api/img?url=${encodeURIComponent(thumb)}&w=480&q=40`,
    estimatesMB: {
      audio32: Math.max(0.2, Math.round(((duration * 4.5) / 1024) * 10) / 10),
      audio64: Math.max(0.4, Math.round(((duration * 8.5) / 1024) * 10) / 10),
      v144: Math.max(0.8, Math.round(((duration * 14) / 1024) * 10) / 10),
      v240: Math.max(1.5, Math.round(((duration * 26) / 1024) * 10) / 10),
      v360: Math.max(2.5, Math.round(((duration * 45) / 1024) * 10) / 10),
      orig1080: Math.max(5, Math.round(((duration * 250) / 1024) * 10) / 10),
    },
  };
}

async function resolveDirectUrls(videoId, isAudioOnly, maxHeight) {
  const key = `${videoId}|${isAudioOnly ? 'audio' : maxHeight}`;
  const cached = streamUrlCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.urls;
  }

  const formatSelector = isAudioOnly
    ? 'bestaudio[protocol=https][ext=webm]/bestaudio[protocol=https]/bestaudio/best'
    : `bestvideo[height<=${maxHeight}][protocol=https]+bestaudio[protocol=https]/best[height<=${maxHeight}][protocol=https]/bestvideo[height<=${maxHeight}]+bestaudio/best`;

  const out = await runYtDlp([
    '-f',
    formatSelector,
    '-g',
    '--no-warnings',
    '--no-playlist',
    `https://www.youtube.com/watch?v=${videoId}`,
  ]);

  const urls = out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!urls.length) {
    throw new Error('Không lấy được luồng phát từ YouTube');
  }

  streamUrlCache.set(key, { urls, at: Date.now() });
  return urls;
}

function createYouTubeRouter(stats) {
  const express = require('express');
  const router = express.Router();

  router.get('/search', async (req, res) => {
    const q = (req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'Thiếu từ khóa tìm kiếm' });

    const directId = extractVideoId(q);
    if (directId) {
      try {
        const info = await getVideoInfo(directId);
        return res.json({ items: [info], directId });
      } catch (err) {
        return res.status(502).json({ error: err.message });
      }
    }

    try {
      const items = await searchYouTube(q, 12);
      res.json({ items });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  router.get('/info', async (req, res) => {
    const id = extractVideoId(req.query.id || req.query.url);
    if (!id) return res.status(400).json({ error: 'Link hoặc ID YouTube không hợp lệ' });
    try {
      const info = await getVideoInfo(id);
      res.json(info);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  router.get('/stream', async (req, res) => {
    const id = extractVideoId(req.query.id || req.query.url);
    const preset = req.query.preset || 'audio32';
    if (!id) return res.status(400).send('ID YouTube không hợp lệ');

    const isAudio = preset === 'audio32' || preset === 'audio64';
    const maxHeight =
      preset === 'v144' ? 144 :
      preset === 'v240' ? 240 :
      preset === 'v360' ? 360 :
      preset === 'v720' ? 720 : 1080;

    let urls;
    try {
      urls = await resolveDirectUrls(id, isAudio, maxHeight);
    } catch (err) {
      return res.status(502).send(err.message);
    }

    let ffArgs;
    if (preset === 'audio32') {
      res.set('Content-Type', 'audio/ogg');
      ffArgs = [
        '-reconnect', '1',
        '-reconnect_streamed', '1',
        '-reconnect_delay_max', '5',
        '-i', urls[0],
        '-vn',
        '-c:a', 'libopus',
        '-b:a', '32k',
        '-ac', '1',
        '-vbr', 'on',
        '-f', 'ogg',
        'pipe:1',
      ];
    } else if (preset === 'audio64') {
      res.set('Content-Type', 'audio/ogg');
      ffArgs = [
        '-reconnect', '1',
        '-reconnect_streamed', '1',
        '-reconnect_delay_max', '5',
        '-i', urls[0],
        '-vn',
        '-c:a', 'libopus',
        '-b:a', '64k',
        '-vbr', 'on',
        '-f', 'ogg',
        'pipe:1',
      ];
    } else {
      res.set('Content-Type', 'video/mp4');
      const vBitrate =
        preset === 'v144' ? '75k' :
        preset === 'v240' ? '150k' :
        preset === 'v360' ? '280k' :
        preset === 'v720' ? '450k' : '750k';
      const aBitrate = preset === 'v144' ? '32k' : '48k';
      const bufSize = preset === 'v1080' ? '1200k' : preset === 'v720' ? '800k' : '300k';
      const scaleH = maxHeight;
      const inputArgs =
        urls.length >= 2
          ? [
              '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', urls[0],
              '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', urls[1],
              '-map', '0:v:0', '-map', '1:a:0',
            ]
          : [
              '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', urls[0],
            ];
      ffArgs = [
        ...inputArgs,
        '-vf', `scale=-2:${scaleH}`,
        '-pix_fmt', 'yuv420p',
        '-c:v', 'libx264',
        '-profile:v', 'baseline',
        '-level', '3.1',
        '-preset', 'ultrafast',
        '-tune', 'zerolatency',
        '-g', '48',
        '-b:v', vBitrate,
        '-maxrate', vBitrate,
        '-bufsize', bufSize,
        '-r', preset === 'v144' ? '20' : '24',
        '-c:a', 'aac',
        '-b:a', aBitrate,
        '-ac', preset === 'v144' ? '1' : '2',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-frag_duration', '1000000',
        '-f', 'mp4',
        'pipe:1',
      ];
    }

    res.set('Cache-Control', 'no-store');
    const ff = spawn(FFMPEG_BIN, ['-hide_banner', '-loglevel', 'error', ...ffArgs], {
      windowsHide: true,
    });

    // Multiplier vs typical 1080p YouTube (~350-450 KB/s)
    const savingRatio =
      preset === 'audio32' ? 55 :
      preset === 'audio64' ? 28 :
      preset === 'v144' ? 18 :
      preset === 'v240' ? 10 :
      preset === 'v360' ? 6 :
      preset === 'v720' ? 4.5 : 3.5;

    ff.stdout.on('data', (chunk) => {
      stats.compressedBytes += chunk.length;
      stats.originalBytes += chunk.length * savingRatio;
    });

    ff.stdout.pipe(res);

    ff.on('error', () => {
      if (!res.headersSent) res.status(502).end();
    });

    res.on('close', () => {
      if (!res.writableEnded && !ff.killed) ff.kill('SIGKILL');
    });
  });

  return router;
}

module.exports = { createYouTubeRouter };
