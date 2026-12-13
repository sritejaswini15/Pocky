import { Component, type ErrorInfo, type ReactNode } from 'react'
import { RetryIcon } from './icons'
import { Button, Logo } from './ui'

/**
 * Catches an error while a screen renders, so one broken screen never leaves a blank page. The app
 * keeps running: the message offers to try the screen again, or to go to the dashboard. Nothing
 * about the error is sent anywhere. `resetKey` (the page's path, in the app shell) clears it when
 * you go to another page.
 */
type Props = { children: ReactNode; resetKey?: string; fullScreen?: boolean }
type State = { error: Error | null; key: string | undefined }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, key: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.key) return { error: null, key: props.resetKey }
    return null
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // For whoever is debugging in this browser; never reported elsewhere.
    console.error('Pocky: a screen failed to render', error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children
    const content = (
      <div role="alert" className="mx-auto grid max-w-md justify-items-center gap-3 px-4 py-12 text-center">
        <span aria-hidden="true" className="grid size-14 place-items-center rounded-full bg-chip text-[28px]">
          😵
        </span>
        <h1 className="text-[22px]">Something went wrong on this screen</h1>
        <p className="m-0 text-mute">Your data is safe: nothing was saved halfway. Try again, or go back to your dashboard.</p>
        <div className="mt-1 flex flex-wrap justify-center gap-2.5">
          <Button variant="pink" onClick={() => this.setState({ error: null })}>
            <RetryIcon className="size-4" /> Try again
          </Button>
          <Button onClick={() => window.location.assign('/app')}>Go to the dashboard</Button>
        </div>
      </div>
    )
    if (!this.props.fullScreen) return content
    return (
      <main className="grid min-h-dvh place-items-center bg-bg">
        <div className="grid justify-items-center gap-4">
          <Logo />
          {content}
        </div>
      </main>
    )
  }
}
