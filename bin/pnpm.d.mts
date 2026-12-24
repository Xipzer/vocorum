export function pnpmPath(root: string): string | null
export function downloads(root: string, node: string): Record<string, string>
export function launcher(command: string[], own: Record<string, string>, win: boolean, local?: string): string
