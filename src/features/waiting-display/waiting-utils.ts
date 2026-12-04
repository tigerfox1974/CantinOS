export const WAITING_SOUND_KEY = 'cantinos.waiting.sound'

export type WaitingScaleClass = '' | 'is-compact' | 'is-dense'

/**
 * Sipariş yoğunluğuna göre TV ekranı ızgara ve font ölçeğini belirler.
 */
export function getWaitingScaleClass(preparingCount: number, readyCount: number): WaitingScaleClass {
  const maxCol = Math.max(preparingCount, readyCount)
  const total = preparingCount + readyCount
  if (maxCol > 16 || total > 26) return 'is-dense'
  if (maxCol > 8 || total > 14) return 'is-compact'
  return ''
}

export function readWaitingSoundPreference(): boolean {
  try {
    return localStorage.getItem(WAITING_SOUND_KEY) === 'on'
  } catch {
    return false
  }
}

export function saveWaitingSoundPreference(enabled: boolean): void {
  try {
    localStorage.setItem(WAITING_SOUND_KEY, enabled ? 'on' : 'off')
  } catch {
    // Depo erişilemiyorsa sessizce geç
  }
}
