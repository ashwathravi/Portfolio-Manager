'use client';

import { useEffect } from 'react';
import { ErrorState } from '@/components/ui/error-state';
import { reportBoundaryError } from '@/lib/observability/report-boundary-error';
import { isStalePageError, reloadStalePage } from '@/lib/observability/stale-page';

export default function AppError({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    const stale = isStalePageError(error);

    useEffect(() => {
        // A page from before a deploy: a reload fixes it, so nothing to report.
        if (reloadStalePage(error)) return;
        console.error('[app error boundary]', error);
        reportBoundaryError(error, 'root');
    }, [error]);

    return (
        <div className="flex min-h-[60vh] items-center justify-center p-6">
            <ErrorState
                title={stale ? 'Atlas was updated' : 'Something went wrong'}
                message={stale ? 'This page is from an earlier version. Reload it, then try again.' : undefined}
                error={error}
                onRetry={stale ? () => window.location.reload() : reset}
                retryLabel={stale ? 'Reload' : undefined}
            />
        </div>
    );
}
