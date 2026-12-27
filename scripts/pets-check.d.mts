export type Availability = 'absent' | 'invalid' | 'valid'
export type Lock = { installDir: string; registryId: string; sha256: string }

export function availability(target: string, lock: Lock, run: (verifier: string) => Promise<string>): Promise<{ state: Availability; why?: string }>
