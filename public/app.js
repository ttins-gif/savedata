(() => {
  const searchForm = document.getElementById('search-form');
  const searchInput = document.getElementById('search-input');
  const presetBtns = document.querySelectorAll('.preset-btn');
  const playerSection = document.getElementById('player-section');
  const playerBox = document.getElementById('player-box');
  const nowTitle = document.getElementById('now-title');
  const nowChannel = document.getElementById('now-channel');
  const nowEstimate = document.getElementById('now-estimate');
  const statusMsg = document.getElementById('status-msg');
  const emptyState = document.getElementById('empty-state');
  const resultsList = document.getElementById('results-list');
  const savingsText = document.getElementById('savings-text');

  const state = {
    preset: localStorage.getItem('yt_preset') || 'audio32',
    currentVideo: null,
    lastStatsKey: '',
  };

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 KB';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function showStatus(msg) {
    if (!msg) {
      statusMsg.classList.add('hidden');
      return;
    }
    statusMsg.textContent = msg;
    statusMsg.classList.remove('hidden');
  }

  function syncPresetUI() {
    presetBtns.forEach((b) => b.classList.toggle('active', b.dataset.preset === state.preset));
  }

  function presetLabel(preset) {
    switch (preset) {
      case 'audio32': return 'Opus 32kbps • Tiết kiệm ~98%';
      case 'audio64': return 'Opus 64kbps • Tiết kiệm ~97%';
      case 'v144': return 'Video 144p • Tiết kiệm ~95%';
      case 'v240': return 'Video 240p • Tiết kiệm ~90%';
      case 'v360': return 'Video 360p • Tiết kiệm ~85%';
      case 'v720': return 'Video 720p nén • Tiết kiệm ~80%';
      default: return 'Video 1080p nén • Tiết kiệm ~75%';
    }
  }

  function playVideo(video) {
    state.currentVideo = video;
    emptyState.classList.add('hidden');
    playerSection.classList.remove('hidden');
    nowTitle.textContent = video.title || 'YouTube Video';
    nowChannel.textContent = video.channel || '';
    nowEstimate.textContent = presetLabel(state.preset);

    const streamUrl = `/api/yt/stream?id=${encodeURIComponent(video.id)}&preset=${encodeURIComponent(state.preset)}`;
    const isAudio = state.preset === 'audio32' || state.preset === 'audio64';

    const playerTip = document.getElementById('player-tip');
    playerTip.textContent = '⏳ Đang tải & nén luồng từ máy chủ ở nhà (chờ 2–5 giây)...';

    if (isAudio) {
      playerBox.innerHTML = `
        <div class="audio-cover">
          <img src="${video.thumbUrl}" alt="" />
          <audio id="active-media" controls autoplay playsinline src="${streamUrl}"></audio>
        </div>
      `;
    } else {
      playerBox.innerHTML = `
        <video id="active-media" controls autoplay playsinline poster="${video.thumbUrl}" src="${streamUrl}"></video>
      `;
    }

    const media = document.getElementById('active-media');
    if (media) {
      media.addEventListener('playing', () => {
        playerTip.textContent = '✅ Đang phát (không quảng cáo • đã nén tiết kiệm 4G)';
      });
      media.addEventListener('error', () => {
        const code = media.error ? media.error.code : '?';
        playerTip.textContent = `❌ Lỗi phát luồng (mã ${code}). Hãy thử bấm lại hoặc đổi mức chất lượng.`;
      });
      media.play().catch(() => {
        playerTip.textContent = '▶ Đã sẵn sàng — bấm nút Play trên khung video để phát.';
      });
    }

    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: video.title || 'YouTube',
        artist: video.channel || 'WiFiRemote YT Saver',
      });
    }

    playerSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function doSearch(query) {
    const q = query.trim();
    if (!q) return;
    searchInput.value = q;
    showStatus('Đang tìm trên YouTube qua máy chủ ở nhà...');
    resultsList.innerHTML = '';

    try {
      const res = await fetch(`/api/yt/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tìm kiếm');

      showStatus('');
      emptyState.classList.add('hidden');

      const items = data.items || [];
      if (!items.length) {
        showStatus('Không tìm thấy video nào.');
        return;
      }

      // If user pasted a direct YouTube link, play it immediately
      if (data.directId && items[0]) {
        playVideo(items[0]);
      }

      items.forEach((item) => {
        const card = document.createElement('button');
        card.className = 'video-card';
        card.innerHTML = `
          <div class="thumb-wrap">
            <img src="${item.thumbUrl}" loading="lazy" alt="" />
            ${item.durationText ? `<span class="dur-badge">${item.durationText}</span>` : ''}
          </div>
          <div class="video-info">
            <div class="video-title"></div>
            <div class="video-channel"></div>
          </div>
        `;
        card.querySelector('.video-title').textContent = item.title;
        card.querySelector('.video-channel').textContent = item.channel;
        card.addEventListener('click', () => playVideo(item));
        resultsList.appendChild(card);
      });
    } catch (err) {
      showStatus(`Lỗi: ${err.message}`);
    }
  }

  async function refreshStats() {
    try {
      const res = await fetch('/api/stats');
      if (!res.ok) return;
      const data = await res.json();
      const key = `${data.savedBytes}|${data.savedPercent}`;
      if (key === state.lastStatsKey) return;
      state.lastStatsKey = key;
      savingsText.textContent = `Tiết kiệm ${formatBytes(data.savedBytes)} (${data.savedPercent}%)`;
    } catch {
      // ignore
    }
  }

  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    searchInput.blur();
    doSearch(searchInput.value);
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.preset = btn.dataset.preset;
      localStorage.setItem('yt_preset', state.preset);
      syncPresetUI();
      if (state.currentVideo) {
        playVideo(state.currentVideo);
      }
    });
  });

  document.querySelectorAll('.tag-btn').forEach((btn) => {
    btn.addEventListener('click', () => doSearch(btn.dataset.q));
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // PWA Install App button & modal
  const btnInstall = document.getElementById('btn-install');
  const installModal = document.getElementById('install-modal');
  const btnCloseInstall = document.getElementById('btn-close-install');
  const btnTriggerInstall = document.getElementById('btn-trigger-install');
  let deferredPrompt = null;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (btnTriggerInstall) btnTriggerInstall.classList.remove('hidden');
  });

  if (btnInstall && installModal) {
    btnInstall.addEventListener('click', () => {
      installModal.classList.remove('hidden');
    });
    btnCloseInstall.addEventListener('click', () => {
      installModal.classList.add('hidden');
    });
    installModal.addEventListener('click', (e) => {
      if (e.target === installModal) installModal.classList.add('hidden');
    });
  }

  if (btnTriggerInstall) {
    btnTriggerInstall.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      btnTriggerInstall.classList.add('hidden');
      installModal.classList.add('hidden');
    });
  }

  syncPresetUI();
  refreshStats();
  setInterval(refreshStats, 4000);
})();
