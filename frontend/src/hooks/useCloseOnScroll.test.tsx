import { useRef } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { useCloseOnScroll } from './useCloseOnScroll'

function Fixture({ open, onClose }: { open: boolean; onClose: () => void }) {
  const inside = useRef<HTMLDivElement>(null)
  useCloseOnScroll(open, onClose, inside)
  return (
    <div>
      <div data-testid="outside" />
      <div ref={inside} data-testid="popover">
        <div data-testid="nested" />
      </div>
    </div>
  )
}

describe('useCloseOnScroll', () => {
  it('stays open when scrolling the popover itself or a descendant inside it', () => {
    const onClose = vi.fn()
    render(<Fixture open onClose={onClose} />)

    fireEvent.scroll(screen.getByTestId('popover'))
    fireEvent.scroll(screen.getByTestId('nested'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes when an element outside the popover or the window scrolls', () => {
    const onClose = vi.fn()
    render(<Fixture open onClose={onClose} />)

    fireEvent.scroll(screen.getByTestId('outside'))
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.scroll(window)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('does nothing while closed', () => {
    const onClose = vi.fn()
    render(<Fixture open={false} onClose={onClose} />)

    fireEvent.scroll(screen.getByTestId('outside'))
    fireEvent.scroll(window)
    expect(onClose).not.toHaveBeenCalled()
  })
})
