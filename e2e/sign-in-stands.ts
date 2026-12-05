// Local stand-ins of a site and its identity provider for sign-ins in a lent tab: the site on 127.0.0.1, the provider on
// localhost (another site). The site's session cookie `sid` carries an expiry (a day), as sign-ins on the web do: a
// profile kept on disk keeps such a cookie over a restart, but not a session cookie. Presses and keys reach the page,
// picked by its address, as real input.
import http from 'node:http';
import type { App } from './helpers.ts';

export interface SignInStands {
  site: string;
  idp: string;
  close: () => Promise<void>;
}

/** The site (127.0.0.1) and its identity provider (localhost, another site). */
export async function startSignInStands(): Promise<SignInStands> {
  let site = '';
  let idp = '';
  const html = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>button,input{display:block;margin:8px;font-size:18px;width:320px;height:36px}</style><body>${body}`;
  const cookie = (req: http.IncomingMessage, name: string) => (req.headers.cookie ?? '').split(';').map((part) => part.trim().split('=')).find(([key]) => key === name)?.[1] ?? null;
  const siteServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', site);
    if (url.pathname === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        html(
          'Site sign-in',
          `<p id="status">…</p>
<button id="popup">Continue with the provider</button>
<button id="noopener">Continue in a new tab</button>
<button id="redirect">Continue by leaving</button>
<input id="own" placeholder="Email or username">
<script>
async function status() { document.getElementById('status').textContent = (await (await fetch('/me')).json()).user ?? 'signed out'; }
status();
addEventListener('message', async (e) => {
  if (e.origin !== ${JSON.stringify(idp)} || !e.data || !e.data.code) return;
  await fetch('/callback?json=1&code=' + encodeURIComponent(e.data.code));
  status();
});
document.getElementById('popup').onclick = () => window.open(${JSON.stringify(idp)} + '/authorize?mode=popup', 'signin', 'width=480,height=640');
document.getElementById('noopener').onclick = () => window.open(${JSON.stringify(idp)} + '/authorize?mode=popup&tab', '_blank', 'noopener');
document.getElementById('redirect').onclick = () => { location.href = ${JSON.stringify(idp)} + '/authorize?mode=redirect&return=' + encodeURIComponent(location.origin + '/callback'); };
</script>`,
        ),
      );
    } else if (url.pathname === '/callback') {
      const set = `sid=${encodeURIComponent(url.searchParams.get('code') ?? '')}; Path=/; Max-Age=86400; SameSite=Lax; HttpOnly`;
      if (url.searchParams.get('json') === '1') res.writeHead(204, { 'Set-Cookie': set });
      else res.writeHead(302, { 'Set-Cookie': set, Location: '/login' });
      res.end();
    } else if (url.pathname === '/me') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ user: cookie(req, 'sid') }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const idpHandler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? '/', idp);
    if (url.pathname !== '/authorize') {
      res.writeHead(404);
      res.end();
      return;
    }
    const mode = url.searchParams.get('mode');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      html(
        'Provider sign-in',
        `<input id="user" placeholder="Email"><button id="go">Sign in</button><p id="out"></p>
<script>
document.getElementById('go').onclick = () => {
  const user = document.getElementById('user').value || 'nobody';
  document.cookie = 'idp_user=' + encodeURIComponent(user) + '; path=/; SameSite=Lax';
  const code = 'code-' + user;
  if (${JSON.stringify(mode)} === 'popup') {
    if (window.opener) { window.opener.postMessage({ code }, ${JSON.stringify(site)}); setTimeout(() => window.close(), 50); }
    else document.getElementById('out').textContent = 'no opener';
  } else location.href = ${JSON.stringify(url.searchParams.get('return') ?? '')} + '?code=' + encodeURIComponent(code);
};
</script>`,
      ),
    );
  };
  const listen = (server: http.Server, host: string, port = 0) =>
    new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        const address = server.address();
        resolve(typeof address === 'object' && address ? address.port : 0);
      });
    });
  const idp4 = http.createServer(idpHandler);
  const idp6 = http.createServer(idpHandler);
  site = `http://127.0.0.1:${await listen(siteServer, '127.0.0.1')}`;
  const port = await listen(idp4, '127.0.0.1');
  // localhost may be asked for at ::1 first.
  const six = await listen(idp6, '::1', port).catch(() => 0);
  idp = `http://localhost:${port}`;
  const close = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()));
  return { site, idp, close: async () => void (await Promise.all([close(siteServer), close(idp4), six ? close(idp6) : Promise.resolve()])) };
}

/** A press on an element of the page at an address, as real input to that page. */
export const press = (mozel: App, prefix: string, selector: string) =>
  mozel.app.evaluate(
    async ({ webContents }, [p, s]) => {
      const one = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().startsWith(p));
      if (!one) throw new Error(`no page at ${p}`);
      const box = (await one.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(s)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`)) as { x: number; y: number };
      one.sendInputEvent({ type: 'mouseDown', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      one.sendInputEvent({ type: 'mouseUp', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    },
    [prefix, selector] as const,
  );

/** Words typed into the page at an address (where its keyboard is). */
export const type = (mozel: App, prefix: string, words: string) =>
  mozel.app.evaluate(
    ({ webContents }, [p, w]) => {
      const one = webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL().startsWith(p));
      if (!one) throw new Error(`no page at ${p}`);
      for (const ch of w) {
        one.sendInputEvent({ type: 'keyDown', keyCode: ch });
        one.sendInputEvent({ type: 'char', keyCode: ch });
        one.sendInputEvent({ type: 'keyUp', keyCode: ch });
      }
    },
    [prefix, words] as const,
  );
