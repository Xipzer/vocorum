// `profile`: start on a profile an earlier run left (it is paired already); `args` replace the
// pairing link on the command line.
export type Launch = { app: string; link: string; env?: Record<string, string>; profile?: string; args?: string[] }

// One running app under test, driven through its own page.
export type AppRun = {
  dir: string
  // The app's own data folder (Linux, Windows), kept after stop() for the next start.
  profile?: string
  // Evaluates an expression in the app's page (awaited if it is a promise).
  eval<T = unknown>(expression: string): Promise<T>
  // The same in the page framed by the first element `css` leads to (Linux).
  evalIn?<T = unknown>(css: string, expression: string): Promise<T>
  // Memory (the system's own figure) and CPU of the app and its webview processes.
  measure(seconds: number): Promise<{ memoryMB: number; cpuPercent: number; byProcess?: { name: string; memoryMB: number }[] }>
  // Whether the system was asked to show a notification with this text.
  notified(text: string): Promise<boolean>
  // He presses the newest alert with this text that still stands there: false when there is none, and on Windows the
  // link it opens, for there it would go to the installed app.
  press?(text: string): Promise<boolean | string>
  // Whether an alert with this text stands in the desktop's list (Linux).
  stands?(text: string): boolean
  // The app itself ended at once, with no chance to say anything (on Windows `stop` does just that).
  crash?(): void
  // The whole window as the app draws it (its own title bar included), PNG; sized first if asked (Linux).
  screenshot?(size?: { width: number; height: number }): Promise<Buffer>
  // The app's process and its pages' (Linux).
  processes?(): { app: number; pages: number[] }
  // He presses OK in a page's own dialog (Linux).
  answersDialog?(): Promise<void>
  // W3C WebDriver actions in the window's own coordinates (Linux): one sequence per input source, as /actions takes them.
  actions?(sources: unknown[]): Promise<void>
  // Ends the page's process, as the system does when memory is short or it crashes (Linux).
  losePage?(): Promise<void>
  stop(): Promise<void>
}
