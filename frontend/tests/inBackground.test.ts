import { expect, it, vi } from 'vitest'
import { inBackground } from '../src/inBackground'

it('ошибка фоновой работы не глотается, а бросается дальше', () => {
  const job = Promise.resolve()
  const onError = vi.spyOn(job, 'catch')
  inBackground(job)
  const failure = new Error('сломалось')
  expect(() => onError.mock.calls[0]?.[0]?.(failure)).toThrow(failure)
})
