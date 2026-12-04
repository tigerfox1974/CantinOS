import { useCallback, useEffect, useRef, useState } from 'react'
import { readWaitingSoundPreference, saveWaitingSoundPreference } from './waiting-utils'

function playDingChime(context: AudioContext): void {
  const now = context.currentTime
  const notes: Array<{ freq: number; offset: number; duration: number }> = [
    { freq: 1046.5, offset: 0, duration: 0.22 },
    { freq: 1318.5, offset: 0.14, duration: 0.36 },
  ]
  for (const note of notes) {
    const osc = context.createOscillator()
    const gain = context.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(note.freq, now + note.offset)
    gain.gain.setValueAtTime(0.0001, now + note.offset)
    gain.gain.exponentialRampToValueAtTime(0.18, now + note.offset + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + note.offset + note.duration)
    osc.connect(gain)
    gain.connect(context.destination)
    osc.start(now + note.offset)
    osc.stop(now + note.offset + note.duration + 0.03)
  }
}

export interface WaitingDingControls {
  enabled: boolean
  needsInteraction: boolean
  toggle: () => void
  unlockSound: () => void
  playReadyDing: () => void
}

/**
 * Bekleme ekranında yeni bir sipariş Hazır (READY) olduğunda çalan opsiyonel ding uyarısı.
 */
export function useWaitingDing(): WaitingDingControls {
  const [enabled, setEnabled] = useState<boolean>(() => readWaitingSoundPreference())
  const [unlocked, setUnlocked] = useState<boolean>(false)
  const contextRef = useRef<AudioContext | null>(null)

  const ensureContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null
    if (!contextRef.current) {
      try {
        contextRef.current = new AudioContext()
      } catch {
        return null
      }
    }
    const ctx = contextRef.current
    if (ctx.state === 'running') {
      setUnlocked(true)
    } else if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => setUnlocked(true))
        .catch(() => undefined)
    }
    return ctx
  }, [])

  const unlockSound = useCallback(() => {
    const ctx = ensureContext()
    if (!ctx) return
    if (ctx.state === 'running') {
      setUnlocked(true)
      playDingChime(ctx)
    } else {
      void ctx
        .resume()
        .then(() => {
          setUnlocked(true)
          playDingChime(ctx)
        })
        .catch(() => undefined)
    }
  }, [ensureContext])

  const toggle = useCallback(() => {
    const next = !enabled
    setEnabled(next)
    saveWaitingSoundPreference(next)
    if (next) {
      unlockSound()
    } else {
      setUnlocked(false)
    }
  }, [enabled, unlockSound])

  const playReadyDing = useCallback(() => {
    if (!enabled) return
    const ctx = contextRef.current
    if (!ctx || ctx.state !== 'running') {
      setUnlocked(false)
      return
    }
    playDingChime(ctx)
  }, [enabled])

  useEffect(() => {
    if (!enabled || unlocked || typeof window === 'undefined') return
    const onGesture = () => {
      const ctx = ensureContext()
      if (ctx?.state === 'running') setUnlocked(true)
    }
    window.addEventListener('pointerdown', onGesture, { once: true })
    window.addEventListener('keydown', onGesture, { once: true })
    return () => {
      window.removeEventListener('pointerdown', onGesture)
      window.removeEventListener('keydown', onGesture)
    }
  }, [enabled, unlocked, ensureContext])

  useEffect(() => {
    return () => {
      if (contextRef.current) {
        void contextRef.current.close().catch(() => undefined)
      }
    }
  }, [])

  return {
    enabled,
    needsInteraction: enabled && !unlocked,
    toggle,
    unlockSound,
    playReadyDing,
  }
}
