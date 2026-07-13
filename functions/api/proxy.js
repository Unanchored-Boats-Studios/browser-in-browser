const BLOCKED_PROTOCOLS = ['file:', 'ftp:', 'javascript:', 'data:'];

function resolveUrl(href, base) {
  try {
    return new URL(href, base).href;
  } catch {
    return null;
  }
}

function rewriteHtmlUrls(html, pageUrl) {
  // Strip <script> tags for safety
  html = html.replace(/<script[\s\S]*?<\/script>/gi, '<!-- script removed -->');

  // Rewrite common URL attributes (resolve relative → absolute → proxy)
  const attrRe = /(href|src|action|poster|background|srcset)\s*=\s*["']([^"']*)["']/gi;
  html = html.replace(attrRe, (match, attr, value) => {
    const trimmed = value.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('#') || trimmed.startsWith('javascript:')) {
      return match;
    }
    // srcset needs special handling
    if (attr === 'srcset') {
      const rewritten = trimmed.split(',').map(entry => {
        const parts = entry.trim().split(/\s+/);
        if (parts[0]) {
          const abs = resolveUrl(parts[0], pageUrl);
          if (abs) parts[0] = `/api/proxy?url=${encodeURIComponent(abs)}`;
        }
        return parts.join(' ');
      }).join(', ');
      return `srcset="${rewritten}"`;
    }
    const abs = resolveUrl(value, pageUrl);
    if (!abs) return match;
    return `${attr}="/api/proxy?url=${encodeURIComponent(abs)}"`;
  });

  // Rewrite CSS url() references in inline styles and style attributes
  html = html.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, (match, ref) => {
    if (ref.startsWith('data:') || ref.startsWith('#')) return match;
    const abs = resolveUrl(ref, pageUrl);
    if (!abs) return match;
    return `url(/api/proxy?url=${encodeURIComponent(abs)})`;
  });

  return html;
}

function rewriteCssUrls(css, cssUrl) {
  // Rewrite url() references
  css = css.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, (match, ref) => {
    if (ref.startsWith('data:') || ref.startsWith('#')) return match;
    const abs = resolveUrl(ref, cssUrl);
    if (!abs) return match;
    return `url(/api/proxy?url=${encodeURIComponent(abs)})`;
  });
  // Rewrite @import "..." and @import url("...")
  css = css.replace(/@import\s+(?:url\(\s*["']?([^"')]+)["']?\s*\)|["']([^"']+)["'])/gi, (match, ref1, ref2) => {
    const ref = ref1 || ref2;
    if (!ref || ref.startsWith('data:')) return match;
    const abs = resolveUrl(ref, cssUrl);
    if (!abs) return match;
    return `@import url(/api/proxy?url=${encodeURIComponent(abs)})`;
  });
  return css;
}

export async function onRequest(context) {
  const req = context.request;
  const url = new URL(req.url);

  // CORS headers for everything
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': '*',
  };

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const targetUrl = url.searchParams.get('url');
  if (!targetUrl) {
    return new Response('Missing ?url= parameter', { status: 400, headers: corsHeaders });
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return new Response('Invalid URL', { status: 400, headers: corsHeaders });
  }

  if (BLOCKED_PROTOCOLS.includes(parsed.protocol)) {
    return new Response('Protocol not allowed', { status: 403, headers: corsHeaders });
  }

  try {
    const upstreamResp = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': req.headers.get('Accept') || '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
    });

    const contentType = upstreamResp.headers.get('Content-Type') || '';
    const newHeaders = new Headers(corsHeaders);
    newHeaders.set('Content-Type', contentType);
    newHeaders.set('X-Proxy-URL', targetUrl);

    if (contentType.includes('text/html')) {
      const html = await upstreamResp.text();
      const rewritten = rewriteHtmlUrls(html, targetUrl);
      return new Response(rewritten, { status: upstreamResp.status, headers: newHeaders });
    }

    if (contentType.includes('text/css')) {
      const css = await upstreamResp.text();
      const rewritten = rewriteCssUrls(css, targetUrl);
      return new Response(rewritten, { status: upstreamResp.status, headers: newHeaders });
    }

    // Pass through binary and other types as-is
    return new Response(upstreamResp.body, { status: upstreamResp.status, headers: newHeaders });
  } catch (err) {
    return new Response(`Proxy error: ${err.message}`, { status: 502, headers: corsHeaders });
  }
}
