// Native lazy images cannot limit capture concurrency. The existing server preview
// cache admits two jobs, so visible cards share this small, cancelable queue.
export function createHighlightThumbnailQueue(concurrency = 2) {
  let running = 0
  const pending = []
  const pump = () => {
    while (running < concurrency && pending.length) {
      const job = pending.shift()
      job.signal.removeEventListener('abort', job.abort)
      if (job.signal.aborted) {
        job.reject(new DOMException('Aborted', 'AbortError'))
        continue
      }
      running += 1
      Promise.resolve()
        .then(job.task)
        .then(job.resolve, job.reject)
        .finally(() => {
          running -= 1
          pump()
        })
    }
  }
  return (task, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'))
        return
      }
      const job = { task, signal, resolve, reject }
      job.abort = () => {
        const index = pending.indexOf(job)
        if (index !== -1) pending.splice(index, 1)
        reject(new DOMException('Aborted', 'AbortError'))
      }
      pending.push(job)
      signal.addEventListener('abort', job.abort, { once: true })
      pump()
    })
}
