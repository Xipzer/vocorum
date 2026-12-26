// Vite's `?url` imports: the address the build gives a file (pdf.ts takes pdf.js's worker this
// way). Declared here rather than through vite/client's types, which would also bring
// import.meta.env and every other kind of asset import, none of which the app uses.
declare module '*?url' {
  const url: string
  export default url
}

// A stylesheet is imported for what it does to the page: it gives nothing back.
declare module '*.css' {}
