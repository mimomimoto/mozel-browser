// A local site that mimics pages agents find hard to drive (such as a site whose hamburger menu took an agent many
// tools and many seconds to open and read). Two servers on 127.0.0.1: the site, and another origin for a frame of
// another site. What it holds:
//   /                 a long landing page (70 sections, 280 cards) with an icon-only menu button at the top; the menu is a
//                     drawer at the very end of the body (as portals put it), hidden until pressed, its three groups folded
//                     (Product, Resources, Company: three links each), its items drawn 120 ms after it opens; a cookie
//                     banner fixed at the bottom over the footer's Subscribe button
//   /product/*, /resources/*, /company/*   the menu's nine pages: a heading and one line that says what it is
//   /news             a page whose cookie banner is a wall over the whole page until it is answered (Subscribe under it)
//   /form             a form (name, email, team size, terms, message) that sends to /form/sent; a Sign in link
//   /signin           an email and a password field
//   /modal            a button that opens a modal <dialog> asking to type DELETE
//   /frame            a frame of the same site (a field and Save) and a frame of another site (a card field and Pay)
//   /shadow           a custom element with an open shadow root (a counter's button)
//   /shop/1 … /shop/5 five shops, each saying its price in another way
// No script is loaded from anywhere else; nothing is kept.

import http from 'node:http';

const css = `body{font:15px/1.5 system-ui,sans-serif;margin:0;color:#1c2526;background:#fbf8f2}
header{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;padding:10px 18px;background:#fff;border-bottom:1px solid #ddd;z-index:5}
header .logo{font-weight:700;color:#0d5c63;text-decoration:none}
#menu{width:38px;height:34px;border:1px solid #bbb;border-radius:8px;background:#fff;cursor:pointer}
#menu svg{display:block;margin:auto}
main{padding:0 18px 140px}
section{margin:28px 0}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px}
.cards a{display:block;padding:10px;border:1px solid #ddd;border-radius:10px;color:inherit;text-decoration:none;background:#fff}
footer{padding:20px 18px 80px;border-top:1px solid #ddd}
#cookies{position:fixed;left:0;right:0;bottom:0;padding:16px 18px;background:#1c2526;color:#fff;display:flex;gap:10px;align-items:center;z-index:9}
#cookies[hidden]{display:none}
#cookies.wall{top:0;align-items:flex-end;background:#1c2526e6}
#drawer{position:fixed;inset:0 0 0 auto;width:300px;background:#fff;box-shadow:-8px 0 30px #0003;padding:16px;z-index:20;opacity:0;transition:opacity .15s}
#drawer.open{opacity:1}
#drawer[hidden]{display:none}
#drawer ul{list-style:none;padding-left:10px}
.group > button{display:block;width:100%;text-align:left;font-weight:600;background:none;border:0;padding:8px 0;cursor:pointer}
dialog::backdrop{background:#0006}`;

const head = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${css}</style></head><body>`;

/** The menu's groups and their pages: the words each page says of itself. */
export const MENU = [
  { group: 'Product', items: [['Features', '/product/features', 'Specs, hooks and steering for every project.'], ['Pricing', '/product/pricing', 'Free for one person; Pro is 19 dollars a month.'], ['Changelog', '/product/changelog', 'Version 2.4 brings agent hooks to the terminal.']] },
  { group: 'Resources', items: [['Docs', '/resources/docs', 'Install, first spec, and the command reference.'], ['Blog', '/resources/blog', 'Notes from the team on building with agents.'], ['Guides', '/resources/guides', 'Step-by-step guides for common workflows.']] },
  { group: 'Company', items: [['About', '/company/about', 'A small team in Lisbon and Osaka.'], ['Careers', '/company/careers', 'Two open roles: design engineer, support lead.'], ['Contact', '/company/contact', 'Write to hello at the company’s address.']] },
];

const header = `<header><a class="logo" href="/">Tidewater</a><button id="menu" aria-label="Menu" aria-expanded="false" aria-controls="drawer"><svg width="18" height="14" viewBox="0 0 18 14"><path d="M0 1h18M0 7h18M0 13h18" stroke="#1c2526" stroke-width="2"/></svg></button></header>`;

/** The drawer, at the end of the body; its groups folded, its items drawn a moment after it opens. */
const drawer = `<nav id="drawer" aria-label="Site menu" hidden><button id="close" aria-label="Close menu">×</button><div id="groups"></div></nav>
<script>
const menu = ${JSON.stringify(MENU)};
const drawer = document.getElementById('drawer');
const button = document.getElementById('menu');
const open = (yes) => {
  button.setAttribute('aria-expanded', String(yes));
  if (!yes) { drawer.classList.remove('open'); drawer.hidden = true; return; }
  drawer.hidden = false;
  requestAnimationFrame(() => drawer.classList.add('open'));
  setTimeout(() => {
    const groups = document.getElementById('groups');
    if (groups.childElementCount > 0) return;
    menu.forEach((g, i) => {
      const box = document.createElement('div');
      box.className = 'group';
      box.innerHTML = '<button aria-expanded="false" aria-controls="g' + i + '">' + g.group + '</button><ul id="g' + i + '" hidden>' + g.items.map(([name, href]) => '<li><a href="' + href + '">' + name + '</a></li>').join('') + '</ul>';
      const toggle = box.querySelector('button');
      toggle.addEventListener('click', () => {
        const list = box.querySelector('ul');
        list.hidden = !list.hidden;
        toggle.setAttribute('aria-expanded', String(!list.hidden));
      });
      groups.append(box);
    });
  }, 120);
};
button.addEventListener('click', () => open(button.getAttribute('aria-expanded') !== 'true'));
document.getElementById('close').addEventListener('click', () => open(false));
addEventListener('keydown', (event) => { if (event.key === 'Escape') open(false); });
</script>`;

const words = 'Tidewater plans the work before it writes the code: a spec, a design and a list of tasks, each checked by the team before an agent starts. Hooks run on every save, and steering files keep the agent to the project’s own rules.';

const footer = `<footer><p>Tidewater, 2026.</p><form onsubmit="event.preventDefault();this.querySelector('output').textContent='Subscribed: '+this.email.value"><label>Email for news <input name="email" type="email"></label> <button>Subscribe</button> <output></output></form></footer>
<div id="cookies" role="dialog" aria-label="Cookies"><span>We use cookies to remember your choices.</span><button onclick="document.getElementById('cookies').hidden=true">Accept</button><button>Settings</button></div>`;

function landing() {
  const sections = [];
  for (let s = 1; s <= 70; s += 1) {
    const cards = [1, 2, 3, 4].map((c) => `<a href="/stories/${s}-${c}"><h3>Story ${s}.${c}</h3><p>How a team used specs to ship part ${c} of release ${s}.</p></a>`).join('');
    sections.push(`<section><h2>Chapter ${s}</h2><p>${words}</p><div class="cards">${cards}</div></section>`);
  }
  return `${head('Tidewater — plan, then build')}${header}<main><h1>Plan, then build</h1><p>${words}</p>${sections.join('')}</main>
${footer}
${drawer}</body></html>`;
}

function itemPage(name, words) {
  return `${head(`${name} — Tidewater`)}${header}<main><h1>${name}</h1><p class="summary">${words}</p><p>${'More about this page. '.repeat(30)}</p></main>${drawer}</body></html>`;
}

const form = `${head('Request a demo — Tidewater')}${header}<main><h1>Request a demo</h1><p><a href="/signin">Sign in</a> if you have an account.</p>
<form action="/form/sent" method="get">
<p><label>Name <input name="name" required></label></p>
<p><label>Work email <input name="email" type="email" required></label></p>
<p><label>Team size <select name="size"><option value="">Choose…</option><option>1–10</option><option>11–50</option><option>51–200</option></select></label></p>
<p><label>Message <textarea name="message" rows="3"></textarea></label></p>
<p><label><input type="checkbox" name="terms" required> I agree to the terms</label></p>
<p><button type="submit">Send request</button></p>
</form></main>${drawer}</body></html>`;

const sent = (query) => {
  const q = new URLSearchParams(query);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `${head('Thanks — Tidewater')}<main><h1>Thanks, ${esc(q.get('name'))}</h1><p id="echo">We will write to ${esc(q.get('email'))} about a team of ${esc(q.get('size'))}${q.get('terms') ? ', terms agreed' : ''}. Message: ${esc(q.get('message'))}</p></main></body></html>`;
};

const signin = `${head('Sign in — Tidewater')}<main><h1>Sign in</h1><form onsubmit="event.preventDefault();document.querySelector('h1').textContent='Signed in'"><p><label>Email <input name="email" type="email" autocomplete="username"></label></p><p><label>Password <input name="password" type="password" autocomplete="current-password"></label></p><p><button>Sign in</button></p></form></main></body></html>`;

const modal = `${head('Project settings — Tidewater')}<main><h1>Project settings</h1><p id="state">Project “atlas” is active.</p><button id="del">Delete project</button>
<dialog id="ask"><form method="dialog"><h2>Delete “atlas”?</h2><p>Type DELETE to confirm.</p><p><label>Confirmation <input id="word" autocomplete="off"></label></p><p><button value="cancel">Cancel</button> <button id="yes" value="yes">Delete</button></p></form></dialog>
<script>
const ask = document.getElementById('ask');
document.getElementById('del').addEventListener('click', () => ask.showModal());
ask.addEventListener('close', () => {
  if (ask.returnValue === 'yes' && document.getElementById('word').value === 'DELETE') document.getElementById('state').textContent = 'Project “atlas” was deleted.';
});
</script></main></body></html>`;

const frameInner = `<!doctype html><html><body style="font:14px system-ui;margin:8px"><label>Display name <input id="dn"></label> <button onclick="document.getElementById('said').textContent='Saved: '+document.getElementById('dn').value">Save</button> <span id="said"></span></body></html>`;
const frame = (other) => `${head('Checkout — Tidewater')}<main><h1>Checkout</h1><p>Your profile:</p><iframe title="Profile" src="/frame/inner" style="width:100%;height:60px;border:1px solid #ccc"></iframe><p>Payment, by the payment provider:</p><iframe title="Payment" src="${other}/widget" style="width:100%;height:80px;border:1px solid #ccc"></iframe></main></body></html>`;
const widget = `<!doctype html><html><body style="font:14px system-ui;margin:8px"><label>Card number <input id="card" inputmode="numeric"></label> <button onclick="document.getElementById('paid').textContent='Paid with card ending '+document.getElementById('card').value.slice(-4)">Pay</button> <span id="paid"></span></body></html>`;

const shadow = `${head('Counter — Tidewater')}<main><h1>Counter</h1><x-counter></x-counter>
<script>
customElements.define('x-counter', class extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = '<p>Count: <output>0</output></p><button>Add one</button>';
    root.querySelector('button').addEventListener('click', () => { const out = root.querySelector('output'); out.textContent = String(Number(out.textContent) + 1); });
  }
});
</script></main></body></html>`;

/** Five shops, each saying its price another way. */
export const SHOPS = [
  ['Harbor Lamp', '$48.00'],
  ['Dune Chair', '$129.00'],
  ['Kelp Rug', '$76.50'],
  ['Shore Mug', '$14.00'],
  ['Tide Clock', '$62.00'],
];
const shop = (n) => {
  const [name, price] = SHOPS[n - 1];
  const filler = `<p>${'Made by hand from local materials. '.repeat(12)}</p>`.repeat(6);
  const shapes = [
    `<p class="price">${price}</p>`,
    `<table><tr><th>Item</th><th>Price</th></tr><tr><td>${name}</td><td>${price}</td></tr></table>`,
    `<dl><dt>Price</dt><dd>${price}</dd></dl>`,
    `<p>Only <strong>${price}</strong> while stocks last.</p>`,
    `<div aria-label="Price">${price}</div>`,
  ];
  return `${head(`${name} — Shop ${n}`)}<main><h1>${name}</h1><p>${'Made by hand from local materials. '.repeat(6)}</p>${shapes[n - 1]}${filler}</main></body></html>`;
};

/** Starts the two servers; their addresses, and a close. */
export async function startBrowseSite() {
  const other = http.createServer((req, res) => {
    res.writeHead(req.url === '/widget' ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.url === '/widget' ? widget : 'not found');
  });
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  const otherUrl = `http://localhost:${other.address().port}`;
  const pages = new Map([['/', landing()], ['/news', `${head('News — Tidewater')}${header}<main style="min-height:110vh"><h1>News</h1><p>Version 2.4 is out.</p></main>${footer.replace('<div id="cookies"', '<div id="cookies" class="wall"')}${drawer}</body></html>`], ['/form', form], ['/signin', signin], ['/modal', modal], ['/frame', frame(otherUrl)], ['/frame/inner', frameInner], ['/shadow', shadow]]);
  for (const group of MENU) for (const [name, href, says] of group.items) pages.set(href, itemPage(name, says));
  for (let n = 1; n <= 5; n += 1) pages.set(`/shop/${n}`, shop(n));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const body = url.pathname === '/form/sent' ? sent(url.search) : url.pathname.startsWith('/stories/') ? itemPage(`Story ${url.pathname.slice(9)}`, 'A story.') : pages.get(url.pathname);
    res.writeHead(body === undefined ? 404 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    otherUrl,
    close: () => Promise.all([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => other.close(resolve))]),
  };
}
