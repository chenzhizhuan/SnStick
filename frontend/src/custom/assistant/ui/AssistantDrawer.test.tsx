// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { AssistantDrawer } from './AssistantDrawer'

vi.mock('../store', () => ({
  useAssistantStore: () => ({ open: true, sending: false, sessions: [], activeId: '', draft: { text: '', seq: 0 } }),
  closeAssistant: vi.fn(),
}))
vi.mock('../client', () => ({
  fetchAssistantStatus: async () => ({ configured: true, supports_tools: true, model: 'demo' }),
  fetchAssistantSuggests: async () => [],
}))
vi.mock('@/lib/useSharedQueries', () => ({ usePreferences: () => ({ data: {} }) }))
vi.mock('./messages', () => ({ AssistantMessageView: () => null }))

it('助手抽屉正常渲染且不包含任何推广横幅', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<MemoryRouter><AssistantDrawer /></MemoryRouter>))
    const aside = document.querySelector('aside[aria-label="AI 助手"]')
    expect(aside).not.toBeNull()
    expect(aside!.querySelector('.assistant-promo')).toBeNull()
    expect(aside!.querySelector('a[rel~="sponsored"]')).toBeNull()
    expect(aside!.textContent).not.toMatch(/RunningHub|推广|Seedance|Seedream|官网体验/)
    localStorage.removeItem('assistant.rh_promo.dismissed_at.v1')
  } finally {
    act(() => root.unmount())
  }
})
