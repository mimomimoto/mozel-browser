// What the probe's popup sees: which parts of chrome.* exist, and what the tabs are.
// A refused call returns nothing (the package swallows the refusal), so the popup writes the reason out for the test.
const say = (id, text) => (document.getElementById(id).textContent = text);
const urls = (tabs) => (Array.isArray(tabs) ? tabs.map((tab) => tab.url).filter(Boolean) : null);
say('apis', Object.keys(chrome).sort().join(' '));
chrome.tabs.query({}).then(
  (tabs) => say('tabs', urls(tabs)?.sort().join(' ') ?? 'nothing came back'),
  (error) => say('tabs', `error: ${error}`),
);
chrome.tabs.query({ active: true, currentWindow: true }).then(
  (tabs) => say('active', urls(tabs)?.join(' ') ?? 'nothing came back'),
  (error) => say('active', `error: ${error}`),
);
chrome.runtime.sendMessage({ what: 'apis' }).then(
  (apis) => say('worker', (apis || []).join(' ')),
  (error) => say('worker', `error: ${error}`),
);
