// What cannot be drawn costs its own place only: `instead` stands there and the rest of the app goes on
// (main.tsx's AppBoundary, without this, takes the whole window). Drawn again when `of` changes: an edited
// message, another version.

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { fault } from './telemetry.ts'

type Props = { of: unknown; instead: () => ReactNode; children: ReactNode }
export class Failsafe extends Component<Props, { failed: boolean; of: unknown }> {
  state = { failed: false, of: this.props.of }
  static getDerivedStateFromError() { return { failed: true } }
  static getDerivedStateFromProps(props: Props, state: { of: unknown }) {
    return Object.is(props.of, state.of) ? null : { failed: false, of: props.of }
  }
  componentDidCatch(error: unknown, info: ErrorInfo) { fault('part', error, info.componentStack) }
  render() { return this.state.failed ? this.props.instead() : this.props.children }
}
