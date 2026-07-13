(() => {
  const PROXY_BASE = '/api/proxy?url=';

  // ── DOM refs ──
  const urlBar = document.getElementById('url-bar');
  const btnBack = document.getElementById('btn-back');
  const btnForward = document.getElementById('btn-forward');
  const btnRefresh = document.getElementById('btn-refresh');
  const btnHome = document.getElementById('btn-home');
  const viewport = document.getElementById('viewport');
  const contentFrame = document.getElementById('content-frame');
  const welcomeScreen = document.getElementById('welcome-screen');
  const loadingBar = document.getElementById('loading-bar');
  const statusText = document.getElementById('status-text');
  const lockIcon = document.getElementById('lock-icon');

  // ── State ──
  const navHistory = [];
  let historyIndex = -1;
  let currentUrl = '';
  let shadow = null;

  // ── Init shadow DOM for isolation ──
  function initShadow() {
    if (!shadow) {
      shadow = contentFrame.attachShadow({ mode: 'open' });
      // Global reset inside shadow so proxied pages have a clean slate
      const resetStyle = document.createElement('style');
      resetStyle.textContent = `
        :host { all: initial; }
        *, *::before, *::after { box-sizing: border-box; }
      `;
      shadow.appendChild(resetStyle);
    }
    return shadow;
  }

  // ── Helpers ──
  function normalizeUrl(input) {
    let url = input.trim();
    if (!url) return '';
    if (!/^[a-zA-Z]+:\/\//.test(url)) {
      if (url.includes('.') && !url.includes(' ')) {
        url = 'https://' + url;
      } else {
        url = 'https://www.google.com/search?q=' + encodeURIComponent(url);
      }
    }
    return url;
  }

  function getDisplayUrl(url) {
    try {
      const u = new URL(url);
      return u.hostname + u.pathname + u.search;
    } catch {
      return url;
    }
  }

  function proxyUrl(url) {
    return PROXY_BASE + encodeURIComponent(url);
  }

  function setStatus(text) {
    statusText.textContent = text;
  }

  function showLoading() {
    loadingBar.style.display = 'block';
    setStatus('Loading...');
  }

  function hideLoading() {
    loadingBar.style.display = 'none';
  }

  function updateNavButtons() {
    btnBack.disabled = historyIndex <= 0;
    btnForward.disabled = historyIndex >= navHistory.length - 1;
  }

  function updateLockIcon(url) {
    try {
      lockIcon.textContent = new URL(url).protocol === 'https:' ? '🔒' : '⚠️';
    } catch {
      lockIcon.textContent = '🔒';
    }
  }

  // ── Navigation ──
  async function navigateTo(url, addToHistory = true) {
    url = normalizeUrl(url);
    if (!url) return;

    showLoading();
    urlBar.value = getDisplayUrl(url);
    updateLockIcon(url);

    if (addToHistory) {
      // Trim forward history
      navHistory.splice(historyIndex + 1);
      navHistory.push(url);
      historyIndex = navHistory.length - 1;
      window.history.pushState({ url }, '', '#proxy-' + encodeURIComponent(url));
      updateNavButtons();
    }

    try {
      const resp = await fetch(proxyUrl(url));
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

      const html = await resp.text();
      const proxiedUrl = resp.headers.get('X-Proxy-URL') || url;

      currentUrl = proxiedUrl;
      urlBar.value = getDisplayUrl(proxiedUrl);
      updateLockIcon(proxiedUrl);

      renderHtml(html, proxiedUrl);
      setStatus(getDisplayUrl(proxiedUrl));
    } catch (err) {
      renderError(url, err.message);
    } finally {
      hideLoading();
    }
  }

  function renderHtml(html, baseUrl) {
    welcomeScreen.style.display = 'none';
    contentFrame.style.display = 'block';
    const root = initShadow();

    // Clear previous content (keep the reset style)
    while (root.childNodes.length > 1) {
      root.removeChild(root.lastChild);
    }

    // Edge function rewrites all URLs to absolute proxy paths
    const container = document.createElement('div');
    container.id = 'page-content';
    container.innerHTML = html;
    root.appendChild(container);

    // Inject event listeners inside shadow DOM
    interceptNavigation(root, baseUrl);
    interceptForms(root, baseUrl);

    // Scroll to top
    contentFrame.scrollTop = 0;
  }

  function renderError(url, message) {
    welcomeScreen.style.display = 'none';
    contentFrame.style.display = 'block';
    const root = initShadow();

    while (root.childNodes.length > 1) {
      root.removeChild(root.lastChild);
    }

    root.innerHTML = `
      <style>
        body { font-family: sans-serif; padding: 40px; color: #333; }
        h2 { color: #d32f2f; }
        .url { color: #666; word-break: break-all; font-family: monospace; font-size: 13px; }
      </style>
      <div>
        <h2>Failed to load page</h2>
        <p class="url">${url}</p>
        <p>${message}</p>
        <p style="margin-top:16px;color:#888;">The site may block proxy requests or the URL may be invalid.</p>
      </div>
    `;
    setStatus('Error');
  }

  // ── Navigation interception ──
  function interceptNavigation(root, baseUrl) {
    root.addEventListener('click', (e) => {
      const path = e.composedPath();
      const anchor = path.find((el) => el.tagName === 'A');
      if (!anchor) return;

      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;

      e.preventDefault();

      let targetUrl;
      // Edge function rewrites href to /api/proxy?url=<encoded>
      if (href.startsWith('/api/proxy?url=')) {
        targetUrl = decodeURIComponent(href.slice('/api/proxy?url='.length));
      } else {
        try {
          targetUrl = new URL(href, baseUrl).href;
        } catch {
          return;
        }
      }

      navigateTo(targetUrl);
    });
  }

  function interceptForms(root, baseUrl) {
    root.addEventListener('submit', (e) => {
      e.preventDefault();

      const form = e.composedPath().find((el) => el.tagName === 'FORM');
      if (!form) return;

      const method = (form.getAttribute('method') || 'GET').toUpperCase();
      let action = form.getAttribute('action') || baseUrl;
      if (action.startsWith('/api/proxy?url=')) {
        action = decodeURIComponent(action.slice('/api/proxy?url='.length));
      } else {
        try {
          action = new URL(action, baseUrl).href;
        } catch {
          return;
        }
      }

      const formData = new FormData(form);
      const params = new URLSearchParams();

      for (const [key, value] of formData.entries()) {
        if (value instanceof File) continue;
        params.append(key, value);
      }

      const sep = action.includes('?') ? '&' : '?';
      navigateTo(action + sep + params.toString());
    });
  }

  // ── URL bar ──
  urlBar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      navigateTo(urlBar.value);
    }
  });

  urlBar.addEventListener('focus', () => {
    urlBar.select();
  });

  // ── Nav buttons ──
  btnBack.addEventListener('click', () => {
    if (historyIndex > 0) {
      historyIndex--;
      const url = navHistory[historyIndex];
      updateNavButtons();
      navigateTo(url, false);
    }
  });

  btnForward.addEventListener('click', () => {
    if (historyIndex < navHistory.length - 1) {
      historyIndex++;
      const url = navHistory[historyIndex];
      updateNavButtons();
      navigateTo(url, false);
    }
  });

  btnRefresh.addEventListener('click', () => {
    if (currentUrl) {
      navigateTo(currentUrl, true);
    }
  });

  btnHome.addEventListener('click', () => {
    welcomeScreen.style.display = 'flex';
    contentFrame.style.display = 'none';
    urlBar.value = '';
    currentUrl = '';
    setStatus('');
  });

  // ── Quick links ──
  document.querySelectorAll('.quick-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateTo(btn.dataset.url);
    });
  });

  // ── Browser back/forward ──
  window.addEventListener('popstate', (e) => {
    if (e.state && e.state.url) {
      const url = e.state.url;
      // Find in history or add
      const idx = navHistory.indexOf(url);
      if (idx !== -1) {
        historyIndex = idx;
      } else {
        navHistory.splice(historyIndex + 1, 0, url);
        historyIndex = navHistory.length - 1;
      }
      updateNavButtons();
      navigateTo(url, false);
    }
  });

  // Set initial state
  window.history.replaceState({ url: '' }, '', window.location.pathname);
})();
