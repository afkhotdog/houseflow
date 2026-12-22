type TextOptions = { size?: number; fill?: string; weight?: number; anchor?: 'start' | 'end' | 'middle'; spacing?: number; cls?: string; opacity?: number; gap?: number }
export declare const CELL: { w: number; h: number }
export declare const FONT: string
export declare function xml(s: unknown): string
export declare function n1(v: number): number
export declare function len(s: unknown): number
export declare function adv(size?: number, spacing?: number): number
export declare function wide(s: unknown, size?: number, spacing?: number): number
export declare function cut(s: unknown, room: number, size?: number, spacing?: number): string
export declare function text(x: number, y: number, s: unknown, options?: TextOptions): string
export declare function svg(W: number, H: number, body: string, css?: string): string
