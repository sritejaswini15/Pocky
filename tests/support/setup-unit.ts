import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// waitFor/findBy* give up after 1 s by default. Full-app page tests (router + auth provider +
// profile load) can take longer than that when ~20 jsdom files run in parallel, which made
// otherwise-correct tests fail at random. A longer ceiling costs nothing when tests pass quickly.
configure({ asyncUtilTimeout: 5000 })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  sessionStorage.clear()
  localStorage.clear()
  document.title = ''
})
