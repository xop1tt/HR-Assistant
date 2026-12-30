/** Значение, которое в этом месте теста обязано быть. Если его нет, тест падает здесь, а не дальше с непонятной ошибкой. */
export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Ожидаемого значения нет')
  return value
}
