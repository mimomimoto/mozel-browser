# ADR 0011 — Google is the one search engine

Date: 2026-11-20 · Status: accepted

## Question
After the first alpha, the requirement was to make Google the default search engine, the only one,
and not changeable.
Until this day the search engine was a setting: DuckDuckGo by default (the rule of 2026-11-08 was
"no Google services"), with presets for Google, Bing, Brave, Kagi and Startpage, a custom `%s`
template, palette commands that switched engines, and the keys `g`, `ddg`, `b`, `br`, `k`, `sp` in
the palette.

## Decision
- Words typed in the address field or the palette, and "Search for …" on a selection, are searched
  with Google (`https://www.google.com/search?q=%s`, `src/shared/url.ts`). It is not a setting.
- A settings file's `searchTemplate` is not read, a change cannot set one (`settings:set` has no such
  key), and an imported export's engine is left where it is.
- The palette has no command that switches engines and no key for another engine.
- ~~Suggestions while typing stay off until the user turns them on; when on, they come from Google's
  suggest endpoint, as before for Google, never from a private space.~~ Changed on 2026-11-21:
  suggestions are always on, not a setting; never from a private space, never an address.
  Settings › Privacy › Search says what is sent.
- ~~The user's own site searches (Settings › General, "gh tokio") stay: they search a site, not the web.~~
  Changed the same evening: site search keywords were removed in an audit of settings that might not
  be needed. The palette searches "gh tokio" with Google as words like any other; a stored
  `searchEngines` list is not read, `settings:set` has no such key, and an imported export's list is
  left where it is.

## What it changes in the rules
The Chrome Web Store had been the one Google service Mozel uses. Google Search is the second, by
this decision. Nothing else of Google's: no API keys, no Google sign-in or sync.
