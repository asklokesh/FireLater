'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { getErrorMessage, requestsApi, type PendingRequestApproval } from '@/lib/api';
import { usePermission } from '@/stores/auth';

/** Requests waiting for this person's decision. Renders nothing when there are none. */
export function PortalApprovals() {
  const canRead = usePermission('approvals:read');
  const canDecide = usePermission('approvals:approve');
  const client = useQueryClient();
  const pending = useQuery({
    queryKey: ['portal', 'approvals'],
    queryFn: async () => (await requestsApi.getPendingApprovals()).data as PendingRequestApproval[],
    enabled: canRead,
  });
  const decide = useMutation({
    mutationFn: ({ approval, approve }: { approval: PendingRequestApproval; approve: boolean }) =>
      approve
        ? requestsApi.approve(approval.request_id, approval.id)
        : requestsApi.reject(approval.request_id, approval.id),
    onSuccess: () => client.invalidateQueries({ queryKey: ['portal', 'approvals'] }),
  });

  if (!pending.data?.length) return null;
  return (
    <section aria-labelledby="approvals-heading" className="space-y-3">
      <h2 id="approvals-heading" className="text-lg font-semibold">Waiting for your approval</h2>
      {decide.isError && <p role="alert" className="text-sm text-error">{getErrorMessage(decide.error)}</p>}
      <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
        {pending.data.map((approval) => (
          <li key={approval.id} className="flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1 basis-48">
              <p className="break-words font-medium">{approval.catalog_item_name ?? 'Service request'}</p>
              <p className="text-xs text-muted">
                {approval.request_number} · Asked by {approval.requester_name ?? 'a colleague'}
              </p>
              {approval.notes && <p className="mt-1 break-words text-sm text-secondary">{approval.notes}</p>}
            </div>
            {canDecide && (
              <div className="flex gap-2">
                <Button disabled={decide.isPending} onClick={() => decide.mutate({ approval, approve: true })}>
                  Approve
                </Button>
                <Button variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ approval, approve: false })}>
                  Reject
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
