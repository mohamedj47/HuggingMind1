import React from 'react';
import { AlertTriangle, Compass, Home, RefreshCw, Search, ShieldAlert } from 'lucide-react';

interface ErrorNavProps {
  onNavigate: (path: string) => void;
}

export const NotFoundPage: React.FC<ErrorNavProps & { requestedPath?: string }> = ({
  onNavigate,
  requestedPath,
}) => {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center px-4 py-16 text-center">
      <Compass className="mb-3 h-11 w-11 text-gray-400" />
      <p className="font-mono text-xs font-semibold tracking-wider text-gray-500 uppercase">
        404 · Page Not Found
      </p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-gray-900">
        We couldn&apos;t find that page
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-gray-600">
        {requestedPath && requestedPath !== '/404' ? (
          <>
            No route exists at{' '}
            <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-900">
              {requestedPath}
            </code>
            . Check the address or search HuggingMind directly.
          </>
        ) : (
          'The page you requested may have moved or is not available.'
        )}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
        >
          <Home className="h-4 w-4" />
          <span>Back to Home</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('/search')}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
        >
          <Search className="h-4 w-4" />
          <span>Global Search</span>
        </button>
      </div>
    </main>
  );
};

export const ForbiddenPage: React.FC<ErrorNavProps & { reason?: string }> = ({
  onNavigate,
  reason,
}) => {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center px-4 py-16 text-center">
      <ShieldAlert className="mb-3 h-11 w-11 text-red-600" />
      <p className="font-mono text-xs font-semibold tracking-wider text-red-700 uppercase">
        403 · Access Denied
      </p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-gray-900">
        You do not have permission to view this page
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-gray-600">
        {reason ||
          'This section is restricted by server-side access controls. Sign in with an authorized account or return to public hubs.'}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
        >
          Back to Home
        </button>
        <button
          type="button"
          onClick={() => onNavigate('/models')}
          className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
        >
          Browse Models Hub
        </button>
      </div>
    </main>
  );
};

export const ServerErrorPage: React.FC<{
  message?: string;
  onRetry?: () => void;
  onGoHome: () => void;
}> = ({ message, onRetry, onGoHome }) => {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col items-center justify-center bg-white px-4 py-16 text-center text-gray-900">
      <AlertTriangle className="mb-3 h-11 w-11 text-amber-600" />
      <p className="font-mono text-xs font-semibold tracking-wider text-amber-700 uppercase">
        500 · Unexpected Error
      </p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-gray-900">
        Something went wrong while rendering this view
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-gray-600">
        {message ||
          'An unexpected client error interrupted rendering. You can retry the view or return safely to the HuggingMind home page.'}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Reload View</span>
          </button>
        )}
        <button
          type="button"
          onClick={onGoHome}
          className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
        >
          Return Home
        </button>
      </div>
    </main>
  );
};

interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

const ReactComponentBase = React.Component as unknown as new <P, S>(
  props: P
) => {
  props: P;
  state: S;
  setState: (nextState: Partial<S>) => void;
};

export class AppErrorBoundary extends ReactComponentBase<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: null };
  }

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering failure.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <ServerErrorPage
          message={this.state.errorMessage || undefined}
          onRetry={() => {
            this.setState({ hasError: false, errorMessage: null });
          }}
          onGoHome={() => {
            this.setState({ hasError: false, errorMessage: null });
            if (typeof window !== 'undefined') {
              window.location.assign('/');
            }
          }}
        />
      );
    }

    return this.props.children;
  }
}
