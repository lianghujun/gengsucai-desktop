declare module '*.svg' {
  const src: string
  export default src
}

declare global {
  interface Window {
    api: any
  }
}

export {}