import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FormError } from './form-error'

describe('FormError', () => {
  it('lets a code break after its underscores and dots, never an ordinary word, and keeps the text as it is', () => {
    const message = 'Not saved (ASPSP_ERROR). An administrator must set banking.redirect_url.'
    render(<FormError message={message} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(message)
    expect(alert.querySelector('span')!.innerHTML).toBe('Not saved (ASPSP_<wbr>ERROR). An administrator must set banking.<wbr>redirect_<wbr>url.')
  })
})
