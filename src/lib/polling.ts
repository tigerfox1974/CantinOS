import { useCallback, useEffect, useRef, useState } from 'react'
import { invalidateStore } from './mock-rpc'
import { isDemoActive, supabase } from './supabase'

export const LIVE_INTERVAL_MS = 2500
const MAX_BACKOFF_MS = 20000

/** Tarayıcının çevrimiçi/çevrimdışı durumunu canlı izler. */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    const handleOnline = () => setOnline(true)
    const handleOffline = () => setOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  return online
}

interface PollingState<T> {
  data: T | null
  error: string | null
  loading: boolean
  refresh: () => Promise<void>
  lastUpdatedAt: Date | null
}

/**
 * Hibrit canlı veri senkronizasyonu:
 * - Demo modunda BroadcastChannel + 2,5 sn polling.
 * - Supabase modunda Realtime (orders/products) + fallback polling.
 * - Çevrimdışı iken gereksiz istek atmaz, hata durumunda üstel backoff uygular.
 */
export function usePolling<T>(
  loader: () => Promise<T>,
  options: { intervalMs?: number; enabled?: boolean } = {},
): PollingState<T> {
  const { intervalMs = LIVE_INTERVAL_MS, enabled = true } = options
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null)

  const loaderRef = useRef(loader)
  loaderRef.current = loader
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const serializedRef = useRef<string>('')
  const failuresRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const run = useCallback(async (force = false) => {
    if (!enabled || inFlightRef.current) return
    if (!force && typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (!force && typeof navigator !== 'undefined' && navigator.onLine === false) return
    inFlightRef.current = true
    try {
      const result = await loaderRef.current()
      if (!mountedRef.current) return
      failuresRef.current = 0
      const serialized = JSON.stringify(result)
      if (serialized !== serializedRef.current) {
        serializedRef.current = serialized
        setData(result)
      }
      setError(null)
      setLastUpdatedAt(new Date())
    } catch (cause) {
      if (!mountedRef.current) return
      failuresRef.current = Math.min(failuresRef.current + 1, 4)
      const message = cause instanceof Error ? cause.message : 'Veriler güncellenemedi.'
      setError(message)
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) setLoading(false)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    let disposed = false
    let timerId: number | null = null

    const scheduleNext = () => {
      if (disposed || typeof window === 'undefined') return
      if (timerId !== null) window.clearTimeout(timerId)
      const delay =
        failuresRef.current === 0
          ? intervalMs
          : Math.min(intervalMs * 2 ** failuresRef.current, MAX_BACKOFF_MS)
      timerId = window.setTimeout(async () => {
        invalidateStore()
        await run()
        scheduleNext()
      }, delay)
    }

    void run(true).then(scheduleNext)

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        invalidateStore()
        void run(true)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    // Çoklu sekme, çevrimiçi dönüş ve anlık canlı güncelleme senkronizasyonu
    let channel: BroadcastChannel | null = null
    const handleSync = () => {
      failuresRef.current = 0
      invalidateStore()
      void run(true)
    }

    if (typeof window !== 'undefined') {
      if ('BroadcastChannel' in window) {
        try {
          channel = new BroadcastChannel('cantinos_live_sync')
          channel.addEventListener('message', handleSync)
        } catch {
          channel = null
        }
      }
      window.addEventListener('storage', handleSync)
      window.addEventListener('cantinos_local_sync', handleSync)
      window.addEventListener('online', handleSync)
    }

    let realtimeChannel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null
    if (!isDemoActive && supabase) {
      try {
        realtimeChannel = supabase
          .channel(`cantinos-rt-${Math.random().toString(36).slice(2, 10)}`)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, handleSync)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, handleSync)
          .subscribe()
      } catch {
        realtimeChannel = null
      }
    }

    return () => {
      disposed = true
      if (timerId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerId)
      }
      document.removeEventListener('visibilitychange', onVisibility)
      if (channel) {
        channel.removeEventListener('message', handleSync)
        channel.close()
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleSync)
        window.removeEventListener('cantinos_local_sync', handleSync)
        window.removeEventListener('online', handleSync)
      }
      if (realtimeChannel && supabase) {
        void supabase.removeChannel(realtimeChannel)
      }
    }
  }, [enabled, intervalMs, run])

  const refresh = useCallback(() => {
    failuresRef.current = 0
    invalidateStore()
    return run(true)
  }, [run])

  return {
    data,
    error,
    loading,
    refresh,
    lastUpdatedAt,
  }
}

/** Canlı ekranlarda "x sn önce" göstergesi için hafif saat. */
export function useClock(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])
  return now
}
