import { Component, type ReactNode } from "react";
import { ErrorState } from "./states";

interface Props {
  /** Where the reader is: going elsewhere shows that page. */
  at?: string;
  children: ReactNode;
}
interface State {
  failed: { error: unknown } | null;
  at: string | undefined;
}

/** A page that breaks (or whose file can't be loaded) says so in its place, instead of leaving the whole tab blank. */
export class PageBoundary extends Component<Props, State> {
  override state: State = { failed: null, at: this.props.at };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failed: { error } };
  }
  static getDerivedStateFromProps({ at }: Props, state: State): Partial<State> | null {
    return at === state.at ? null : { at, failed: null };
  }

  override render() {
    // React keeps a failed page file as failed: only a reload asks for it again.
    return this.state.failed ? <ErrorState error={this.state.failed.error} onRetry={() => window.location.reload()} /> : this.props.children;
  }
}
