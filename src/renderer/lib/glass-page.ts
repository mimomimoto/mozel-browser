// The glass on a page of its own (docs/decisions/0008-one-glass.md): the palette over pages, a question's cards, the
// little window and the field over other apps. Nothing behind them is clear (they sit over web pages, or are windows of
// their own), so each uses the glass at its densest, as Settings does at its most opaque: deep in dark mode, pale in
// light mode with paper's ink, with the glass's quieter tiers (styles/material.css, body.glass-page;
// styles/tokens.css). When the system asks for more contrast they use the flat colour the chrome then has.

const moreContrast = window.matchMedia('(prefers-contrast: more)');

export function followGlass(): void {
  const apply = (): void => {
    if (moreContrast.matches) delete document.documentElement.dataset['material'];
    else document.documentElement.dataset['material'] = 'glass';
  };
  document.body.classList.add('glass-page');
  moreContrast.addEventListener('change', apply);
  apply();
}
