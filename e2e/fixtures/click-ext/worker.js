// Counts the clicks on its button, on the button.
let clicks = 0;
chrome.action.onClicked.addListener(() => {
  clicks += 1;
  chrome.action.setBadgeText({ text: String(clicks) });
});
