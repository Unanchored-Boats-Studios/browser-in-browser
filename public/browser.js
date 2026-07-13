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

  // ── Init shadow DOM for style isolation ──
  function initShadow() {
    if (!shadow) {
      shadow = contentFrame.attachShadow({ mode: 'open' });
      const resetStyle = document.createElement('style');
      resetStyle.textContent = `
        :host {
          display: block;
          width: 100%;
          height: 100%;
          overflow: auto;
          background: #fff;
          color: #000;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        }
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
      lockIcon.textContent = new URL(url).protocol === 'https:' ? '\uD83D\uDD12' : '\u26A0\uFE0F';
    } catch {
      lockIcon.textContent = '\uD83D\uDD12';
    }
  }

  // ── CSS inlining: fetch <link> stylesheets and inject as <style> ──
  async function inlineStylesheets(root, baseUrl) {
    const links = root.querySelectorAll('link[rel="stylesheet"]');
    const fetches = Array.from(links).map(async (link) => {
      const href = link.getAttribute('href');
      if (!href) return null;

      let cssUrl;
      if (href.startsWith('/api/proxy?url=')) {
        cssUrl = decodeURIComponent(href.slice('/api/proxy?url='.length));
      } else {
        try {
          cssUrl = new URL(href, baseUrl).href;
        } catch {
          return null;
        }
      }

      try {
        const resp = await fetch(proxyUrl(cssUrl));
        if (!resp.ok) return null;
        let css = await resp.text();
        // Rewrite any url() inside the CSS that somehow weren't caught
        css = css.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, (m, ref) => {
          if (ref.startsWith('data:') || ref.startsWith('#') || ref.startsWith('/api/proxy')) return m;
          try {
            const abs = new URL(ref, cssUrl).href;
            return `url(/api/proxy?url=${encodeURIComponent(abs)})`;
          } catch {
            return m;
          }
        });
        return { link, css };
      } catch {
        return null;
      }
    });

    const results = await Promise.allSettled(fetches);
    const styleEl = document.createElement('style');
    let combined = '';
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) {
        combined += r.value.css + '\n';
        r.value.link.remove();
      }
    }
    if (combined) {
      styleEl.textContent = combined;
      root.insertBefore(styleEl, root.firstChild.nextSibling || null);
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

      await renderHtml(html, proxiedUrl);
      setStatus(getDisplayUrl(proxiedUrl));
    } catch (err) {
      renderError(url, err.message);
    } finally {
      hideLoading();
    }
  }

  async function renderHtml(html, baseUrl) {
    welcomeScreen.style.display = 'none';
    contentFrame.style.display = 'block';
    const root = initShadow();

    while (root.childNodes.length > 1) {
      root.removeChild(root.lastChild);
    }

    const container = document.createElement('div');
    container.id = 'page-content';
    container.innerHTML = html;
    root.appendChild(container);

    // Fetch <link> CSS and inline as <style> for reliability in shadow DOM
    await inlineStylesheets(container, baseUrl);

    interceptNavigation(root, baseUrl);
    interceptForms(root, baseUrl);

    contentFrame.scrollTop = 0;
  }

  function renderError(url, message) {
    welcomeScreen.style.display = 'none';
    contentFrame.style.display = 'block';
    const root = initShadow();

    while (root.childNodes.length > 1) {
      root.removeChild(root.lastChild);
    }

    const container = document.createElement('div');
    container.innerHTML = `
      <style>
        .error-page { font-family: sans-serif; padding: 40px; color: #333; }
        .error-page h2 { color: #d32f2f; }
        .error-page .url { color: #666; word-break: break-all; font-family: monospace; font-size: 13px; }
      </style>
      <div class="error-page">
        <h2>Failed to load page</h2>
        <p class="url">${url}</p>
        <p>${message}</p>
        <p style="margin-top:16px;color:#888;">The site may block proxy requests or the URL may be invalid.</p>
      </div>
    `;
    root.appendChild(container);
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

  window.history.replaceState({ url: '' }, '', window.location.pathname);
})();
