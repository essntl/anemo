import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ToolCallView } from '../api'
import { ApprovalPreview, longTexts } from './ApprovalPreview'

const call = (tool: string, args: Record<string, unknown>) => ({ tool_name: tool, args }) as unknown as ToolCallView

describe('exact approvals', () => {
  it('an edit shows its diff', () => {
    render(<ApprovalPreview call={call('edit_document', { path: 'documents/a.md', old_text: 'Hello\nworld', new_text: 'Hello\nthere' })} />)
    const diff = screen.getByTestId('approval-diff')
    expect(diff).toHaveTextContent('world')
    expect(diff).toHaveTextContent('there')
    expect(screen.getByText('documents/a.md')).toBeInTheDocument()
  })

  it('a shell command and a whole text are shown in full', () => {
    const { unmount } = render(<ApprovalPreview call={call('run_shell', { command: 'rm -rf build && make', cwd: 'app' })} />)
    expect(screen.getByTestId('approval-command')).toHaveTextContent('rm -rf build && make')
    expect(screen.getByText('In app')).toBeInTheDocument()
    unmount()
    render(<ApprovalPreview call={call('write_file', { path: 'notes.txt', content: 'line one\nline two' })} />)
    expect(screen.getByTestId('approval-text')).toHaveTextContent('line one line two')
  })

  it('another tool shows its long texts (a message to someone), not its short ones', () => {
    const message = 'Hi Ola, the meeting moves to Thursday at 10. Can you bring the numbers?'
    expect(longTexts({ to: 'ola@example.com', body: message, count: 3 })).toEqual([['body', message]])
    render(<ApprovalPreview call={call('mcp_mail_send', { to: 'ola@example.com', body: message })} />)
    expect(screen.getByTestId('approval-text')).toHaveTextContent(message)
  })
})
