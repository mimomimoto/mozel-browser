// Grows by itself a moment after it has loaded, as a blocker's popup does once it has asked for its numbers.
window.addEventListener('load', () => setTimeout(() => document.body.classList.add('grown'), 1500));
