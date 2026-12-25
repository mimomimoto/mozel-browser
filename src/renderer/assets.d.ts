// Files the renderer bundle imports as data URLs (scripts/build.mjs, `loader`): the provider marks in
// assets/providers/ and any other imported image.
declare module '*.svg' {
  const url: string;
  export default url;
}
declare module '*.png' {
  const url: string;
  export default url;
}
