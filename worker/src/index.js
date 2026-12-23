// Visit-summary relay: browser -> this Worker -> Discord webhook.
// The webhook URL lives only in the Worker secret DISCORD_WEBHOOK, never in the site.

const ALLOWED_ORIGINS = [
  'https://jaehyunjeong.com',
  'https://www.jaehyunjeong.com',
  'https://jjhdesign.github.io',
];

const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python|node-fetch|axios|go-http|java\//i;

const clip = (s, n) => String(s ?? '').slice(0, n);
// keep Discord markdown / mentions from being injected by visitor-controlled strings
const clean = (s, n) => clip(s, n).replace(/[`*_~|>\\@\r\n]/g, ' ').replace(/\s+/g, ' ').trim();

function flag(cc) {
  if (!/^[A-Z]{2}$/.test(cc || '')) return '🌐';
  return String.fromCodePoint(...[...cc].map(c => 0x1f1a5 + c.charCodeAt(0)));
}

function parseUA(ua) {
  const os =
    /iPhone|iPad|iPod/.test(ua) ? 'iOS' :
    /Android/.test(ua) ? 'Android' :
    /Windows/.test(ua) ? 'Windows' :
    /Mac OS X|Macintosh/.test(ua) ? 'Mac' :
    /Linux/.test(ua) ? 'Linux' : 'Unknown OS';
  const browser =
    /Edg\//.test(ua) ? 'Edge' :
    /OPR\/|Opera/.test(ua) ? 'Opera' :
    /SamsungBrowser/.test(ua) ? 'Samsung Internet' :
    /KAKAOTALK/i.test(ua) ? 'KakaoTalk' :
    /Instagram/i.test(ua) ? 'Instagram app' :
    /FBAN|FBAV/.test(ua) ? 'Facebook app' :
    /NAVER/i.test(ua) ? 'Naver' :
    /CriOS|Chrome\//.test(ua) ? 'Chrome' :
    /FxiOS|Firefox\//.test(ua) ? 'Firefox' :
    /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const icon = /iPhone|iPad|iPod|Android/.test(ua) ? '📱' : '💻';
  return { os, browser, icon };
}

function refLabel(ref, utm) {
  if (utm) return `utm:${clean(utm, 40)}`;
  if (!ref) return '직접 접속';
  try {
    const h = new URL(ref).hostname.replace(/^www\./, '');
    return h === 'jaehyunjeong.com' ? '내부 이동' : h;
  } catch { return '직접 접속'; }
}

function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m}:${String(s).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`;
}

function kst(d = new Date()) {
  const z = new Date(d.getTime() + 9 * 3600e3).toISOString();
  return `${z.slice(0, 10)} ${z.slice(11, 16)} KST`;
}

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = ALLOWED_ORIGINS.includes(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: allowed ? cors(origin) : {} });
    }
    if (request.method !== 'POST' || url.pathname !== '/v') {
      return new Response('ok', { status: 200 });
    }
    if (!allowed) return new Response('forbidden', { status: 403 });

    const ua = request.headers.get('User-Agent') || '';
    if (!ua || BOT_RE.test(ua)) return new Response(null, { status: 204, headers: cors(origin) });

    let d;
    try {
      const raw = await request.text();
      if (raw.length > 8000) return new Response('too large', { status: 413 });
      d = JSON.parse(raw);
    } catch {
      return new Response('bad request', { status: 400 });
    }
    if (!d || !Array.isArray(d.steps) || d.steps.length === 0) {
      return new Response(null, { status: 204, headers: cors(origin) });
    }

    // same session can send several summaries; cap spam per anonymous visitor id
    if (env.RATE) {
      const key = `r:${clip(d.vid, 32)}:${new Date().toISOString().slice(0, 13)}`;
      const n = parseInt((await env.RATE.get(key)) || '0', 10);
      if (n >= 10) return new Response(null, { status: 204, headers: cors(origin) });
      await env.RATE.put(key, String(n + 1), { expirationTtl: 3700 });
    }

    const cf = request.cf || {};
    const { os, browser, icon } = parseUA(ua);
    const place = [cf.city, cf.country === 'KR' ? '대한민국' : cf.country].filter(Boolean).join(', ') || '위치 불명';
    const isp = cf.asOrganization ? ` · ${clean(cf.asOrganization, 40)}` : '';
    const visits = Math.max(1, parseInt(d.n, 10) || 1);
    const badge = d.first ? '🆕 첫 방문' : `🔁 ${visits}번째 방문`;

    const steps = d.steps.slice(0, 40);
    const route = steps
      .map((s, i) => {
        // project screens show the project title; /work and /about/* keep their path
        const isProject = /^\/project\//.test(String(s.p));
        const label = (isProject ? clean(s.t, 40) || clean(s.p, 40) : clean(s.p, 40));
        return `${String(i + 1).padStart(2)}. ${label.padEnd(26)} ${fmtDur(s.s).padStart(5)}`.trimEnd();
      })
      .join('\n');
    const events = (Array.isArray(d.ev) ? d.ev : []).slice(0, 15).map(e => clean(e, 60));
    const eventLines = events.length ? '\n' + events.map(e => `    ${e}`).join('\n') : '';

    const total = fmtDur(d.total);
    const scroll = Number.isFinite(+d.scroll) ? `${Math.min(100, Math.max(0, Math.round(+d.scroll)))}%` : '-';
    const part = parseInt(d.part, 10) > 1 ? ` (이어서 #${parseInt(d.part, 10)})` : '';

    const color = d.first ? 0x2ecc71 : 0x3498db;
    const body = {
      allowed_mentions: { parse: [] },
      embeds: [{
        title: `🧭 방문 경로 요약${part}`,
        color,
        description:
          `📍 ${flag(cf.country)} ${clean(place, 60)}${isp}\n` +
          `${icon} ${os} · ${browser} · ${badge}\n` +
          `↩️ 유입: ${refLabel(d.ref, d.utm)}\n\n` +
          '```\n' + clip(route + eventLines, 1500) + '\n```\n' +
          `⏱️ 총 체류 ${total} · 스크롤 ${scroll}`,
        footer: { text: `${kst()} · ${clean(d.lang, 12)} · ${clean(d.tz, 30)}` },
      }],
    };

    const res = await fetch(env.DISCORD_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return new Response(null, { status: res.ok ? 204 : 502, headers: cors(origin) });
  },
};
