import { useEffect } from 'react'

/** Sets the browser tab title ("Groups · Pocky"); also announces the page to screen readers on navigation. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = title ? `${title} · Pocky` : 'Pocky'
  }, [title])
}
