# ADR 0004 — The engine, weighed again for Google's sign-in

Date: 2026-11-14 · Status: **not needed for its question** (a sign-in to Google from Mozel
succeeded the same evening, on Electron). Kept for what it compares, should the question come back

> **What changed after this was written.** The refusal did not come from Electron as such, but
> from Mozel saying it was Chrome. Told Electron's own user agent on its two sign-in hosts,
> Google let the sign-in through (with passkeys kept from the page: Mozel has none). The table of
> "what is known" below is as it stood before that; its first two rows are overtaken.

## Question

Google does not let Mozel sign in: "Couldn’t sign you in. This browser or app may not be secure."
It was met three times on one day, and a comparison of engines was wanted before anything was
built. What would have to change for a Google
account to be usable inside Mozel, what would each way cost, and what would it take away?

Nothing in the code changes with this document.

## What is known

| | How it is known |
|---|---|
| Google refuses a browser of Mozel's kind for any address, before a password is asked for | Measured without an account on 2026-11-14: a stand-alone Electron 45.3.1 set up as Mozel's pages are, four runs of four |
| It does not depend on Mozel's user agent naming Electron | Mozel has sent Chrome's own form of user agent, without the Electron and app tokens, since the commit that brought its shell (`cleanUserAgent` in `src/main/sessions.ts`, `1c17c40`). The runs above had it |
| It does not depend on passkeys being offered | A real sign-in attempt in Mozel on 2026-11-14 with WebAuthn on: the same refusal |
| Whether it depends on the browser's own sign-in (FedCM) being offered | **Not known.** Every refusal was met without it (Mozel starts Chromium without it since 2026-11-14 morning; the first report, before that, did not quote the page). A switch offers it (Settings › Passwords › Browser sign-in) so that the user can try: with it and passkeys on, Mozel is a clean Electron with Chrome's form of user agent |
| Whether it depends on the browser saying it is Chrome | **Not known, and now to be seen.** Every refusal was met with Chrome's form of user agent. Another Electron app reports that Google refuses a browser that says it is Chrome and is not, and accepts Electron's own user agent; since 2026-11-14 evening Mozel tells Google's two sign-in hosts what it is. If Google accepts that, this document is not needed |
| Google blocks sign-in from "embedded browser frameworks" on purpose | Google's own posts: 2019 (it cannot tell such a sign-in from a man in the middle), 2020 ("browsers based on frameworks like CEF" are not allowed; sign in with a full browser), 2021 (embedded webviews, WKWebView among them, do not comply with its secure browser policy for OAuth). Sources below |
| Electron is among what is blocked | Third parties say so (ToDesktop: "from January 4th 2021 … including Electron"), and report that it does not hit every account. Not Google's own words |
| How Google tells | Not known, and not to be found out from here: two tries to look closer were stopped before they ran. A WebKitGTK developer reports that a user-agent quirk "worked for a while but not reliably" and concludes Google fingerprints deeper |

What Mozel will not do, whatever the engine: tell Google it is another browser, or carry a
signed-in session over from one. Both go round a restriction that Google puts there on purpose.

## The ways compared

| Way | Would Google accept it? | What of Mozel carries over | Cost to get there | Cost to stay current | What is lost |
|---|---|---|---|---|---|
| **A. Stay on Electron, hand Google off** (today) | No. The notice beside the address opens the page in the default browser; Gmail, Docs, YouTube with an account and "Sign in with Google" live there | Everything | None | One dependency bump per Electron release | A Google account inside Mozel |
| **B. A Chromium fork** (as Brave, Vivaldi, Arc, Edge) | Yes, by every sign: these are the browsers Google's own pages name as supported. **Likely, not tried** | The design, the documents, the tests' scenarios. Not the code: Mozel's main process is Node on Electron's APIs (38 thousand lines of TypeScript in `src/`), and a fork has no Node. The chrome would be WebUI pages over Mojo or native views; tabs, splits, sessions, permissions, the terminal's process, files: C++ | Months for one person, before the first feature is back. A checkout of 100 GB and more, hours per build without a build farm (ADR 0001) | Vivaldi: a rebase onto a new Chromium takes "several workdays" to two weeks, and it follows the 8-week extended line for that reason. A Gentoo maintainer: more than six hours a week for the package alone. One person with a 300-line patch: an hour a release | Nothing of the engine. The Chrome Web Store works as in Chrome |
| **C. A Firefox fork** (as Zen, Floorp, LibreWolf) | Yes, by every sign: Firefox is a full browser to Google; Mozilla's support threads show the refusal there for a changed user agent, a broken profile, a proxy that inspects, and a few without a cause found. **Likely, not tried**, and nothing was found about the forks themselves | More than in B: Firefox's own chrome is HTML, CSS and privileged JavaScript, so the renderer's components and styles have somewhere to go. The main process still has to be written again, against Firefox's own modules. The terminal needs a way to a PTY (Firefox has a module for subprocesses, from memory; not looked into) | Weeks to months. Zen is a patch set over Firefox's source applied by a tool of its own (Surfer); its guide asks for 30 GB of disk | Zen follows Firefox's releases; how much work a release is for it was not found | Chromium: its engine, its DevTools, the Chrome Web Store (ADR 0002 would fall; Firefox has its own add-ons). Sites that only test in Chrome |
| **D. WebKit** (a native app on WKWebView; Tauri 2; Electrobun) | **Not safely.** Google says embedded webviews on WKWebView do not comply (for OAuth). Orion, a full browser on WebKit, has reports of the very same message on its own forum, beside reports that sign-in works. WebKitGTK is refused | With Tauri: the renderer, largely. The main process again in Rust or Swift. Tabs as child webviews are an unstable feature in Tauri 2 | Weeks to months | Low: the system's own WebView | Chromium and the Chrome Web Store; and it may not solve the problem |
| **E. CEF** | No: it is the framework Google's 2020 post names | — | — | — | — |

## What follows

- The only ways that would **likely** bring a Google account into Mozel are B and C, and both are
  a new browser built to Mozel's design, not a change to this one. What was learned here (the
  shell, the list, the materials, the board, 30 end-to-end suites of scenarios) is the
  specification; the code is not the starting point.
- D is cheaper and keeps more of the code, and is the one way that might be done and still be
  refused.
- A costs nothing and loses one thing. How much that one thing weighs is a judgement, not a
  finding: it is the price of Gmail and Docs in another window, not of the rest of the web.

## A recommendation

Stay on Electron (A) for now, and do not start B or C on the strength of this document: neither
"likely" above has been tried. If a Google account inside Mozel is worth months, the next step is
a look of a few days at C, and only then a decision:

1. Build Zen (or plain Firefox) from source on a development Mac and time it.
2. Sign in to Google in that build, by hand. This is the one thing the
   whole question hangs on, and it takes a minute.
3. Put one piece of Mozel's chrome (the sidebar's list) into its window, to see what a port is.
4. Find out how a terminal would get its PTY there.

C before B because its chrome is made of the same things Mozel's is, and because one person can
keep a patch set over Firefox current (Zen is the proof that somebody does); B is the better
engine and the heavier load. If step 2 fails, C is off the table at the cost of an afternoon.

## Revisit when

- Electron's own position changes (Google accepting it, or Electron offering an official way).
- Sign-in to another provider starts to be refused in the same way.
- The hand-off turns out to be used many times a day.

## Sources

- Google Security Blog, 2019-04: [Better protection against Man in the Middle phishing attacks](https://security.googleblog.com/2019/04/better-protection-against-man-in-middle.html)
- Google Developers Blog, 2020-08: [Guidance to developers affected by our effort to block less secure browsers and applications](https://developers.googleblog.com/2020/08/guidance-for-our-effort-to-block-less-secure-browser-and-apps.html)
- Google Developers Blog, 2021-06: [Upcoming security changes to Google's OAuth 2.0 authorization endpoint in embedded webviews](https://developers.googleblog.com/2021/06/upcoming-security-changes-to-googles-oauth-2.0-authorization-endpoint.html)
- WebKit Bugzilla 240041 (WebKitGTK and Google's message): <https://bugs.webkit.org/show_bug.cgi?id=240041>
- ToDesktop, on Electron and Google's sign-in: <https://www.todesktop.com/docs/application/google-oauth-screen>
- Orion's feedback forum, the same message in a WebKit browser: <https://orionfeedback.org/d/7103-google-sheets-blocks-login-this-browser-or-app-may-not-be-secure>, <https://orionfeedback.org/d/3218-unable-to-sign-into-google-or-any-of-its-related-sites>
- Mozilla Support, the message in Firefox with a changed user agent: <https://support.mozilla.org/en-US/questions/1418984>
- Vivaldi, on keeping a Chromium fork current: <https://vivaldi.com/?p=441493>
- Igalia (José Dapena), Maintaining Chromium downstream: <https://blogs.igalia.com/dape/2024/09/13/maintaining-chromium-downstream-update-strategies/>
- LWN, Last rites for Gentoo's Chromium package: <https://lwn.net/SubscriberLink/1097760/2be4d9e3eeb59039/>
- Hacker News, a 300-line patch set over Chromium: <https://hn.svelte.dev/item/41355303>
- Zen Browser, building: <https://docs.zen-browser.app/guides/building>
- Tauri 2, child webviews behind the unstable feature: <https://v2.tauri.app/reference/javascript/api/namespacewebview>

Read as search results on 2026-11-14, not each page in full: the quotations are as the results
gave them. Google's help article 7675428, which the message links to, was not retrieved.
