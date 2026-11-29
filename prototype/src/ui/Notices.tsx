import { memo } from 'react';
import { InlineNotification } from '@carbon/react';
import { useStudio } from './useStudio';

/** Error / notice / GPU notifications from the studio snapshot. */
export const Notices = memo(function Notices({ gpu = false }: { gpu?: boolean }) {
  const error = useStudio((s) => s.error);
  const notice = useStudio((s) => s.notice);
  const gpuError = useStudio((s) => s.gpuError);
  return (
    <div className="notices">
      {gpu && gpuError ? (
        <InlineNotification kind="error" lowContrast hideCloseButton title="Graphics unavailable" subtitle={gpuError} />
      ) : null}
      {error ? <InlineNotification kind="error" lowContrast hideCloseButton title="Error" subtitle={error} /> : null}
      {notice ? <InlineNotification kind="info" lowContrast hideCloseButton title="Note" subtitle={notice} /> : null}
    </div>
  );
});
