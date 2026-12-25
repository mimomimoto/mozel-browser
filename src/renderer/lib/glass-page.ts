// Glass on pages of their own (the palette, a question's cards, the little window, the field over other apps). Nothing
// behind them is clear, so they use the glass at its densest (styles/material.css, body.glass-page; styles/tokens.css),
// and the chrome's flat colour when the system asks for more contrast.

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
