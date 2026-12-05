// Files the renderer bundle imports as data URLs (scripts/build.mjs, `loader`): the provider marks
// (assets/providers/), and any other image a page's script imports.
declare module '*.svg' {
  const url: string;
  export default url;
}
declare module '*.png' {
  const url: string;
  export default url;
}
