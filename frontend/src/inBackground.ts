/** Запустить и не ждать. Своих ошибок не прячет: они идут в unhandledrejection, а оттуда — в отчёт о сбое. */
export function inBackground(job: Promise<unknown>): void {
  job.catch((error: unknown) => { throw error })
}
