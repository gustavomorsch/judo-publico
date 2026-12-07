import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// JSDOM não implementa rolagem; o navegador real é exercitado pelo Playwright.
window.scrollTo = vi.fn()
afterEach(cleanup)
