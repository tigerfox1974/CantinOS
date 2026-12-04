import { describe, expect, it } from 'vitest'
import { getWaitingScaleClass } from './waiting-utils'

describe('bekleme ekranı ölçekleme yardımcıları', () => {
  it('sipariş sayısına göre normal, kompakt ve yoğun ölçek sınıfını döndürür', () => {
    expect(getWaitingScaleClass(3, 4)).toBe('')
    expect(getWaitingScaleClass(9, 4)).toBe('is-compact')
    expect(getWaitingScaleClass(8, 8)).toBe('is-compact')
    expect(getWaitingScaleClass(17, 4)).toBe('is-dense')
    expect(getWaitingScaleClass(14, 13)).toBe('is-dense')
  })
})
