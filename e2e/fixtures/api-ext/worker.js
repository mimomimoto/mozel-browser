// The probe's background: a menu entry, a badge, and answers to its popup.
// The entry is made when the worker starts, not in chrome.runtime.onInstalled: Electron never tells an extension
// that it was installed (the worker's own "install" and "activate" events do fire).
chrome.contextMenus.create({ id: 'probe-menu', title: 'Probe this page', contexts: ['page'] });
chrome.contextMenus.onClicked.addListener((info) => {
  chrome.storage.local.set({ clicked: info.menuItemId });
});
chrome.action.setBadgeText({ text: '3' });
chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message.what === 'apis') {
    respond(Object.keys(chrome).sort());
  } else if (message.what === 'open') {
    // A tab that Mozel does not open comes back as nothing at all (the package swallows the refusal).
    chrome.tabs.create({ url: message.url, active: false }).then((tab) => respond(tab ? { id: tab.id } : { refused: true }), (error) => respond({ refused: true, error: String(error) }));
    return true;
  } else if (message.what === 'badge') {
    chrome.action.setBadgeText({ text: message.text }).then(() => respond(true));
    return true;
  }
  return false;
});
