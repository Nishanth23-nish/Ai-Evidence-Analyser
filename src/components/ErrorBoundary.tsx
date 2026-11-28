import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RotateCcw } from 'lucide-react';

interface ForensicErrorBoundaryProps {
  children: ReactNode;
  moduleName?: string;
  resetKey?: string | number | null;
  onReset?: () => void;
  onNavigateHome?: () => void;
}

interface ForensicErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ForensicErrorBoundary extends Component<
  ForensicErrorBoundaryProps,
  ForensicErrorBoundaryState
> {
  state: ForensicErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ForensicErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ForensicErrorBoundary:${this.props.moduleName || 'Module'}]`, error, info.componentStack);
  }

  componentDidUpdate(prevProps: ForensicErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="bg-[#0F1623] border border-red-800/70 rounded-xl p-6 max-w-2xl mx-auto my-8 space-y-4 text-xs"
      >
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-red-950/60 border border-red-800/60 text-red-400 shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-white">
              {this.props.moduleName ? `${this.props.moduleName} Encountered an Error` : 'Module Render Error'}
            </h2>
            <p className="text-slate-300 leading-relaxed">
              The active view was isolated to prevent a blank screen. Existing case and evidence
              records remain preserved in the vault.
            </p>
            {this.state.errorMessage && (
              <div className="mt-2 px-3 py-2 rounded-lg bg-[#080C14] border border-[#1F2B3E] font-mono text-[11px] text-red-300 break-words">
                {this.state.errorMessage}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Retry Module
          </button>
          {this.props.onNavigateHome && (
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                this.props.onNavigateHome?.();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#151E2E] hover:bg-[#1C283E] border border-[#243249] text-slate-200"
            >
              <Home className="w-3.5 h-3.5 text-cyan-400" />
              Return to Command Center
            </button>
          )}
        </div>
      </div>
    );
  }
}
